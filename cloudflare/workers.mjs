import {promisify} from 'node:util'
import assert from 'node:assert/strict'
import {execFile, execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

const cli = resolve(import.meta.dirname, '../node_modules/.bin/cf')
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

export function target(site, preview) {
  assert.match(site, /^[a-z0-9][a-z0-9-]*\.[a-z0-9-]+\.workers\.dev$/)
  if (preview !== undefined) assert.match(preview, /^[a-z0-9][a-z0-9-]*$/)
  const host = preview ? preview + '-' + site : site
  assert(host.split('.')[0].length <= 63, 'Shorten the Preview or Worker name')
  return {worker: site.split('.')[0], site, preview, host}
}

// Read only the service's own settings and deployments. Account-wide discovery requires broader access.
export function workers(site, env = process.env, request = fetch, pause = delay) {
  const {worker} = target(site)
  const {CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token} = env
  assert(token && /^[\da-f]{32}$/i.test(account), 'Check both Cloudflare Actions secrets')
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/'
  const script = 'scripts/' + worker
  const previews = 'workers/' + worker + '/previews/'
  async function api(path, {method = 'GET', body, optional} = {}) {
    const response = await request(base + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
      body: JSON.stringify(body)
    })
    const data = await response.json()
    if (optional && response.status === 404 && data.errors?.some(e => e.code === 10025)) return null
    assert(response.ok && data.success, `Cloudflare ${method} ${path} HTTP ${response.status}${JSON.stringify(data.errors?.map(e => e.code))}`)
    return data
  }

  async function active() {
    const {result} = await api(script + '/deployments')
    const current = result.deployments[0]
    assert(current?.id && current.versions.length === 1 && current.versions[0].percentage === 100,
      'Expected one active version at 100%. Check the Worker starter or traffic split.')
    const version = current.versions[0].version_id
    assert.match(version, uuid)
    return {id: current.id, version}
  }

  async function deploy({preview, sha, cwd, secrets, current, verify, before = undefined}) {
    const {host} = target(site, preview)
    const previous = before ?? await active()
    await current()
    const result = await upload({worker, preview, sha, cwd, secrets, env})
    if (preview) {
      const {preview_name, deployment_id, preview_urls, deployment_urls} = result
      const moving = 'https://' + host
      assert(preview_name === preview && deployment_id && preview_urls.map(origin).includes(moving), 'Unexpected Preview URL')
      const exact = deployment_urls.map(origin).find(url => alternate(url, site) && url !== moving)
      assert(exact, 'No exact deployment URL on this Worker')
      console.log('Preview deployment', deployment_id, sha)
      await verify({moving, exact})
      assert.deepEqual(await active(), previous, 'Production changed during review')
      await current()
      return {moving, exact}
    }
    assert.equal(result.worker_name, worker)
    const version = result.version_id
    assert.match(version, uuid)
    console.log('Uploaded', sha, version, 'Rollback version', previous.version)
    assert.deepEqual(await active(), previous, 'Production changed during upload')
    await current()
    const {result: deployment} = await api(script + '/deployments', {
      method: 'POST', body: {strategy: 'percentage', versions: [{version_id: version, percentage: 100}],
        annotations: {'workers/message': sha}}
    })
    const live = {id: deployment.id, version}
    const moving = 'https://' + site
    assert.deepEqual(await active(), live)
    await verify({moving, version})
    assert.deepEqual(await active(), live)
    return {moving}
  }

  async function lookup(name) {
    const {host} = target(site, name)
    assert(name, 'Expected a named Preview')
    const data = await api(previews + name, {optional: true})
    if (!data) return null
    const {id, urls} = data.result
    assert(id && data.result.name === name && urls.map(origin).includes('https://' + host), 'Unexpected Preview identity')
    return previews + encodeURIComponent(id)
  }

  async function latest(name) {
    const path = await lookup(name)
    return path && (await api(path + '/deployments/latest')).result
  }

  async function inventory(name) {
    const path = await lookup(name)
    const urls = new Set(['https://' + target(site, name).host])
    const perPage = 100
    let pages, total, pageSize, seen = 0
    for (let page = 1; path; page++) {
      const {result, result_info: info} = await api(path + `/deployments?page=${page}&per_page=${perPage}`)
      assert(Array.isArray(result), 'Invalid Preview deployment list')
      const before = urls.size
      for (const row of result) {
        assert(row.urls?.length && row.urls.map(origin).every(url => alternate(url, site)), 'Check nonstandard Preview URLs')
        row.urls.map(origin).forEach(url => urls.add(url))
      }
      // Both totals are optional. Without either, keep going until a short page.
      pages ??= info?.total_pages
      total ??= info?.total_count
      pageSize ??= info?.per_page
      seen += result.length
      if (!result.length) {
        assert(pages == null || (page === 1 && pages <= 1), 'Incomplete Preview inventory')
        break
      }
      assert(urls.size > before, 'Repeated Preview deployment page')
      if (pages != null) {
        assert(Number.isInteger(pages) && pages >= page, 'Invalid Preview pagination')
        if (page === pages) break
      } else if (total != null) {
        if (seen >= total) break
      } else if (result.length < (pageSize ?? perPage)) break
    }
    assert(total == null || seen === total, 'Incomplete Preview inventory')
    return {path, urls: [...urls]}
  }

  async function retire(name, current, saved) {
    const {path, urls} = saved ?? await inventory(name)
    assert(urls[0] === 'https://' + target(site, name).host && urls.every(url => alternate(url, site)),
      'Unexpected retirement URLs')
    const existing = await lookup(name)
    if (existing) {
      assert.equal(existing, path, 'Preview changed since inventory')
      await current()
      await api(existing, {method: 'DELETE'})
    }
    for (const url of urls) {
      for (let attempt = 1; ; attempt++) {
        const r = await request(url, {redirect: 'manual', signal: AbortSignal.timeout(15000)})
        if (await withdrawn(r, url, urls[0])) break
        assert(attempt < 5, 'Preview still responds at ' + url)
        await pause(3000)
      }
    }
    assert.equal(await lookup(name), null, 'Preview still exists')
  }
  return {active, deploy, latest, inventory, retire,
    settings: async () => (await api(script + '/settings')).result,
    subdomain: async () => (await api(script + '/subdomain')).result,
    disable: () => api(script + '/subdomain', {method: 'POST', body: {enabled: false, previews_enabled: false}})}
}

