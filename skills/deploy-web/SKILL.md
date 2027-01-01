---
name: deploy-web
license: MIT
description: >-
  Set up, customize, migrate, verify, recover or troubleshoot web app
  deployments, hosting, PR previews and releases. Supports static sites on
  Cloudflare Workers. Skip local-only previews and routine content edits.
---

# Deploy Web

Identify the requested change, current host, build output, triggers, audience and approval rules. Inspect the actual workflow and last relevant run. For a repair, start with the first failing step. Leave working parts alone.

For Cloudflare, follow the [Workers guide](references/workers.md). Use the [static site workflow](references/static.md) for plain or generated files, including password-protected sites. Dynamic Workers, GitHub Pages and ChatGPT Sites are planned. Preserve existing deployments outside this workflow’s scope.

Do the repository work. Assume GitHub access only. Give the owner the remaining dashboard steps with the actual Worker name and repository links filled in. Keep credentials out of chat. Get authorization before changing access, publishing, incurring costs or retiring existing infrastructure.

When migrating, inventory existing URLs, headers, access controls, review and release checks, routes and rollback points. Rehearse the new path without writing to Cloudflare. Use one publisher per target. Keep the old path recoverable until a verified cutover. If an existing guarantee cannot be preserved, identify it and hold the cutover.

Keep only application-specific decisions and checks in the app. Link to the [shared guide](https://github.com/zenflow/deploy-web/blob/stable/skills/deploy-web/references/workers.md). Report the revision, what passed locally, what was verified live and the next step if blocked.
