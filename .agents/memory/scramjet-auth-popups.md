---
name: Scramjet auth popups
description: Keep OAuth popup behavior compatible with Scramjet's native window handling.
---

Do not replace proxied-page `window.open` with an app-tab callback that returns `null`. Scramjet's own hook rewrites popup destinations and returns a `WindowProxy`; sign-in flows may depend on that handle and on `window.opener`/`postMessage`.

For Google's sign-in page, inspect the email field and its ancestors before changing layout globally. The proxy can stretch the field wrappers far beyond the input; normalize only oversized ancestors inside Google's identifier form, and leave other sites untouched.

Google may still reject a proxied login after the identifier step with “This browser or app may not be secure.” That is a provider-side security refusal, not a Next-button or layout failure.

The user reports Google sign-in worked before the latest proxy update. Treat the current failure as a possible regression until the recent changes are compared.

**Why:** OAuth providers commonly complete sign-in in a popup and report the result to the opener. Replacing the native call discards that browser contract. The same Google form is used by YouTube sign-in, and broad CSS changes risk breaking unrelated pages. Spoofing a browser or weakening provider checks would be unsafe.

**How to apply:** Keep ordinary external-link tab handling if needed, but allow auth/OAuth links and `window.open` calls to use Scramjet's native path. For Google's email field, use a narrow, structure-based layout correction. If Google refuses the proxied session, explain that the provider must be used in a supported browser rather than bypassing its check. When this user reports Google worked before a recent update, compare and test that update before further changing Google behavior.