const origin = url => url.replace(/\/$/, '')

async function withdrawn(response, url, moving) {
  // Deleted deployment hosts can return Cloudflare's 1101 page. The moving
  // URL must already be gone, and the API must still confirm deletion.
  if (url !== moving && response.status === 500 && response.headers.get('x-preview-user-error') === 'true' &&
      response.headers.get('content-type')?.startsWith('text/html')) {
    const html = await response.text()
    if (!html.includes(`<title>Worker threw exception | ${new URL(url).host} | Cloudflare`) ||
        !html.includes('<span class="cf-error-code">1101</span>')) return false
    console.warn('Cloudflare returned Preview error 1101 at ' + url)
    return true
  }
  await response.body?.cancel()
  return [404, 410, 530].includes(response.status)
}

function alternate(url, site) {
  return /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(url) && url.endsWith('-' + site)
}

// The CLI's preview stdout is JSON. Version uploads put their record in the structured output file.
async function upload({worker, sha, preview, cwd, env, secrets}) {
  const temp = mkdtempSync(join(tmpdir(), 'cf-'))
  try {
    const log = join(temp, 'output.jsonl')
    const args = preview ? ['previews', 'deploy', '--preview-name', preview] :
      ['workers', 'versions', 'create', '--message', sha]
    if (secrets) {
      const path = join(temp, 'secrets.json')
      writeFileSync(path, JSON.stringify(secrets), {mode: 0o600})
      args.push('--secrets-file', path)
    }
    const {stdout} = await promisify(execFile)(cli, [...args, '--prebuilt', '--worker', worker], {
      cwd, encoding: 'utf8', timeout: 240000,
      env: {PATH: process.env.PATH, HOME: temp, CI: 'true', WRANGLER_OUTPUT_FILE_PATH: log,
        CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID,
        CLOUDFLARE_API_BASE_URL: env.CLOUDFLARE_API_BASE_URL}
    })
    if (preview) return JSON.parse(stdout)
    return readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .findLast(record => record.type === 'version-upload')
  } finally {
    rmSync(temp, {recursive: true, force: true})
  }
}

export function dryRun(cwd, preview) {
  const args = preview ? ['previews', 'deploy', '--preview-name', preview] : ['workers', 'versions', 'create']
  execFileSync(cli, [...args, '--prebuilt', '--dry-run'], {cwd, stdio: 'inherit',
    env: {PATH: process.env.PATH, HOME: cwd, CI: 'true'}})
}
