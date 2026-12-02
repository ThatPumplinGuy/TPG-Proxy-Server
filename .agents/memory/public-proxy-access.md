---
name: Public proxy access
description: The access model and launch safeguards for the TPG proxy.
---

The user wants the proxy publicly usable, but protected with access controls, rate limits, and abuse monitoring. Do not publish it as an unrestricted public proxy.

**Why:** the user chose public access with protections, and the project instructions prohibit an unrestricted public proxy.

**How to apply:** before any public Pages or Replit release, implement and verify server-side protections. Do not treat frontend checks or CORS alone as sufficient access control.
