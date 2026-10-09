---
name: Scramjet startup lifecycle
description: Client bootstrap ordering and service-worker initialization behavior for the proxy app.
---

Load the Scramjet bootstrap script only after the server reports its runtime ready, and share a single client initialization promise across component remounts and hot reloads.

**Why:** the bootstrap route can return 404 during API startup, and overlapping client initializations can leave the service-worker handshake pending.

**How to apply:** keep script loading behind the ready status and retain the initialization promise on `window`; do not reset it during React effect cleanup.
