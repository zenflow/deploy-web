import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {text} from 'node:stream/consumers'
import test from 'node:test'
import {deploy, stage} from './site.mjs'

const repo = {full_name: 'test/site', private: false}
const origin = 'https://site.example.workers.dev'
const moving = 'https://pr-7-site.example.workers.dev'
const exact = i => 'https://abc' + i + '-site.example.workers.dev'
const account = 'a'.repeat(32)
const env = {GITHUB_REPOSITORY: repo.full_name, GITHUB_EVENT_NAME: 'pull_request',
  GH_TOKEN: 'github', CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: 'local', ORIGIN: origin}
const event = {repository: repo, action: 'opened', number: 7, pull_request: {
  head: {repo, ref: 'review', sha: 'b'.repeat(40)}, base: {repo, ref: 'main'},
  draft: true, user: {login: 'author'}, state: 'open'
}}

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'site-test-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8'}).trim()
  git('init', '-q')
  git('config', 'user.name', 'Local')
  git('config', 'user.email', 'local@example.invalid')
  mkdirSync(join(root, 'public'))
  const write = (path, data) => writeFileSync(join(root, path), data)
  write('notes.txt', 'excluded')
  write('cloudflare.config.ts', 'throw Error("Caller config executed")')
  write('public/index.html', 'B')
  write('public/app.js', 'console.log(42)')
  function commit() {
    git('add', '.')
    git('commit', '-qm', 'test')
    return git('rev-parse', 'HEAD')
  }
  return {root, git, write, commit}
}

test('stage only the exact committed public tree and identify changes across integration', t => {
  const {root, git, write, commit} = project(t)
  const initial = commit()
  const tree = git('rev-parse', 'HEAD:public')
  write('public/untracked', 'ignore')
  write('public/index.html', 'dirty')
  const staged = stage(root, initial, join(root, 'out'))
  assert.equal(staged.tree, tree)
  assert.deepEqual([...staged.files.keys()], ['/app.js', '/'])
  assert.equal(readFileSync(staged.files.get('/'), 'utf8'), 'B')
  git('restore', 'public')
  git('clean', '-fdq')
  write('notes.txt', 'outside the candidate')
  commit()
  assert.equal(git('rev-parse', 'HEAD:public'), tree)
  write('public/index.html', 'changed')
  commit()
  assert.notEqual(git('rev-parse', 'HEAD:public'), tree)
  assert.throws(() => stage(root, initial, root), /Wrong checkout/)
})

test('reject symlinks, hidden files, route collisions and control files before upload', t => {
  const {root, write, commit} = project(t)
  for (const name of ['.env', 'notes.txt', '_headers', '_redirects', 'app.js.html', 'link']) {
    const path = 'public/' + name
    if (name === 'link') symlinkSync('../notes.txt', join(root, path))
    else write(path, 'unexpected')
    const sha = commit()
    assert.throws(() => stage(root, sha, join(root, 'out-' + name)), /regular|Hidden|Reserved|control/)
    rmSync(join(root, path))
  }
})

test('refuse ineligible events and incomplete setup before any API request', async () => {
  let calls = 0
  const reject = async (settings, payload = event) => {
    await assert.rejects(deploy({...env, ...settings}, payload, {request() { calls++ }}))
    assert.equal(calls, 0)
  }
  for (const change of [{GITHUB_EVENT_NAME: 'pull_request_target'}, {GITHUB_ACTOR: 'dependabot[bot]'},
    {CLOUDFLARE_API_TOKEN: ''}, {ORIGIN: origin + '/path'}, {ORIGIN: 'https://other.invalid'}]) {
    await reject(change)
  }
  for (const change of [{head: {...event.pull_request.head, repo: {full_name: 'fork/site'}}},
    {base: {repo, ref: 'other'}}, {user: {login: 'dependabot[bot]'}}, {state: 'closed'}]) {
    await reject({}, {...event, pull_request: {...event.pull_request, ...change}})
  }
  await reject({GITHUB_EVENT_NAME: 'push', GITHUB_SHA: 'a'.repeat(40)},
    {repository: repo, ref: 'refs/heads/main', deleted: true, after: 'a'.repeat(40)})
})

