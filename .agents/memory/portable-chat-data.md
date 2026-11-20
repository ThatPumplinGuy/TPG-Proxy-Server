---
name: Portable chat data
description: The user's persistence requirement for the social and messaging system.
---

Profiles, friend relationships, group memberships, and message history must remain server-side and be portable across project moves; browser-local storage is not an acceptable source of truth.

**Why:** The user wants relationship history and chat records to survive when the Replit project is moved or copied.

**How to apply:** Keep the database access provider-neutral through PostgreSQL and `DATABASE_URL`. When the app must follow a moved or copied project, point it at the same external database or perform an explicit one-time data migration; do not assume a project copy carries Replit-managed database rows.
