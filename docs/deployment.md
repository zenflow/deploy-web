# Deployment guide

Check the project README for the deployment path, preview audience and production branch. The [shared GitHub Actions workflow](../skills/deploy-web/static.md) serves public static files from `public/`.

## Review a change

Push your branch and open a pull request. Match the successful check to the latest commit. A failed check can leave an older preview in place or fail after uploading a new one.

| Deployment path | Where to review |
| --- | --- |
| Shared workflow | Open the Actions run summary. **Review this revision** identifies the exact upload. **Follow this PR** moves with updates. Draft PRs qualify. Forks and Dependabot are skipped. |
| [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/) | Open the Cloudflare check. The **Deployment URL** identifies the exact upload. The **Preview URL** follows the branch, which can publish before a PR opens. |

Try the change and confirm production is unchanged. Public links can be forwarded. For private reviews, check that signed-out visitors cannot open the protected revision or its files directly.

## Release

Every push to the production branch can publish, including a direct push. Approve the combined output before updating the branch. If the base moved, review any differences. For the shared workflow compare the proposed integration's `git rev-parse HEAD:public` with the public tree in the PR summary.

Record the current working version under **Workers & Pages → your Worker → Deployments**. After approval, merge. Check the push run, active version and live site. The shared workflow logs the previous version before switching traffic.

On close, the shared workflow retires the PR's Preview. Check the cleanup run and old URLs. The cleanup workflow must already exist on the default branch. Investigate a skipped or failed cleanup. Other pipelines may retain old links.

## Undo a release

**If you can wait for a build**, select [Revert](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/reverting-a-pull-request) on the merged PR in GitHub. Review and merge the new PR, then verify production.

**For urgent recovery**, first check which version is serving traffic. A failed check may come after the switch. Confirm the previous version still works with current data and bindings. A [Cloudflare rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) leaves stored data intact.

1. Under **Deployments**, open the previous working version's menu and select **Rollback**. This sends all traffic to that version.
2. Check the active version and retry the operation that failed.
3. Revert or fix the change in Git before the next release can bring it back.
