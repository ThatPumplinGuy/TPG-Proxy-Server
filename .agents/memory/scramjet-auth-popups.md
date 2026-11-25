---
name: Scramjet auth popups
description: Keep OAuth popup behavior compatible with Scramjet's native window handling.
---

Do not replace proxied-page `window.open` with an app-tab callback that returns `null`. Scramjet's own hook rewrites popup destinations and returns a `WindowProxy`; sign-in flows may depend on that handle and on `window.opener`/`postMessage`.

**Why:** OAuth providers commonly complete sign-in in a popup and report the result to the opener. Replacing the native call discards that browser contract.

**How to apply:** Keep ordinary external-link tab handling if needed, but allow auth/OAuth links and `window.open` calls to use Scramjet's native path. Do not bypass provider anti-bot, origin, TLS, or other security checks.
