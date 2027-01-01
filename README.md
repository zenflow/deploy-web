# Deploy Web

Set up GitHub pull request previews and automatic releases on Cloudflare Workers. Once configured, pushes run the workflow without an agent. See the [Deployment guide](docs/deployment.md).

> Set up deployment for this project. Show me how to review a change and undo a release.

Expect local checks first. Keep working deployments. For a new public static site, the [shared workflow](skills/deploy-web/static.md) verifies both PR links, removes closed previews and releases pushes to main. The owner grants access to one Worker.

> Show me a local preview of this page.

Expect a local server. Leave deployment alone.

## Require skills in a project

Add the lines you need to your project's `AGENTS.md`. For a new static site, keep just the first two requirements.

```markdown
## Required skills

Before starting work, use manage-skills to load and follow
the skills below. If unable, stop and tell me why.

- `zenflow/deploy-web` for web deployment work
- `cf-cli from cloudflare/skills` for deployment work on new sites or sites using cf
- `wrangler from cloudflare/skills` for deployment work in Wrangler projects
- `workers-best-practices from cloudflare/skills` for custom Worker code reviews
```

[Manage Skills](https://github.com/zenflow/manage-skills#require-skills-in-a-project) uses your personal installations unless the project maintains its own copies. Only require a skill if its absence should block the task.

## Install

> Use [Manage Skills](https://github.com/zenflow/manage-skills#install) to install `zenflow/deploy-web` and `cf-cli from cloudflare/skills` for me personally. Follow stable releases for Deploy Web and `main` for `cf-cli`.

Deploy Web is a standard [Agent Skills](https://agentskills.io/specification) package. You can also use the [Skills CLI](https://github.com/vercel-labs/skills) directly or upload the [skill ZIP](https://github.com/zenflow/deploy-web/releases/latest) to [ChatGPT](https://help.openai.com/en/articles/20001066-skills-in-chatgpt).
