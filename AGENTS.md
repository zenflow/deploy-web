# Maintaining this skill

Read and follow the [shared maintenance instructions](https://github.com/zenflow/skills/blob/main/docs/maintain.md) for edits, PRs and releases. Before editing, read `README.md` and the skill's `SKILL.md` on the current branch.

Preserve unrelated work. Treat examples as tests unless the user requests real action. Never commit credentials or private data.

Squash approved PRs with the checked PR title as the commit title. Include only intentional release highlights and footers. Verify the resulting commit and release run.

If a guide is unavailable, report which instructions or checks you couldn't verify.

## Required skills

Before starting work, use manage-skills to load and follow
the skills below. If unable, stop and tell me why.

- `DietrichGebert/ponytail`
- `zenflow/orchestrate-progress`

## Deployment checks

Use a disposable site with synthetic content. Try both README requests in fresh sessions. Check which requirements load and how the agent handles a changed base, a private asset reachable by another URL and a failed release. Keep live tests separate from local dry runs. Changes here never authorize deploying an app.
