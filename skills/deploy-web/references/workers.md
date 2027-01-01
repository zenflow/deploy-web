# Cloudflare Workers

[GitHub Actions](https://github.com/zenflow/deploy-web/blob/stable/.github/workflows/workers.yml) deploys with the Cloudflare CLI (`cf`). Same-repository PRs to `main` get a [Preview](https://developers.cloudflare.com/workers/previews/). Closing the PR retires it. Every push to `main` can publish, including direct pushes. Get approval before updating `main`.

## Connect once

Use one dedicated Worker. Restrict repository write access to trusted publishers. A same-repository PR can change the workflow even with branch protection. The token can update production. Forks and Dependabot do not receive previews.

1. In [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages), select the existing Worker or **Create application → Start with Hello World**. Choose the name and deploy the empty starter. Copy the full `<worker>.<subdomain>.workers.dev` hostname. For an existing protected site, check [prior versions](static.md#password-protection) first. Enable the [Preview URL](https://developers.cloudflare.com/workers/previews/custom-domains/#enable-workersdev-preview-urls) under **Domains → Worker URL**. Leave Cloudflare Git builds off.
2. Open [Account API Tokens](https://dash.cloudflare.com/?to=/:account/api-tokens). Choose **Create token → Start from scratch → Specified Workers → your Worker → Individual Workers → Editor**. Review the [scope](https://developers.cloudflare.com/workers/authorization/workers/), create the token and copy it directly into GitHub.
3. Under **Repository → Settings → Secrets and variables → Actions → New repository secret**, save it as `CLOUDFLARE_API_TOKEN`. Use **Copy account ID** in Cloudflare and save that as `CLOUDFLARE_ACCOUNT_ID`. For a locked site also follow [password setup](static.md#password-protection).
4. Rerun the full workflow for the current revision. Editing secrets alone starts no run.

## Review and release

Use the successful run for the latest head. **Review this revision** identifies the change. **Follow this PR** moves with updates. A failed run can leave that link on an older or unverified build. Protected links reject superseded revisions after login.

Compare the integrated production files and serving rules with the reviewed candidate before merging. If the base moved, rebuild and seek fresh approval for changed output. After merge, check the push run for the new SHA and the live result. A version upload alone does not switch traffic.

## Recover

- **No link.** Check event, branch, eligibility, missing secrets, dry run and the Worker’s Preview URL setting. For a 403, check the account ID, exact Worker and denied operation before considering more permissions.
- **Wrong content.** Compare the run SHA, output directory, generated files and serving headers. A stale run should stay stopped. Check access immediately on unexpected exposure. Contain it before sharing or retrying.
- **Failed release.** Inspect **Workers & Pages → Worker → Deployments** before retrying. If traffic switched, verify the active version and critical requests. For an authorized urgent [rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/), select the previous working version recorded in the log and choose **Rollback**. Check data and binding compatibility first. Verify recovery and revert or fix the change in Git before the next push.
- **Incomplete cleanup.** Rerun the same close workflow promptly. It caches the URL list by run and site before deletion. If the cache is gone after deletion, check old links manually, including direct file links. An exact link can show Cloudflare’s Preview error 1101 after both the moving link and API record are gone. Other HTTP 500 responses still fail verification. Never delete the parent Worker to retire a review.
