---
name: Scramjet auth popups
description: Keep OAuth popup behavior compatible with Scramjet's native window handling.
---

Do not replace proxied-page `window.open` with an app-tab callback that returns `null`. Scramjet's own hook rewrites popup destinations and returns a `WindowProxy`; sign-in flows may depend on that handle and on `window.opener`/`postMessage`.

For Google's sign-in page, inspect the email field and its ancestors before changing layout globally. The proxy can stretch the field wrappers far beyond the input; normalize only oversized ancestors inside Google's identifier form, and leave other sites untouched.

**Why:** OAuth providers commonly complete sign-in in a popup and report the result to the opener. Replacing the native call discards that browser contract. The same Google form is used by YouTube sign-in, and broad CSS changes risk breaking unrelated pages.

**How to apply:** Keep ordinary external-link tab handling if needed, but allow auth/OAuth links and `window.open` calls to use Scramjet's native path. For Google's email field, use a narrow, structure-based layout correction. Do not bypass provider anti-bot, origin, TLS, or other security checks.