// Exercise the locked CLI against loopback. Serve only bytes it sent in its upload.
test('review two revisions, release main, detect failures and withdraw only this PR', async t => {
  const {root, write, commit} = project(t)
  const trial = structuredClone(event)
  const pr = trial.pull_request
  pr.head.sha = commit()
  const history = [], sites = new Map()
  const initial = {id: 'original', versions: [{version_id: randomUUID(), percentage: 100}]}
  let live = initial, main, staged, manifest, version, fault, unexpected
  let preview, afterUpload = () => {}
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    try {
      const url = new URL(req.url, 'http://localhost')
      const prefix = '/accounts/' + account + '/workers/'
      assert(url.pathname.startsWith(prefix))
      const route = req.method + ' ' + url.pathname.slice(prefix.length)
      assert.equal(req.headers.authorization, route === 'POST assets/upload' ? 'Bearer bucket' : 'Bearer local')
      const body = await text(req)
      const done = result => res.end(JSON.stringify({success: true, result}))
      if (route === 'GET services/site') return done({default_environment: {script: {tag: 'site'}}})
      if (route === 'POST scripts/site/assets-upload-session') {
        manifest = JSON.parse(body).manifest
        assert.deepEqual(Object.keys(manifest).sort(), ['/app.js', '/index.html'])
        return done({buckets: [Object.values(manifest).map(f => f.hash)], jwt: 'bucket'})
      }
      if (route === 'POST assets/upload') {
        const parts = await new Response(body, {headers: {'content-type': req.headers['content-type']}}).formData()
        staged = new Map()
        for (const [path, {hash}] of Object.entries(manifest)) {
          const bytes = Buffer.from(await parts.get(hash).text(), 'base64')
          staged.set(path === '/index.html' ? '/' : path, bytes)
        }
        return done({jwt: 'uploaded'})
      }
      if (route === 'GET workers/site/previews/pr-7') {
        if (preview) return done(preview)
        return res.writeHead(404).end(JSON.stringify({success: false, errors: [{code: 10025, message: 'Preview not found'}]}))
      }
      if (route === 'POST workers/site/previews') {
        assert.equal(JSON.parse(body).name, 'pr-7')
        preview = {id: 'p7', name: 'pr-7', slug: 'pr-7', urls: [moving]}
        return done(preview)
      }
      if (route === 'GET workers/site/previews/p7/deployments/latest') return done(history.at(-1))
      if (route === 'POST workers/site/previews/p7/deployments') {
        assert(body.includes('"jwt":"uploaded"'))
        const host = exact(history.length)
        sites.set(host, staged)
        sites.set(moving, staged)
        history.push({id: randomUUID(), urls: [host]})
        afterUpload()
        return done(history.at(-1))
      }
      if (route === 'DELETE workers/site/previews/pr-7') {
        assert.equal(url.search, '')
        sites.delete(moving)
        for (const entry of history) sites.delete(entry.urls[0])
        preview = undefined
        return done(null)
      }
      if (route === 'POST scripts/site/versions') {
        assert(body.includes('"jwt":"uploaded"'))
        version = randomUUID()
        afterUpload()
        return done({id: version, number: 2, metadata: {}, resources: {}})
      }
      assert.fail('Unexpected CLI request ' + route)
    } catch (error) {
      unexpected = error
      res.writeHead(400).end('{}')
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {server.close(); if (unexpected) throw unexpected})
  const cliEndpoint = 'http://127.0.0.1:' + server.address().port
  const pages = []
  function request(url, options) {
    const {origin: host, pathname: path, searchParams} = new URL(url)
    assert.equal(options.redirect, 'error')
    if (host === 'https://api.github.com') {
      assert.equal(options.headers.Authorization, 'Bearer github')
      if (path === '/repos/test/site/pulls/7') return Response.json(pr)
      assert.equal(path, '/repos/test/site/git/ref/heads/main')
      return Response.json({object: {sha: main}})
    }
    if (host === 'https://api.cloudflare.com') {
      assert.equal(options.headers.Authorization, 'Bearer local')
      const base = '/client/v4/accounts/' + account + '/workers/'
      if (path === base + 'workers/site/previews/pr-7') {
        return preview ? Response.json({success: true, result: preview}) :
          Response.json({success: false, errors: [{code: 10025}]}, {status: 404})
      }
      if (path === base + 'workers/site/previews/p7/deployments') {
        const page = Number(searchParams.get('page'))
        pages.push(page)
        return Response.json({success: true, result: history.slice(page-1, page),
          result_info: {page, total_pages: history.length}})
      }
      assert.equal(path, base + 'scripts/site/deployments')
      if (!options.body) return Response.json({success: true, result: {deployments: [live]}})
      const body = JSON.parse(options.body)
      assert.deepEqual(body, {strategy: 'percentage', versions: [{version_id: version, percentage: 100}]})
      live = {id: randomUUID(), versions: body.versions}
      sites.set(origin, staged)
      return Response.json({success: true, result: {id: live.id}})
    }
    assert.equal(options.headers, undefined)
    if (fault && fault.url === url) return new Response('unexpected', {status: fault.status})
    const bytes = sites.get(host)?.get(path)
    if (!bytes) return new Response(null, {status: 404})
    return new Response(bytes, {headers: host === origin ? {} : {'X-Robots-Tag': 'noindex'}})
  }
  const run = (changes, event = trial) =>
    deploy({...env, ...changes}, structuredClone(event), {source: root, request, cliEndpoint, pause: async () => {}})
  const b = await run()
  assert(b.includes(exact(0)) && b.includes(moving) && b.includes(pr.head.sha))
  const old = structuredClone(trial)
  write('public/index.html', 'C')
  pr.head.sha = commit()
  trial.action = 'synchronize'
  pr.draft = false
  await assert.rejects(run({}, old), /Stale or ineligible/)
  const c = await run()
  assert(c.includes(exact(1)) && c.includes(moving) && c.includes(pr.head.sha))
  assert.equal(sites.get(exact(0)).get('/').toString(), 'B')
  assert.equal(sites.get(moving).get('/').toString(), 'C')
  assert.equal(live, initial)
  fault = {url: moving + '/notes.txt', status: 200}
  await assert.rejects(run(), /Verification failed/)
  fault = {url: exact(3) + '/app.js', status: 200}
  await assert.rejects(run(), /Verification failed/)
  fault = undefined
  afterUpload = () => { pr.state = 'closed' }
  await assert.rejects(run(), /Stale or ineligible/)
  const closed = {...trial, action: 'closed', pull_request: structuredClone(pr)}
  pr.state = 'open'
  await assert.rejects(run({GITHUB_EVENT_NAME: 'pull_request_target'}, closed), /Stale or ineligible/)
  pr.state = 'closed'
  const other = 'https://pr-8-site.example.workers.dev'
  sites.set(other, sites.get(moving))
  await run({GITHUB_EVENT_NAME: 'pull_request_target'}, closed)
  assert.match(await run({GITHUB_EVENT_NAME: 'pull_request_target'}, closed), /Alias absent/)
  assert.deepEqual(pages, [1, 2, 3, 4, 5])
  assert.deepEqual([...sites.keys()], [other])
  assert.equal(live, initial)

  const pushed = {repository: repo, after: pr.head.sha, ref: 'refs/heads/main', deleted: false}
  const release = () => run({GITHUB_EVENT_NAME: 'push', GITHUB_SHA: pushed.after}, pushed)
  await assert.rejects(release(), /Stale main/)
  main = pushed.after
  afterUpload = () => { main = old.pull_request.head.sha }
  await assert.rejects(release(), /Stale main/)
  assert.equal(live, initial)
  main = pushed.after
  afterUpload = () => { live = {...initial, id: 'changed'} }
  await assert.rejects(release(), /Production changed/)
  afterUpload = () => {}
  const message = await release()
  assert(message.includes(initial.versions[0].version_id) && message.includes(version))
  assert.equal(sites.get(origin).get('/').toString(), 'C')
  fault = {url: origin + '/app.js', status: 502}
  await assert.rejects(release(), /Verification failed/)
  assert.equal(live.versions[0].version_id, version)
})
