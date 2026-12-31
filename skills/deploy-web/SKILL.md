---
name: deploy-web
license: MIT
description: >-
  Set up, review or troubleshoot GitHub PR previews, production deployments
  and rollback for web projects on Cloudflare Workers. Use for an initial
  web deployment when hosting is undecided. Skip local-only previews,
  ordinary content edits and native app releases.
---

# Deploy Web

Give reviewers a working link to the exact change. Configure the project so future pushes need no agent. For a review or repair, work only on the requested part.

## Choose one deployment path

Read the project's instructions, build, deployment triggers and access rules. Identify the public output, production branch and current version. A push or draft PR may already publish. Confirm authorization before exposing content, connecting accounts, changing access or publishing.

- For a single page, prefer an existing site's preview and release process.
- Keep a working pipeline and its CLI. For a new GitHub site, prefer [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) with [GitHub checks and preview links](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/). Use GitHub Actions when access rules or verification require it. Avoid a second publisher.
- Check who can run code with credentials. The generated Builds token can edit other Workers, storage and routes. Limit grants to the target. Even [Editor on one Worker](https://developers.cloudflare.com/workers/authorization/workers/) can publish it. Run untrusted changes without secrets.
- [Previews](https://developers.cloudflare.com/workers/previews/) are public by default. Confirm the audience. Use separate test data, secrets and [bindings](https://developers.cloudflare.com/workers/previews/resources/). For private work, prove access controls with synthetic files before uploading real content.

## Set up automatic builds

Run the project's tests and build locally. Inspect the files that will ship. Keep drafts, credentials and unrelated files out of the upload.

For a new static site, pin `cf` as a dev dependency and commit the lockfile. Use [cloudflare.config.ts](https://developers.cloudflare.com/cf/projects/cloudflare-config/) with the intended Worker name and today's compatibility date. For an assets-only directory such as `public/`, run `npx cf deploy ./public --dry-run`. A [Preview dry run](https://developers.cloudflare.com/cf/projects/) checks arguments only.

Configure the repository, root, triggers and commands in Workers Builds. For the static example:

| Trigger | Command |
| --- | --- |
| Trusted non-production branch pushes | `npx cf previews deploy ./public` |
| Pushes to the production branch, usually `main` | `npx cf deploy ./public` |

Direct pushes publish too. Keep approval before the push. For server code, use the project's Worker build instead of passing an assets directory.

## Prove the workflow

1. Open a test PR when authorized. Match the check and served content to its head. Share the exact deployment link for approval and the moving branch link for iteration. For protected reviews, use a link that rejects stale revisions. Test signed-out access to assets and alternate hosts.
2. Push a visible revision. Check that the branch link follows it and production stayed unchanged. Test retirement of old links against the project's retention rules. Withdraw only the intended Preview.
3. Before merging, compare the integrated production output with the reviewed production candidate. Preview-only files can differ. If the base moved, rebuild. Get fresh approval for changed output.
4. Record the previous version. After release, verify the active version and critical live responses. On failure, report the impact and propose a targeted revert or [rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/). Check data compatibility first. Rollback needs authorization and does not restore stored data.

Keep triggers, access, verification and recovery steps in the project's existing docs. Report what passed locally, what passed live and what still needs access.
