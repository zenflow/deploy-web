import assert from 'node:assert/strict'
import {appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs'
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

function route(name) {
  const path = name.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')
  return '/' + path.split('/').map(encodeURIComponent).join('/')
}

class Exposure extends Error {}

export async function check(origin, directory, {preview, password, exact, sha, customWorker}, request = fetch, pause = delay) {
  const get = (path, options) => request(origin + path, {redirect: 'manual', signal: AbortSignal.timeout(15000), ...options})
  const files = readdirSync(directory, {recursive: true}).filter(name =>
    !['index.html', '_headers', '_redirects', '.assetsignore'].includes(name) && statSync(join(directory, name)).isFile())
  const headers = {}
  if (password) {
    const login = value => get('/', {method: 'POST', headers: {Origin: origin}, body: new URLSearchParams({password: value})})
    const path = files.length ? route(files[0]) : '/index.html'
    const denied = r => r.status === 401 && r.headers.get('cache-control')?.includes('no-store') &&
      r.headers.get('x-site-revision') === sha
    for (let attempt = 1; ; attempt++) {
      const probes = await Promise.all([get('/'), get(path), get(path, {method: 'HEAD'}),
        get(path, {headers: {Range: 'bytes=0-3'}})])
      if (!exact) probes.push(await login(crypto.randomUUID()))
      for (const r of probes) await r.body?.cancel()
      if (probes.some(r => r.ok || r.status === 304 || r.headers.has('set-cookie')))
        throw new Exposure('Unexpected anonymous access at ' + origin)
      if (exact) {
        assert(probes.every(r => [403, 404, 530].includes(r.status)), 'Alternate host reachable')
        return
      }
      if (probes.every(denied)) break
      assert(probes.every(r => [401, 404, 503].includes(r.status)), 'Unexpected anonymous access')
      assert(attempt < 4, 'Missing or stale gate at ' + origin)
      await pause(5000)
    }
    const signIn = await login(password)
    headers.Cookie = signIn.headers.get('set-cookie')?.split(';')[0]
    assert(signIn.status === 303 && headers.Cookie, 'Login failed')
  }

  async function verify(path, name) {
    const expected = name && readFileSync(join(directory, name))
    for (let attempt = 1; ; attempt++) {
      const response = await get(path, {headers, method: name ? 'GET' : 'HEAD'})
      if (response.status === 200) {
        if (preview) assert.match(response.headers.get('x-robots-tag') ?? '', /(?:^|,)\s*noindex\s*(?:,|$)/i,
          'Missing noindex at ' + origin + path)
        if (!name) {
          if (response.headers.get('x-site-revision') === sha) return
        } else if (expected.equals(Buffer.from(await response.arrayBuffer()))) return
      } else await response.body?.cancel()
      assert(attempt < 4, 'Missing or stale content at ' + origin + path)
      await pause(5000)
    }
  }
  const home = password ? '/?review=' + sha : '/'
  // Only the Worker knows which URLs correspond to its stored files.
  if (customWorker) return verify(home)
  await verify(home, 'index.html')
  for (let i = 0; i < files.length; i += 6) {
    await Promise.all(files.slice(i, i + 6).map(name => verify(route(name), name)))
  }
}

async function run(env) {
  const {GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: repo, SITE: site, SITE_PASSWORD: password} = env
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH))
  const {sha, preview, closed} = operation(event, payload, repo)
  assert.match(sha, /^[a-f0-9]{40}$/)
  target(site, preview)
  const locked = env.PROTECTED === 'true'
  const customWorker = env.CUSTOM_WORKER === 'true'
  const rehearsal = env.DRY_RUN === 'true'
  const record = 'retirement/preview.json'
  if (process.argv[2] === '--inventory') {
    assert(closed && !rehearsal)
    const plan = await workers(site).inventory(preview)
    assert(plan.path || Number(env.GITHUB_RUN_ATTEMPT) === 1, 'Lost retirement inventory. Check old links manually.')
    mkdirSync('retirement', {recursive: true})
    return writeFileSync(record, JSON.stringify(plan), {flag: 'wx'})
  }
  let cwd, assets
  if (!closed) {
    assert(!locked || payload.repository.private, 'Password protection requires a private repository')
    cwd = mkdtempSync(join(tmpdir(), 'site-'))
    assets = stage({site, preview, cwd, compatibilityDate: env.COMPATIBILITY_DATE,
      directory: customWorker ? 'output/assets' : 'output',
      script: customWorker && {revision: sha, bundle: readFileSync('output/worker.mjs')},
      gate: locked && {revision: sha}})
    if (!customWorker) readFileSync(join(assets, 'index.html'))
    dryRun(cwd, preview)
  }
  function summary(message) {
    console.log(message)
    appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n')
  }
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
    assert.equal(data.number, payload.number, 'Unexpected PR')
    assert.equal(data.state, closed ? 'closed' : 'open', 'Review changed state')
    assert.equal(operation(event, {...payload, pull_request: data}, repo).sha, sha, 'Stale PR')
  }
  if (closed) {
    if (!locked) return api.retirePublic(preview, current)
    return api.retire(preview, current, JSON.parse(readFileSync(record)))
  }
  assert(locked === Boolean(password) && (!locked || (password.trim() && password.length <= 256 && !/[\r\n]/.test(password))),
    'Check password-protected and SITE_PASSWORD before upload')
  const links = await api.deploy({preview, cwd, sha, current, secrets: locked && {SITE_PASSWORD: password},
    async verify({moving, exact, version}) {
      const alternate = exact ?? (locked && 'https://' + version.slice(0, 8) + '-' + site)
      const options = {preview, password, sha, customWorker}
      try {
        if (alternate) await check(alternate, assets, {...options, exact: true})
        await check(moving, assets, options)
      } catch (error) {
        if (!(error instanceof Exposure)) throw error
        await current()
        if (preview) await api.retire(preview, current)
        else if ((await api.active()).version === version) await api.disable()
        throw error
      }
    }})
  if (preview && !locked) summary(`[Review this revision](${links.exact}/) · [Follow this PR](${links.moving}/)`)
  else summary(`[${preview ? 'Review this revision' : 'Production'}](${links.moving}/${preview ? '?review=' + sha : ''})`)
  summary('Verified ' + sha)
  appendFileSync(env.GITHUB_OUTPUT, `url=${links.moving}\nexact=${locked ? '' : links.exact ?? ''}\n`)
}

if (import.meta.main) await run(process.env)
