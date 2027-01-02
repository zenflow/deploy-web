# Static sites on Workers

The project owns the build and tests. By default, Deploy Web takes a directory containing the finished site, including `index.html`. Start with a [dedicated Worker](workers.md#connect-once) serving on workers.dev. Keep any existing compatibility date during migration. For a new site set it to today.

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

Omit `preview-directory` to use the same directory for both. Stage only intended files. Hidden files travel too. Inspect generated headers, redirects and the production inventory. Keep drafts, credentials and private inputs out of both directories. A fresh job deploys the selected artifact with [`cf --prebuilt`](https://developers.cloudflare.com/cf/projects/#deploy-a-prebuilt-build). For standard file delivery it checks the served bytes of every selected file at its [canonical URL](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/), excluding Cloudflare control files. Remove ignored files and redirect sources from the staged output. Use the job outputs `url` and `exact` for extra app checks.

## Password protection

Use a private repository. Readers with access to GitHub artifacts can read the files. Set `password-protected: true` under `with` and pass `SITE_PASSWORD: ${{ secrets.SITE_PASSWORD }}` under `secrets`. Choose a strong single-line password of up to 256 characters. Before enabling Preview URLs on an existing Worker, check access to every retained [Version URL](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/). The settings can be coupled. Test with synthetic files first.

The [gate](https://github.com/zenflow/deploy-web/blob/stable/cloudflare/password.mjs) runs [before every asset](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/). Sign-in lasts seven days per host. POST to `/logout` to sign out. The review link carries the revision. The workflow checks signed-out GET, HEAD and Range requests and tries a wrong password before signing in. It also tests the alternate deployment or version host. The gate rejects these hosts and `exact` stays empty. If a probe indicates anonymous access, the workflow tries to retire the affected Preview or disable the live workers.dev address. Confirm containment before retrying. When rotating the password, redeploy or retire every retained preview too.

## Custom Workers

If the site needs a Worker that serves files differently, set `custom-worker: true` under `with`. Access stays public unless you also enable [password protection](#password-protection).

Build one bundled `worker.mjs` beside an `assets/` directory. Only that directory goes into `env.ASSETS`. The Worker runs first. For `HEAD /` return 200 with `X-Site-Revision` set to `env.REVISION`. Include `X-Robots-Tag: noindex` on previews. The workflow checks the home page revision because it cannot infer the site's URLs from stored files. Use the job outputs to test your own routes and contents.

For password protection, the bundle must call [`protect`](https://github.com/zenflow/deploy-web/blob/stable/cloudflare/password.mjs) before serving any file. Pass `env.SITE_HOST`, `env.REVISION` and `env.SITE_PASSWORD` as `host`, `revision` and `password`. Include `X-Site-Revision` on the 401 response too. Test this locally before upload. Deploy Web checks access after upload and does not wrap your code.

## Prove the setup

Use two visibly different commits on a test PR. For a public preview, save the moving link and both revision links from the runs. Verify each revision and that the moving link follows the update. Close without merging. Check all three links independently after closure and again after rerunning cleanup. Confirm none serve the preview and production stayed unchanged. A server error alone cannot prove deletion.

For protected files try signed-out GET, HEAD, Range, wrong credentials and authenticated downloads. Verify old links and direct file URLs cannot serve withdrawn files after an update or closure. Keep app-specific checks such as PDF seeking. Repeat this rehearsal when the relevant behavior changes.

For reviews that must precede a PR or releases outside the PR and main workflow, keep those decisions in the app and use the same [staging](https://github.com/zenflow/deploy-web/blob/stable/cloudflare/static.mjs) and [deployment](https://github.com/zenflow/deploy-web/blob/stable/cloudflare/workers.mjs) modules at one reviewed revision. Preserve the existing approval and withdrawal checks. Never upload private asset parts as a public site.
