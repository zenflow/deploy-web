# Deploy Web

Set up, customize, migrate and troubleshoot web app deployments.

> Deploy this site with a preview for every pull request. Show me how to review a change and undo a release.

For a static site on Cloudflare Workers, the agent prepares a GitHub Actions PR and walks you through [one-time setup](skills/deploy-web/references/workers.md). Bring your own build or use plain files. Choose public or password-protected access. [Custom delivery](skills/deploy-web/references/static.md#custom-delivery-behind-the-password) can assemble a protected download from private files. See the [workflow examples](skills/deploy-web/references/static.md).

> Show me a local preview of this page.

This stays local. No deployment setup.

Dynamic Workers, GitHub Pages and ChatGPT Sites are planned.

## Install

> Use [Manage Skills](https://github.com/zenflow/manage-skills#install) to install `zenflow/deploy-web`.

This is a standard [Agent Skills](https://agentskills.io/specification) package. You can also use the [Skills CLI](https://github.com/vercel-labs/skills) or upload the [skill ZIP](https://github.com/zenflow/deploy-web/releases/latest) to [ChatGPT](https://help.openai.com/en/articles/20001066-skills-in-chatgpt).

To [require it in an app](https://github.com/zenflow/manage-skills#require-skills-in-a-project), add just this line to the required skills in `AGENTS.md`.

```md
- `zenflow/deploy-web` for deployment setup, migration, customization or troubleshooting
```
