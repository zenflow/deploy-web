import assert from 'node:assert/strict'
import {execFile, execFileSync} from 'node:child_process'
import {appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {promisify} from 'node:util'

const cli = join(import.meta.dirname, 'node_modules/.bin/cf')
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

// Read Git objects, never caller scripts, filters, symlinks or untracked files.
export function stage(source, sha, cwd) {
  const git = (...args) => execFileSync('git', args, {
    cwd: source, env: {PATH: process.env.PATH}, maxBuffer: 26 * 1024 * 1024
  })
  assert.equal(git('rev-parse', 'HEAD').toString().trim(), sha, 'Wrong checkout')
  const tree = git('rev-parse', 'HEAD:public').toString().trim()
  const files = new Map()
  for (const item of git('ls-tree', '-rz', tree).toString().split('\0').slice(0, -1)) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t([^\x00-\x1f\\]+)$/u.exec(item)
    assert(match, 'Expected regular files under public/')
    const [, blob, path] = match
    assert(!path.split('/').some(part => part.startsWith('.')), 'Hidden file under public/')
    assert(!['_headers', '_redirects', '_worker.js'].includes(path), 'Unexpected Cloudflare control file')
    const url = '/' + path.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')
    const route = url.split('/').map(encodeURIComponent).join('/')
    assert(route !== '/notes.txt' && !files.has(route), 'Reserved or duplicate URL: ' + route)
    const target = join(cwd, 'public', path)
    mkdirSync(dirname(target), {recursive: true})
    writeFileSync(target, git('cat-file', 'blob', blob), {flag: 'wx'})
    files.set(route, target)
  }
  assert(files.has('/'), 'Missing public/index.html')
  return {tree, files}
}

