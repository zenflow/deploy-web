import assert from 'node:assert/strict'
import {appendFileSync, mkdtempSync, readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {dryRun, target, workers} from './workers.mjs'
import {stage} from './static.mjs'

export function operation(event, payload, repo) {
  assert.equal(payload.repository.full_name, repo)
  if (event === 'push') {
    assert(payload.ref === 'refs/heads/main' && !payload.deleted, 'Only a push to main may release')
    return {sha: payload.after}
  }
  const pr = payload.pull_request
  assert(event === 'pull_request' && ['opened', 'reopened', 'synchronize', 'closed'].includes(payload.action))
  assert(pr.head.repo?.full_name === repo && pr.base.repo.full_name === repo && pr.base.ref === 'main' &&
    pr.head.ref !== 'main' && pr.user.login !== 'dependabot[bot]' && Number.isSafeInteger(payload.number))
  return {sha: pr.head.sha, preview: 'pr-' + payload.number, closed: payload.action === 'closed'}
}

export async function check(origin, directory, {preview, password, exact, sha}, request = fetch) {
  const get = (path, options) => request(origin + path, {redirect: 'manual', signal: AbortSignal.timeout(15000), ...options})
  const expected = readFileSync(join(directory, 'index.html'))
  for (let attempt = 1; ; attempt++) {
    const page = await get('/')
    if (password) {
      const asset = readdirSync(directory, {recursive: true, withFileTypes: true})
        .find(f => f.isFile() && !['_headers', '_redirects', 'index.html'].includes(f.name))
      const path = asset ? '/' + join(asset.parentPath.slice(directory.length), asset.name).replace(/^\/+/, '') : '/index.html'
      const probes = [page, ...await Promise.all([get(path), get(path, {method: 'HEAD'}),
        get(path, {headers: {Range: 'bytes=0-3'}})])]
      for (const r of probes) await r.body?.cancel()
      const denied = r => r.status === 401 && r.headers.get('cache-control')?.includes('no-store') &&
        r.headers.get('x-site-revision') === sha
      if (exact) {
        assert(probes.every(r => [403, 404, 530].includes(r.status)), 'Alternate host reachable')
        return
      }
      if (probes.every(denied)) {
        const signIn = await get('/', {method: 'POST', headers: {Origin: origin}, body: new URLSearchParams({password})})
        const cookie = signIn.headers.get('set-cookie')?.split(';')[0]
        assert(signIn.status === 303 && cookie, 'Login failed')
        const response = await get('/?review=' + sha, {headers: {Cookie: cookie}})
        if (response.status === 200 && expected.equals(Buffer.from(await response.arrayBuffer()))) return
      } else assert(probes.every(r => [401, 404, 503].includes(r.status)), 'Unexpected anonymous access')
    } else if (page.status === 200 && expected.equals(Buffer.from(await page.arrayBuffer()))) {
      if (preview) assert.match(page.headers.get('x-robots-tag') ?? '', /\bnoindex\b/i)
      return
    }
    assert(attempt < 4, 'Missing or stale site at ' + origin)
    await delay(5000)
  }
}

async function run(env) {
  const {GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: repo, SITE: site, SITE_PASSWORD: password} = env
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH))
  const {sha, preview, closed} = operation(event, payload, repo)
  assert.match(sha, /^[a-f0-9]{40}$/)
  target(site, preview)
  const locked = env.PROTECTED === 'true'
  const rehearsal = env.DRY_RUN === 'true'
  const cwd = mkdtempSync(join(tmpdir(), 'site-'))
  let assets
  if (!closed) {
    assets = stage({site, preview, cwd, directory: 'output', compatibilityDate: env.COMPATIBILITY_DATE,
      gate: locked && {revision: sha}})
    readFileSync(join(assets, 'index.html'))
    dryRun(cwd, preview)
  }
  const summary = message => appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n')
  if (rehearsal) return summary('Rehearsal only. No Cloudflare credentials or hosted links.')
  const api = workers(site)
  async function current() {
    const endpoint = preview ? '/pulls/' + payload.number : '/git/ref/heads/main'
    const response = await fetch('https://api.github.com/repos/' + repo + endpoint, {
      headers: {Authorization: 'Bearer ' + env.GH_TOKEN}, redirect: 'error', signal: AbortSignal.timeout(15000)
    })
    assert(response.ok, 'Cannot confirm the current GitHub revision')
    const data = await response.json()
    if (!preview) return assert.equal(data.object.sha, sha, 'Stale main')
    assert.equal(data.state, closed ? 'closed' : 'open', 'Review changed state')
    assert.equal(operation(event, {...payload, pull_request: data}, repo).sha, sha, 'Stale PR')
  }
  if (closed) return api.retire(preview, current)
  assert(locked === Boolean(password) && (!locked || (password.trim() && password.length <= 256 && !/[\r\n]/.test(password))),
    'Check password-protected and SITE_PASSWORD before upload')
  const links = await api.deploy({preview, cwd, sha, current, secrets: locked && {SITE_PASSWORD: password},
    async verify({moving, exact, version}) {
      const alternate = exact ?? (locked && 'https://' + version.slice(0, 8) + '-' + site)
      if (alternate) await check(alternate, assets, {preview, password, exact: true, sha})
      await check(moving, assets, {preview, password, sha})
    }})
  if (preview && !locked) summary(`[Review this revision](${links.exact}/) · [Follow this PR](${links.moving}/)`)
  else summary(`[${preview ? 'Review this revision' : 'Production'}](${links.moving}/${preview ? '?review=' + sha : ''})`)
  summary('Verified ' + sha)
  appendFileSync(env.GITHUB_OUTPUT, `url=${links.moving}\nexact=${locked ? '' : links.exact ?? ''}\n`)
}

if (import.meta.main) await run(process.env)
