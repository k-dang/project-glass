import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { setTimeout } from "node:timers/promises"
import { promisify } from "node:util"
import { gzip } from "node:zlib"
import type { AgentModel, Plugin, SandboxState } from "@glass/plugin"

const run = promisify(execFile)

const gzipped = promisify(gzip)

const WORK = "/home/agent/glass"

const HOST = "/home/agent/.glass"

const NODE = "https://registry.npmjs.org/node-linux-x64/-/node-linux-x64-24.22.3.tgz"

const START_SCRIPT = "scripts/docker-sandbox-start.sh"

const EFFORTS = ["low", "medium", "high", "xhigh", "max"]

const DEFAULT_MODEL: AgentModel = { id: "sonnet", name: "Sonnet", efforts: EFFORTS }

const MODELS: ReadonlyArray<AgentModel> = [
  DEFAULT_MODEL,
  { id: "opus", name: "Opus", efforts: EFFORTS },
  { id: "fable", name: "Fable", efforts: EFFORTS },
  { id: "haiku", name: "Haiku", efforts: EFFORTS },
]

const HOST_COMMAND = `${HOST}/node ${HOST}/agent-host.mjs`

const END_HOST = `pkill -fx '${HOST_COMMAND.replaceAll(".", "[.]")}'; flock -w 30 ${HOST}/host.lock true`

const START_HOST = `(cd ${WORK} && set -a && . ${HOST}/host.env && set +a && exec setsid flock -n ${HOST}/host.lock ${HOST_COMMAND}) >> ${HOST}/host.log 2>&1 < /dev/null &`

const decode = (state: SandboxState) => {
  if (typeof state === "object" && state !== null && "name" in state && "port" in state) {
    const { name, port } = state

    if (typeof name === "string" && typeof port === "number") return { name, port }
  }

  throw new Error("This isn't a Docker Sandbox's state")
}

const urlOf = (published: string, port: number) => {
  const ports: ReadonlyArray<{ sandbox_port: number; url: string }> = JSON.parse(published)
  const found = ports.find(({ sandbox_port }) => sandbox_port === port)

  if (found === undefined) throw new Error("Docker doesn't publish the agent host's port")

  return found.url
}

const hasTemplate = (listed: string, name: string) => {
  const templates: ReadonlyArray<{ name: string; status: string }> = JSON.parse(listed)

  return templates.some((template) => template.name === name && template.status === "completed")
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

const gitConfig = (key: string) =>
  run("git", ["config", "--get", key], { cwd: homedir(), windowsHide: true }).then(
    ({ stdout }) => stdout.trim(),
    () => "",
  )

const dockerSandboxes: Plugin = (glass) => {
  const sbx = async (args: ReadonlyArray<string>, signal?: AbortSignal, input?: Buffer) => {
    const running = run("sbx", ["--cloud", "--no-input", ...args], {
      windowsHide: true,
      ...(signal !== undefined && { signal }),
    })

    running.child.stdin?.on("error", () => undefined).end(input)

    try {
      return (await running).stdout
    } catch (error) {
      if (error instanceof Error && /^error: sandbox '[^']*' not found$/m.test(error.message))
        throw glass.sandboxGone()

      if (error instanceof Error && error.message.includes("sbx login"))
        throw glass.missingLogin("Docker", "sbx login")

      throw error
    }
  }

  const shell = (name: string, script: string, signal: AbortSignal, input?: Buffer) =>
    sbx(["exec", ...(input === undefined ? [] : ["-i"]), name, "bash", "-c", script], signal, input)

  const requireSecret = async (
    service: string,
    login: string,
    fix: string,
    signal: AbortSignal,
  ) => {
    const found = await sbx(["secret", "ls", "--global", "--service", service, "--quiet"], signal)

    if (found.trim() === "") throw glass.missingLogin(login, fix)
  }

  glass.registerSandboxProvider("docker", {
    name: "Docker Sandboxes",
    harnesses: ["claude-code"],
    prepare: async (request, preparing) => {
      const [gitName, gitEmail] = await Promise.all([
        gitConfig("user.name"),
        gitConfig("user.email"),
        requireSecret("anthropic", "Claude", "sbx --cloud secret set anthropic --oauth", preparing),
        requireSecret("github", "GitHub", "sbx --cloud secret set github", preparing),
      ])

      const { owner, repo } = request.repository
      const name = `glass-${randomUUID()}`
      const template = `${owner}-${repo}`

      return {
        state: { name, port: request.hostPort },
        allocate: async () => {
          const templated = hasTemplate(await sbx(["template", "ls", "--json"]), template)

          await sbx([
            "create",
            `--name=${name}`,
            "--ttl=1h",
            "--on-timeout=stop",
            "--no-progress",
            ...(templated ? [`--template=${template}`] : ["--type=medium", "claude"]),
          ])

          return async (signal) => {
            const clone = quote(`${WORK}/${request.folder}`)

            await Promise.all([
              sbx(["port", "publish", name, String(request.hostPort)], signal),
              shell(
                name,
                `mkdir -p ${HOST} && set -o pipefail && curl -fsSL ${NODE} | tar xz -C ${HOST} --strip-components=2 package/bin/node`,
                signal,
              ),
              shell(
                name,
                [
                  `if [ -d ${clone}/.git ]; then git -C ${clone} remote set-branches origin ${quote(request.baseBranch)} && git -C ${clone} fetch --quiet origin; else git clone --quiet --single-branch --branch ${quote(request.baseBranch)} ${quote(`https://github.com/${owner}/${repo}.git`)} ${clone}; fi`,
                  `git -C ${clone} checkout --quiet -b ${quote(request.branch)} ${quote(`origin/${request.baseBranch}`)}`,
                  ...(gitName === "" ? [] : [`git config --global user.name ${quote(gitName)}`]),
                  ...(gitEmail === "" ? [] : [`git config --global user.email ${quote(gitEmail)}`]),
                  ...(templated
                    ? [`if [ -x ${clone}/${START_SCRIPT} ]; then ${clone}/${START_SCRIPT}; fi`]
                    : []),
                ].join(" && "),
                signal,
              ),
            ])
          }
        },
      }
    },
    startHost: async (state, host, signal) => {
      const { name } = decode(state)
      const bundle = await gzipped(await readFile(host.bundle))

      const environment = Object.entries({ ...host.environment, ANTHROPIC_MODEL: DEFAULT_MODEL.id })
        .map(([key, value]) => `${key}=${quote(value)}\n`)
        .join("")

      await shell(
        name,
        `${END_HOST} && umask 077 && cat > ${HOST}/host.env`,
        signal,
        Buffer.from(environment),
      )
      await shell(
        name,
        `gunzip -c > ${HOST}/agent-host.mjs.new && mv ${HOST}/agent-host.mjs.new ${HOST}/agent-host.mjs || exit 1\n${START_HOST}`,
        signal,
        bundle,
      )
    },
    target: async (state, signal) => {
      const { name, port } = decode(state)

      const [published] = await Promise.all([
        sbx(["port", "ls", name, "--json"], signal),
        shell(name, START_HOST, signal),
      ])

      return { url: urlOf(published, port), headers: {} }
    },
    remove: async (state, signal) => {
      const { name } = decode(state)

      for (;;) {
        try {
          await sbx(["rm", "--force", name], signal)

          return
        } catch (error) {
          if (!(error instanceof Error && error.message.includes("lifecycle transition")))
            throw error

          await setTimeout(2000, undefined, { signal })
        }
      }
    },
    models: async () => ({ defaultModel: DEFAULT_MODEL, models: MODELS }),
  })
}

export default dockerSandboxes
