import assert from 'node:assert/strict'
import {hash, randomUUID} from 'node:crypto'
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

// Treat the bundle as data in the credentialed job. Only assets/ goes to the asset binding.
export function protectedWorker(directory) {
  const routes = JSON.parse(readFileSync(join(directory, 'routes.json')))
  const bundle = readFileSync(join(directory, 'worker.mjs'))
  assert(bundle.length && routes['/index.html'], 'Expected a Worker and /index.html')
  for (const [path, file] of Object.entries(routes)) {
    assert(/^\/[\w./-]+$/.test(path) && !path.endsWith('/') && !path.includes('//') && !path.split('/').some(p => p === '.' || p === '..'),
      'Expected a local route')
    assert.match(file.sha256, /^[a-f0-9]{64}$/)
  }
  return {routes, bundle}
}

export class Exposure extends Error {}

export async function check(origin, directory, {preview, password, exact, sha, routes}, request = fetch, pause = delay) {
  const get = (path, options) => request(origin + path, {redirect: 'manual', signal: AbortSignal.timeout(60000), ...options})
  const files = readdirSync(directory, {recursive: true}).filter(name =>
    !['_headers', '_redirects', '.assetsignore'].includes(name) && statSync(join(directory, name)).isFile())
  const paths = []
  if (routes) {
    assert(password, 'A custom Worker must be protected')
    for (const [path, file] of Object.entries(routes)) {
      paths.push([path, file])
      if (path.endsWith('/index.html')) paths.push([path.slice(0, -10), file])
    }
  } else {
    for (const name of files) paths.push([route(name), name])
  }
  assert(paths.some(([url]) => url === '/'), 'Missing home page')
  const headers = {}
  async function batch(items, verify) {
    for (let i = 0; i < items.length; i += 6) await Promise.all(items.slice(i, i + 6).map(verify))
  }
  if (password) {
    const login = (path, value) => get(path, {method: 'POST', headers: {Origin: origin}, body: new URLSearchParams({password: value})})
    const denied = r => r.status === 401 && r.headers.get('cache-control')?.includes('no-store') &&
      r.headers.get('x-site-revision') === sha
    const privatePaths = routes ? files.map(name => '/' + name.split('/').map(encodeURIComponent).join('/')) : []
    const probes = routes ? [...paths.map(([url]) => url), ...privatePaths] : ['/', paths.find(([url]) => url !== '/')?.[0] ?? '/index.html']
    await batch(probes, async path => {
      for (let attempt = 1; ; attempt++) {
        const responses = await Promise.all([get(path), get(path, {method: 'HEAD'}), get(path, {headers: {Range: 'bytes=0-3'}}),
          ...(!exact && routes ? [login(path, randomUUID())] : [])])
        for (const r of responses) {
          await r.body?.cancel()
          if (r.ok || r.status === 304 || r.headers.has('set-cookie'))
            throw new Exposure((exact ? 'Alternate host reachable' : 'Unexpected anonymous access') + ' at ' + origin + path)
        }
        if (exact) {
          assert(responses.every(r => [403, 404, 530].includes(r.status)), 'Alternate host reachable')
          return
        }
        if (responses.every(denied)) return
        assert(responses.every(r => [401, 404, 503].includes(r.status)), 'Unexpected anonymous access')
        const stale = responses.find(r => !denied(r))
        console.log('Gate check', path, stale.status, stale.headers.get('cf-ray'), stale.headers.get('cf-cache-status'))
        assert(attempt < 4, 'Missing or stale gate at ' + origin + path)
        await pause(routes ? 15000 : 5000)
      }
    })
    if (exact) return
    const signIn = await login('/', password)
    headers.Cookie = signIn.headers.get('set-cookie')?.split(';')[0]
    assert(signIn.status === 303 && headers.Cookie, 'Login failed')
    await batch(privatePaths, async path => {
      const r = await get(path, {headers})
      await r.body?.cancel()
      if (r.ok || r.status === 304) throw new Exposure('Private asset reachable at ' + origin + path)
      assert.equal(r.status, 404, 'Expected private asset to be hidden at ' + path)
    })
  }
  await batch(paths, async ([url, file]) => {
    const path = password && url === '/' ? '/?review=' + sha : url
    const expected = routes ? file.sha256 : readFileSync(join(directory, file))
    for (let attempt = 1; ; attempt++) {
      const response = await get(path, {headers})
      if (response.status === 200) {
        if (preview) assert.match(response.headers.get('x-robots-tag') ?? '', /(?:^|,)\s*noindex\s*(?:,|$)/i,
          'Missing noindex at ' + origin + path)
        const bytes = Buffer.from(await response.arrayBuffer())
        if (!routes && expected.equals(bytes)) return
        if (routes && response.headers.get('x-site-revision') === sha && hash('sha256', bytes) === expected) return
      } else await response.body?.cancel()
      assert(attempt < 4, 'Missing or stale file at ' + origin + path)
      await pause(5000)
    }
  })
}

async function run(env) {
  const {GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: repo, SITE: site, SITE_PASSWORD: password} = env
  const payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH))
  const {sha, preview, closed} = operation(event, payload, repo)
  assert.match(sha, /^[a-f0-9]{40}$/)
  target(site, preview)
  const locked = env.PROTECTED === 'true'
  const custom = env.CUSTOM === 'true'
  assert(!custom || (locked && payload.repository.private), 'A custom Worker needs a private, protected site')
  const rehearsal = env.DRY_RUN === 'true'
  const record = 'retirement/preview.json'
  if (process.argv[2] === '--inventory') {
    assert(closed && !rehearsal)
    const plan = await workers(site).inventory(preview)
    assert(plan.path || Number(env.GITHUB_RUN_ATTEMPT) === 1, 'Lost retirement inventory. Check old links manually.')
    mkdirSync('retirement', {recursive: true})
    return writeFileSync(record, JSON.stringify(plan), {flag: 'wx'})
  }
  let cwd, assets, delivery
  if (!closed) {
    cwd = mkdtempSync(join(tmpdir(), 'site-'))
    if (custom) delivery = protectedWorker('output')
    assets = stage({site, preview, cwd, directory: custom ? 'output/assets' : 'output', compatibilityDate: env.COMPATIBILITY_DATE,
      gate: locked && {revision: sha, bundle: delivery?.bundle}})
    if (!custom) readFileSync(join(assets, 'index.html'))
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
      const options = {preview, password, sha, routes: delivery?.routes}
      try {
        if (alternate) await check(alternate, assets, {...options, exact: true})
        await check(moving, assets, options)
      } catch (error) {
        if (custom && error instanceof Exposure) {
          await current()
          if (preview) await api.retire(preview, current)
          else if ((await api.active()).version === version) await api.disable()
        }
        throw error
      }
    }})
  if (preview && !locked) summary(`[Review this revision](${links.exact}/) · [Follow this PR](${links.moving}/)`)
  else summary(`[${preview ? 'Review this revision' : 'Production'}](${links.moving}/${preview ? '?review=' + sha : ''})`)
  summary('Verified ' + sha)
  appendFileSync(env.GITHUB_OUTPUT, `url=${links.moving}\nexact=${locked ? '' : links.exact ?? ''}\n`)
}

if (import.meta.main) await run(process.env)
