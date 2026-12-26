# Backend access

The backend runs on its own with plain Node (`node apps/server/dist/bin.mjs`), configured only by environment variables. Every renderer request (`/health`, `/rpc`, Thread files, the Sandbox tunnel, Visualizations) must carry the launch secret in the `token` query parameter, and browser requests must come from an allowed origin; `/health` answers 204 when both hold. Outside agents' routes are separate: `/mcp` takes a bearer credential instead, and the OAuth routes that hand one out need no secret.

## Sub-features

- `access-health` answers `GET /health?token=<secret>` with 204.
- `access-token` answers 401 "Unauthorized" with a missing or wrong token.
- `access-origin` answers 403 "Forbidden origin" when an `Origin` header isn't `GLASS_RENDERER_ORIGIN`; no `Origin` header needs only the token.
- `access-rpc` serves the RPC WebSocket at `/rpc` behind the same checks.
- `access-mcp` refuses `/mcp` without a bearer credential, even with the launch secret.

## How to get to it (user POV)

- `GLASS_PORT=<port> GLASS_TOKEN=<secret> [GLASS_RENDERER_ORIGIN=glass://app] node apps/server/dist/bin.mjs` after `pnpm build`.

## Driving it with glass-verify

`glass-verify` doesn't start a standalone backend; drive it with `curl`.

Preconditions:

- `pnpm build` is current. Port 4917 is free (pick another if not).

- **Start.** `mkdir -p .verify/backend/evidence && (GLASS_HOME=$PWD/.verify/backend/home GLASS_PORT=4917 GLASS_TOKEN=verify-secret GLASS_RENDERER_ORIGIN=glass://app node apps/server/dist/bin.mjs > .verify/backend/evidence/backend.log 2>&1 & echo $! > .verify/backend/pid)`. The log's first JSON line has `"message":"Listening on http://127.0.0.1:4917"`. `GLASS_HOME` keeps its data out of `~/.project-glass`.
- **Token.** `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4917/health` prints `401`; with `?token=wrong`, `401`; with `?token=verify-secret`, `204`.
- **Origin.** Add `-H 'Origin: https://evil.example'` to the good-token request: `403`. With `-H 'Origin: glass://app'`: `204`.
- **RPC.** `curl` of `/rpc` without the token: `401`.
- **MCP.** `curl -si -X POST 'http://127.0.0.1:4917/mcp?token=verify-secret'`: `401` with a `www-authenticate: Bearer` header. `/.well-known/oauth-authorization-server` without a token: `200`.
- **Stop.** From Git Bash, whose own process id the file holds, `kill $(cat .verify/backend/pid)`; the same curl now prints `000`. Remove `.verify/backend/pid` and keep `.verify/backend/evidence/`.
- **Proof.** Save each command with its status code in `.verify/backend/evidence/access.txt`, next to `backend.log`.

## Gotchas

- Each request writes a JSON unit with its method, matched route template and status. Check that `backend.log` has no `url.full`, `url.query`, user agent or request header values. Send a second query parameter and a user agent with a private marker and confirm that marker occurs zero times. A request that fails also logs its error, whose message can name the URL with `<hidden>` in place of the token, so `verify-secret` occurs zero times in every line. OTLP spans have their own token redaction.
- `access-rpc` from a script needs an Effect RPC client; `apps/server/test/harness.ts` shows the shape. The desktop recipe in [GitHub connection](./github-connection.md) exercises it through the real renderer.
- Kill the PID you started, never `node` by name.
