#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { referenceText } from "@glass/contracts"
import { Console, Effect, Match, Predicate } from "effect"
import { CliConfig, CliError, Command, GlobalFlag } from "effect/cli"
import { glass } from "./glass"
import { plain } from "./output"

const commands = glass.pipe(Command.provideSync(Console.Console, console))

const parserConsole = process.argv.some((arg) => arg === "--json" || arg.startsWith("--json="))
  ? { ...console, log: console.error }
  : console

Command.run(commands, { version: "0.0.0" }).pipe(
  Effect.provideService(Console.Console, parserConsole),
  Effect.scoped,
  Effect.catch((error) =>
    Effect.gen(function* () {
      if (CliError.isCliError(error)) {
        if (Predicate.isTagged(error, "ShowHelp") && !error.errors.length) return
        process.exitCode = 2

        return
      }

      process.exitCode = 1

      const message = Match.value(error).pipe(
        Match.tags({
          NoCredentials: () => "Sign in to GitHub in Glass first.",
          TokenRejected: () => "GitHub rejected Glass's credentials. Sign in again.",
          ThreadNotFound: ({ threadId }) => `No Thread found with ID ${threadId}.`,
          RequestWaiting: () => "Answer the pending request in Glass before sending a message.",
          PullRequestNotFound: ({ ref }) => `Pull request ${referenceText(ref)} was not found.`,
          RpcClientError: () =>
            "Lost the connection to Glass. Check whether your command took effect before retrying.",
        }),
        Match.orElse((problem) => problem.message || "Glass couldn't complete the command."),
      )

      yield* Console.error(plain(message))
    }),
  ),
  Effect.provideService(CliConfig.CliConfig, {
    builtIns: [GlobalFlag.Help, GlobalFlag.Version, GlobalFlag.Completions],
  }),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
)
