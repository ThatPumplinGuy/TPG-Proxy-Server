---
name: Scramjet double-rewrite handling
description: Safe handling of provider fetches that pass an already-proxied URL back into Scramjet.
---

Some provider bundles pass a Scramjet URL back into `fetch`, causing it to be rewritten twice and tripping the same-origin guard. Before processing such a fetch again, unwrap only URLs that begin with that frame's exact Scramjet prefix and resolve to an HTTP(S) destination outside the proxy origin.

**Why:** Spotify's locale request reached the proxy as a nested proxy URL and failed with a 500. Removing the same-origin guard would weaken a security boundary and was not needed to restore the request.

**How to apply:** Keep the guard enabled. If compatibility requires a re-unwrapped request, validate the exact per-frame prefix, use Scramjet's own `unrewriteUrl`, reject non-HTTP(S) and proxy-origin destinations, then pass the remote URL through Scramjet's normal fetch path once.
