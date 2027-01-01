# Maintaining this skill

Read and follow the [shared maintenance instructions](https://github.com/zenflow/skills/blob/main/docs/maintain.md) for edits, PRs and releases. Before editing, read `README.md` and the skill's `SKILL.md` on the current branch.

Preserve unrelated work. Treat examples as tests unless the user requests real action. Never commit credentials or private data.

Squash approved PRs with the checked PR title as the commit title. Include only intentional release highlights and footers. Verify the resulting commit and release run.

If a guide is unavailable, report which instructions or checks you couldn't verify.

## Required skills

Use Manage Skills to load and follow `DietrichGebert/ponytail` and `zenflow/orchestrate-progress`. Stop and report unmet requirements.

Before designing, editing or reviewing Cloudflare Workers support, restore missing project dependencies with `npx skills@1 install --frozen-lockfile --agent codex github-copilot --copy` here. Use Manage Skills to load `cf-cli from cloudflare/skills` and `workers-best-practices from cloudflare/skills` from the project. Stop if either fails. Keep their [upstream license](https://github.com/cloudflare/skills/blob/main/LICENSE) and lockfile with development and their installation out of the release and consumer projects.

## Check a change

Run `npm ci --ignore-scripts && npm test` with Node 24. Use synthetic files and a local API stand-in. Exercise plain files, generated output with a preview-only page, and a locked site. Check stale revisions, alternate URLs, failure before and after switching traffic, and retirement. Keep live rehearsals separate and obtain approval first.
