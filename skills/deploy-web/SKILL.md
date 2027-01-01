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

Give reviewers a working link to the exact change. Configure future pushes to work without an agent. For a review or repair, work only on the requested part.

## Choose one deployment path

Check project requirements, build output, triggers, current version and access. Prefer an existing site's pipeline for a single page. Keep working deployments and their CLI.

- For a new public static site on GitHub with committed `public/` files, dependency-free Node tests and trusted writers, use the [shared workflow](static.md). It runs GitHub Actions with Editor access to one existing Worker. Keep Workers Builds off.
- For custom builds or access rules, use project-specific automation. [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#api-token) accepts user tokens only. Its generated token can edit other Workers, storage and routes. Never pair Builds with a single-Worker account token. Check actual grants, explain any necessary expansion and get approval first. [Branch builds](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/) can publish before a PR opens. Run untrusted code without credentials.
- Follow project skill requirements. When available, consult Cloudflare's `cf-cli` for new sites or projects using `cf`, `wrangler` for Wrangler deployments and `workers-best-practices` for custom code.

Prepare and test locally. Inspect exactly what will ship. Exclude drafts, credentials and unrelated files. Run checks before uploading. A [Preview dry run](https://developers.cloudflare.com/cf/projects/) validates arguments only.

[Previews](https://developers.cloudflare.com/workers/previews/) are public by default. Verify the intended audience. Separate test data, secrets and [bindings](https://developers.cloudflare.com/workers/previews/resources/). Before uploading private content, prove signed-out denial with synthetic files on every host, including direct asset and exact deployment URLs.

Reuse existing approvals. Before connecting accounts, changing access or publishing, explain the consequences and proposed access and ask only about decisions still open. Keep credentials out of chat. When the owner handles Cloudflare, give the exact setup steps and do the rest through GitHub and public URLs.

## Prove the workflow

1. Test a PR with two visibly different commits. Match the check and served content to each head. Verify production stays unchanged. Share the moving link and the exact deployment link. For private reviews, share only a protected link that rejects stale revisions. Stop on an access leak.
2. Before merging, compare the integrated production output with the reviewed production candidate. Preview-only files can differ. If the base moved, rebuild. Get fresh approval for changed output. Direct pushes can publish too. Keep approval before the push.
3. Record the previous version. After release, verify the active version and critical live responses. On failure, inspect actual traffic before retrying. Propose a targeted revert or [rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/). Confirm the failed version is still live and the previous one compatible with current data and bindings. After an authorized rollback, verify recovery and revert or fix the faulty change in Git before the next release.
4. When a review closes, follow the retention policy. Retire only the intended Preview. Check withdrawn files on old links and aliases.

In the project's existing docs, summarize triggers, preview audience and checks in one or two sentences. Add the [Deployment guide](https://github.com/zenflow/deploy-web/blob/main/docs/deployment.md) link as written. Preserve project-specific exceptions. Put setup commands and rehearsal steps in the PR or reply instead of the README.

Report what passed locally, what passed live and what still needs access.
