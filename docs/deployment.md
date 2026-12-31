# Deployment guide

This guide covers sites that use GitHub and Cloudflare Workers Builds. Check the project README for the production branch, preview access and any exceptions.

## Review a change

Push your branch and open a pull request. With [preview builds](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/) enabled, a push can publish a preview before you open the PR. [Previews](https://developers.cloudflare.com/workers/previews/) are public by default.

1. Match the Cloudflare check to the latest commit. If the build failed, an older preview may still be live.
2. Open the **Deployment URL** for that commit. The **Preview URL** follows the branch and can change during review. [Find both links in GitHub](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/).
3. Try the change and confirm production is unchanged.

For private previews, share only a protected link to the reviewed revision. Check that signed-out visitors cannot see the content, even through direct file links.

## Release

Every push to the production branch can publish, including a direct push. If the base branch changed, check the combined result and review any differences before merging.

Record the current working version under **Workers & Pages → your Worker → Deployments**. After approval, merge. Check that the expected version is active and try the change on the live site.

When review ends, follow the project's cleanup policy. If you retire a preview, check that its old links no longer serve the files.

## Undo a release

**If you can wait for a build**, select [Revert](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/reverting-a-pull-request) on the merged PR in GitHub. Review and merge the new PR, then verify production.

**For urgent recovery**, first check that the previous version still works with current data and bindings. A [Cloudflare rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) leaves stored data intact.

1. Under **Deployments**, open the previous working version's menu and select **Rollback**. This sends all traffic to that version.
2. Check the active version and retry the operation that failed.
3. Revert or fix the change in Git before the next release can bring it back.
