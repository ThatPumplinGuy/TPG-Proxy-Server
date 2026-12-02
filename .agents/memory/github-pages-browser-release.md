---
name: GitHub Pages browser release
description: The staged release strategy for hosting the browser UI on GitHub Pages while keeping Replit services.
---

The user asked to publish the full browser interface on GitHub Pages now and defer getting the proxy itself working until later. Device-local browser settings should remain usable without account sign-in.

**Why:** this is the user's explicit staging decision while the Replit deployment is suspended.

**How to apply:** keep Pages builds able to run without Clerk configuration; clearly label account sync and proxy features unavailable until the Replit backend is restored. Do not claim the proxy is working based only on the UI being live.
