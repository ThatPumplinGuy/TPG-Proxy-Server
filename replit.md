# TPG's Proxy Server!

A dark, browser-style proxy UI backed by Scramjet and Wisp. It recreates the supplied browser design and supports proxied navigation, multiple tabs, search, local bookmarks, quick links, and runtime status.

## Run & Operate

- `pnpm --filter @workspace/tpgs-proxy-server run dev` — run the web preview
- `pnpm --filter @workspace/api-server run dev` — run the shared API and Scramjet bootstrap
- `pnpm run typecheck` — typecheck all workspace packages
- `pnpm run build` — typecheck and build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas after an OpenAPI change

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Frontend: React, Vite, Tailwind CSS
- API and proxy runtime: Express 5, Scramjet `@mercuryworkshop/proxy-bootstrap`, Wisp
- API contracts: OpenAPI, Orval, Zod
- PostgreSQL stores account profiles, conversations, messages, bookmarks, and encrypted password-vault payloads.

## Where things live

- `artifacts/tpgs-proxy-server/` — browser interface
- `artifacts/api-server/src/lib/proxy-runtime.ts` — Scramjet bootstrap and Wisp routing
- `artifacts/api-server/src/routes/proxy-status.ts` — runtime status API
- `artifacts/api-server/.replit-artifact/artifact.toml` — API and proxy runtime routes
- `lib/api-spec/openapi.yaml` — API source of truth

## Product

The app routes supported site navigation through Scramjet and Wisp. Search settings, folders, and accent color stay in browser storage. Bookmarks can sync to the signed-in account after the user enables sync; website-password vault contents are encrypted in the browser before cloud storage. Preview and Production use separate Clerk user stores and PostgreSQL databases, so their account data does not automatically move between environments.

## User preferences

- Use the product name “TPG's Proxy Server!”.
- Preserve the supplied dark browser-style design.

## Gotchas

- The API artifact's `paths` must include `/wisp`, `/sw.js`, `/bootstrap-init.js`, `/controller`, `/scram`, and `/clients`; Replit does not forward unlisted WebSocket or asset paths.
- Scramjet runtime packages are downloaded during API startup, so the server needs outbound network access.
- Scramjet packages are AGPL-3.0-only; review the license before distributing a modified proxy.
- Do not publish this as an unrestricted public proxy. Add access controls, rate limits, and abuse monitoring first.

## Pointers

- See `.local/skills/pnpm-workspace/SKILL.md` for workspace and package conventions.