export async function deploy(env, event, {request = fetch, pause = delay, source = 'source', cliEndpoint} = {}) {
  const {GITHUB_EVENT_NAME: kind, GITHUB_REPOSITORY: repo, GITHUB_SHA, GH_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, ORIGIN: origin} = env
  const [worker, subdomain] = (origin || '').slice(8).split('.')
  assert(worker && subdomain && label.test(worker) && label.test(subdomain) &&
    origin === 'https://' + worker + '.' + subdomain + '.workers.dev', 'Expected production workers.dev origin')
  assert(token && /^[a-f0-9]{32}$/i.test(account), 'Set both Cloudflare Actions secrets')
  assert(GH_TOKEN && event.repository.full_name === repo && env.GITHUB_ACTOR !== 'dependabot[bot]')
  const push = kind === 'push'
  const close = kind === 'pull_request_target'
  const number = event.number
  const name = 'pr-' + number
  const moving = origin.replace('https://', 'https://' + name + '-')
  const sha = push ? GITHUB_SHA : event.pull_request.head.sha
  assert.match(sha, /^[a-f0-9]{40}$/)
  if (push) {
    assert(event.ref === 'refs/heads/main' && !event.deleted && event.after === sha, 'Expected main push')
  } else {
    assert(Number.isSafeInteger(number) && number > 0)
    assert(close ? event.action === 'closed' :
      kind === 'pull_request' && ['opened', 'reopened', 'synchronize'].includes(event.action))
    eligible(event.pull_request)
  }

  function eligible(pr) {
    assert(pr.state === (close ? 'closed' : 'open') && pr.head.sha === sha && pr.head.ref !== 'main' &&
      pr.head.repo?.full_name === repo && pr.base.repo.full_name === repo &&
      pr.base.ref === 'main' && pr.user.login !== 'dependabot[bot]', 'Stale or ineligible PR')
  }

  async function api(url, credential, body, allowMissing = false) {
    const response = await request(url, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: {Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json'},
      redirect: 'error', signal: AbortSignal.timeout(20000)
    })
    const data = await response.json()
    if (allowMissing && response.status === 404 && data.errors?.some(e => e.code === 10025)) return null
    assert(response.ok && data.success !== false, new URL(url).hostname + ' HTTP ' + response.status)
    return data
  }

  const github = 'https://api.github.com/repos/' + repo
  async function current() {
    if (push) {
      const ref = await api(github + '/git/ref/heads/main', GH_TOKEN)
      assert.equal(ref.object.sha, sha, 'Stale main')
    } else {
      eligible(await api(github + '/pulls/' + number, GH_TOKEN))
    }
  }

  const cf = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/'
  const deployments = cf + 'scripts/' + worker + '/deployments'
  async function active() {
    const {result} = await api(deployments, token)
    const live = result.deployments[0]
    assert(live?.id && live.versions.length === 1 && live.versions[0].percentage === 100,
      'Expected one live Worker version')
    const version = live.versions[0].version_id
    assert.match(version, uuid)
    return {id: live.id, version}
  }

  function exactURL(urls) {
    const url = urls?.map(u => u.replace(/\/$/, '')).find(u => /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(u) &&
      u.endsWith('-' + origin.slice(8)) && u !== moving)
    assert(url && label.test(url.slice(8).split('.')[0]),
      'Missing exact deployment URL on the expected Worker')
    return url
  }

  const hasAlias = urls => urls?.some(url => url === moving || url === moving + '/')

  async function probe(url, expected, preview = false) {
    for (let attempt = 1; ; attempt++) {
      const response = await request(url, {redirect: 'error', signal: AbortSignal.timeout(15000)})
      if (!expected && (response.status === 404 || (close && response.status === 410))) return
      if (expected && response.status === 200) {
        const noindex = /(^|,)\s*noindex\s*(,|$)/i.test(response.headers.get('x-robots-tag') || '')
        if (noindex === preview && Buffer.from(await response.arrayBuffer()).equals(readFileSync(expected))) return
      }
      assert(attempt < 3 && [200, 404].includes(response.status),
        'Verification failed at ' + url + ' (HTTP ' + response.status + ')')
      await pause(10000)
    }
  }

  async function audit(url, files) {
    for (const [path, file] of files) await probe(url + path, file, !push)
    await probe(url + '/notes.txt')
  }

  const cwd = mkdtempSync(join(tmpdir(), 'deploy-web-'))
  const output = join(cwd, 'version.jsonl')
  async function run(...args) {
    const {stdout} = await promisify(execFile)(cli, args, {cwd, env: {
      PATH: process.env.PATH, HOME: cwd, CI: 'true', WRANGLER_SEND_METRICS: 'false',
      CF_TELEMETRY_DISABLED: '1', WRANGLER_OUTPUT_FILE_PATH: output,
      CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token,
      CLOUDFLARE_API_BASE_URL: cliEndpoint
    }})
    if (stdout.trim()) return JSON.parse(stdout)
  }

  async function cleanup() {
    const base = cf + 'workers/' + worker + '/previews/'
    const info = await api(base + name, token, undefined, true)
    if (!info) {
      await probe(moving + '/')
      return 'No Preview found for ' + name + '. Alias absent. Check any previously recorded revision URLs separately.'
    }
    assert.equal(info.result.name, name)
    assert(hasAlias(info.result.urls), 'Unexpected Preview origin')
    assert(info.result.id, 'Missing Preview ID')
    const id = encodeURIComponent(info.result.id)
    const urls = [moving]
    for (let page = 1; ; page++) {
      const {result, result_info: pages} = await api(base + id + '/deployments?page=' + page, token)
      urls.push(...result.map(entry => exactURL(entry.urls)))
      assert(pages.page === page && Number.isInteger(pages.total_pages))
      if (page >= pages.total_pages) break
    }
    await current()
    console.log('Preview URLs to check after deletion', urls)
    await run('previews', 'delete', name, '--worker', worker, '--force')
    for (const url of urls) await probe(url + '/')
    return 'Verified withdrawal at the root of ' + urls.length + ' URLs for ' + name
  }

  async function execute() {
    await current()
    const before = await active()
    if (close) {
      const message = await cleanup()
      assert.deepEqual(await active(), before, 'Production changed during cleanup')
      await current()
      return message
    }

    const {tree, files} = stage(source, sha, cwd)
    const config = {worker: {name: worker, compatibilityDate: '2026-12-31'}}
    writeFileSync(join(cwd, 'cloudflare.config.ts'), 'export default ' + JSON.stringify(config))
    const candidate = 'Commit `' + sha + '` · public tree `' + tree + '`'
    console.log(candidate)
    await current()
    if (!push) {
      const result = await run('previews', 'deploy', './public', '--preview-name', name)
      assert(result.preview_name === name && result.deployment_id && hasAlias(result.preview_urls))
      const exact = exactURL(result.deployment_urls)
      console.log('Checking Preview deployment', result.deployment_id, exact)
      await audit(exact, files)
      await audit(moving, files)
      assert.deepEqual(await active(), before, 'Production changed during review')
      await current()
      return '[Review this revision](' + exact + '/) · [Follow this PR](' + moving + '/)\n\n' +
        candidate + '\n\nPublic links. Production unchanged.'
    }

    console.log('Previous deployment and rollback version', before)
    await run('workers', 'versions', 'create', './public', '--message', sha)
    const records = readFileSync(output, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const uploaded = records.findLast(r => r.type === 'version-upload')
    assert.equal(uploaded?.worker_name, worker)
    const version = uploaded.version_id
    assert.match(version, uuid)
    console.log('Uploaded version', version)
    assert.deepEqual(await active(), before, 'Production changed before promotion')
    await current()
    const {result} = await api(deployments, token, {
      strategy: 'percentage', versions: [{version_id: version, percentage: 100}]
    })
    const expected = {id: result.id, version}
    assert.deepEqual(await active(), expected)
    await audit(origin, files)
    assert.deepEqual(await active(), expected)
    await current()
    return '[Verified production](' + origin + '/) · ' + candidate +
      '\n\nActive version `' + version + '` · Rollback version `' + before.version + '`'
  }

  try {
    return await execute()
  } finally {
    rmSync(cwd, {force: true, recursive: true})
  }
}

if (import.meta.main) {
  const message = await deploy(process.env, JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH)))
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n')
}
