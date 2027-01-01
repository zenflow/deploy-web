# Static sites on GitHub.com

Use one dedicated Worker per site, with public production and Preview URLs on `workers.dev`. **Every writer and integration that can edit [workflows](https://docs.github.com/en/actions/reference/security/secure-use) must be trusted to deploy production.** The preview token can do that too. Stop before adding secrets if this trust is missing.

## Prepare the caller

Run `node --test` with Node 24. Inspect the committed `public/` tree and serve it locally. Require `index.html` and regular files only. Exclude hidden files, symlinks, Worker control files and the reserved probe `/notes.txt` (must return 404). Use another path for sites that need a build, test dependencies, bindings, redirects, custom headers, private access or multiple deployment targets.

Add this caller under `.github/workflows/`. Replace the example origin with the Worker's production URL without a trailing slash. Resolve the [latest stable release](https://github.com/zenflow/deploy-web/releases/latest) to its **full commit SHA** and verify `.github/workflows/static.yml` exists there before replacing `COMMIT_SHA`. Leave unresolved values clearly pending. Never guess a pin or use a moving ref. Review one pin change to update or revert the workflow, helpers and locked CLI together. No caller-side CLI installation or Cloudflare config is needed.

```yaml
name: Website
on:
  pull_request:
    branches: [main]
  pull_request_target:
    branches: [main]
    types: [closed]
  push:
    branches: [main]
permissions:
  contents: read
  pull-requests: read
jobs:
  site:
    uses: zenflow/deploy-web/.github/workflows/static.yml@COMMIT_SHA
    with:
      origin: https://worker.subdomain.workers.dev
    secrets:
      CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
```

## Owner setup after approval

1. In [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages), create a Hello World Worker if needed. Leave Git builds off. Under [Domains → Worker URL](https://developers.cloudflare.com/workers/previews/custom-domains/#enable-workersdev-preview-urls), enable Production and Preview. Copy the production URL.
2. Open [Account API tokens](https://dash.cloudflare.com/?to=/:account/settings/api-tokens) under **Account settings → Access management**. Skip the user-profile template. Choose **Create token → Start from scratch → Specified Workers → your Worker → Editor**. [Review the policy](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/) for exactly that Worker and no extra grants, then create. If unavailable or denied, stop and identify the missing permission.
3. In GitHub **Settings → Secrets and variables → Actions → New repository secret**, save the token as `CLOUDFLARE_API_TOKEN`. Use Cloudflare dashboard search → **Copy account ID** and save it as `CLOUDFLARE_ACCOUNT_ID`. Rerun the current check once configured.

## Verify

Opening, reopening or updating a same-repo PR to main runs tests and publishes a named Preview, including drafts. Exclude forks and Dependabot. Find both verified links in the Actions summary. Reserve `pull_request_target` for cleanup on close. Never run PR code there.

Check that `git rev-parse HEAD:public` on the proposed integration matches the reviewed public tree in the summary. Check again after the main push. If only the base changed, the PR check can still be green. Inspect the release log for the previous version even on failure.
