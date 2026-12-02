# Netlify deployment checklist

The root `netlify.toml` builds the browser UI and publishes its SPA fallback. The
`netlify/server/index.ts` entry serves the same-origin API and Wisp WebSockets.

## Connect the repository

1. In the Netlify team, import `ThatPumplinGuy/TPG-Proxy-Server` from GitHub.
2. Keep the project base directory at the repository root so Netlify can find
   `netlify.toml`, `netlify/server/`, and the workspace packages.
3. Enable Netlify Server Early Access for the project before relying on the API
   or Wisp service.

## Configure authentication and data

- Set `VITE_CLERK_PUBLISHABLE_KEY` with the **Build** scope.
- Set `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` with the **Functions**
  scope. Do not put secret values in this repository.
- Enable Netlify Database to provide `NETLIFY_DB_URL` to the server. The app
  prefers this URL on Netlify and keeps `DATABASE_URL` as the Replit fallback.
- Add the deployed Netlify domain to Clerk's allowed domains and redirect URLs.

Netlify Database is available on credit-based plans and meters compute and
outbound bandwidth. Review its usage in the Netlify team before enabling it.

## Data and launch safety

The SQL migration creates the nine current app tables; it does not copy any
existing rows. Existing Replit object files are also not copied to Netlify
Blobs. Keep the current Replit/GitHub Pages source and Replit data intact until
both Netlify data stores have been copied and verified.

The proxy rejects cross-origin Wisp upgrades and applies per-server limits of
100 active connections and 120 new upgrades per minute. Those are per-instance
limits, not account-wide quotas. Verify the Netlify deployment and its logs
before opening public access.
