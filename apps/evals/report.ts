import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

export const readRows = (folder: string) => {
  const file = join(folder, "results.jsonl")

  return existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []
}

export const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;")

const style = `body{font:15px/1.5 system-ui;max-width:900px;margin:32px auto;padding:0 20px;color:#1c1c1c;background:#fff}
h2{margin:36px 0 4px;font-size:19px}table{border-collapse:collapse;width:100%}td,th{border-top:1px solid #ddd;padding:6px 10px 6px 0;vertical-align:top;text-align:left}
.pass{color:#17663a}.fail{color:#b3261e;font-weight:600}.muted{color:#666}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f5f5;padding:14px;font-size:13px}
@media(prefers-color-scheme:dark){body{background:#161616;color:#e6e6e6}pre{background:#222}td,th{border-color:#333}.pass{color:#6fcf97}.fail{color:#ff8a80}.muted{color:#999}a{color:#8ab4f8}}`

export const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${title}</title><style>${style}</style>
<h1>${title}</h1>
${body}</html>`

export const verdict = (pass: boolean, title: string, detail: string) =>
  `<tr><td class="${pass ? "pass" : "fail"}">${pass ? "Pass" : "Fail"}</td><td>${escape(title)}</td><td>${escape(detail)}</td></tr>`
