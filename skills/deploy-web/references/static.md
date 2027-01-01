# Static sites on Workers

The project owns the build and tests. Deploy Web takes a directory containing the finished site, including `index.html`. Start with a [dedicated Worker](workers.md#connect-once) serving on workers.dev. Keep any existing compatibility date during migration. For a new site set it to today.

## Plain files

Save as `.github/workflows/deploy.yml`. Replace the example hostname. The default directory is `public/`.

```yaml
name: Deploy
on:
  pull_request:
    branches: [main]
    types: [opened, reopened, synchronize, closed]
  push:
    branches: [main]
permissions:
  contents: read
  pull-requests: read
jobs:
  site:
    uses: zenflow/deploy-web/.github/workflows/workers.yml@stable
    with:
      site: example.team.workers.dev
    secrets:
      CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
```

`@stable` follows reviewed releases. Pin the workflow to a full release commit if you review updates independently. Use `dry-run: true` under `with` for a rehearsal. A [Preview dry run](https://developers.cloudflare.com/cf/projects/) validates arguments only.

## Generated sites

Change just the `with` block. Run any Bash build or project script on Ubuntu with Node 24. Install other tools there as needed. The build receives `HEAD_SHA` and `SITE_ORIGIN` without deployment credentials.

```yaml
    with:
      site: example.team.workers.dev
      build: |
        npm ci
        npm test
        npm run build
      directory: dist/live
      preview-directory: dist/review
      compatibility-date: '2026-06-01'
```

Omit `preview-directory` to use the same directory for both. Stage only intended files. Hidden files travel too. Inspect generated headers, redirects and the production inventory. Keep drafts, credentials and private inputs out of both directories. A fresh job deploys the selected artifact with [`cf --prebuilt`](https://developers.cloudflare.com/cf/projects/#deploy-a-prebuilt-build). It checks the served bytes of every selected file at its [canonical URL](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/), excluding Cloudflare control files. Remove ignored files and redirect sources from the staged output. Use the job outputs `url` and `exact` for extra app checks.

## Password protection

Use a private repository. Readers with access to GitHub artifacts can read the files. Set `password-protected: true` under `with` and pass `SITE_PASSWORD: ${{ secrets.SITE_PASSWORD }}` under `secrets`. Choose a strong single-line password of up to 256 characters. Before enabling Preview URLs on an existing Worker, check access to every retained [Version URL](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/). The settings can be coupled. Test with synthetic files first.

The [gate](https://github.com/zenflow/deploy-web/blob/stable/cloudflare/password.mjs) runs [before every asset](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/). Sign-in lasts seven days per host. POST to `/logout` to sign out. The review link carries the revision. The workflow checks signed-out GET, HEAD and Range requests before signing in. It also tests the alternate deployment or version host. The gate rejects these hosts and `exact` stays empty. When rotating the password, redeploy or retire every retained preview too.

## Prove the setup

Use a visible edit and a second commit. Verify the change on each review link, unchanged production, then retirement. For protected files try signed-out GET, HEAD, Range, wrong credentials, authenticated downloads and old links after a change. Repeat this rehearsal when the relevant behavior changes. Keep app-specific checks such as PDF seeking.

For branch reviews before a PR, custom file delivery or independent publication gates, keep those decisions in the app and use the same [staging](https://github.com/zenflow/deploy-web/blob/stable/cloudflare/static.mjs) and [deployment](https://github.com/zenflow/deploy-web/blob/stable/cloudflare/workers.mjs) modules at one reviewed revision. Preserve the existing approval and withdrawal checks. Never upload private asset parts as a public site.
