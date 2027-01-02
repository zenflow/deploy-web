import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {Miniflare, convertV4MiniflareOptions} from 'miniflare'
import {check, operation} from '../cloudflare/run.mjs'

test('only main publishes, untrusted or unrelated events stop, and PRs use the head', () => {
  const repo = 'team/site', repository = {full_name: repo}
  const pr = {head: {repo: repository, ref: 'change', sha: 'head'}, base: {repo: repository, ref: 'main'}, user: {login: 'author'}}
  const event = {number: 2, action: 'opened', pull_request: pr, repository}
  const plan = patch => operation('pull_request', {...event, pull_request: {...pr, ...patch}}, repo)
  assert.deepEqual(plan(), {preview: 'pr-2', sha: 'head', closed: false})
  assert(operation('pull_request', {...event, action: 'closed'}, repo).closed)
  for (const patch of [{head: {...pr.head, repo: {full_name: 'fork/site'}}}, {base: {...pr.base, ref: 'next'}},
    {user: {login: 'dependabot[bot]'}}]) assert.throws(() => plan(patch))
  assert.throws(() => operation('push', {repository, ref: 'refs/heads/dev'}, repo))
  assert.throws(() => operation('pull_request_target', event, repo))
  assert.deepEqual(operation('push', {repository, ref: 'refs/heads/main', after: 'merged'}, repo), {sha: 'merged'})
})

test('an unchanged homepage cannot hide stale assets on either preview URL or production', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'public-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  mkdirSync(join(dir, 'about'))
  const files = {'index.html': 'same', 'app.js': 'new', 'about/index.html': 'inner', 'terms.html': 'terms',
    'a #1.css': 'styles', '_headers': 'rules', '_redirects': 'redirects'}
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  const served = {'/': 'same', '/app.js': 'old', '/about/': 'inner', '/terms': 'terms', '/a%20%231.css': 'styles'}
  const paths = new Set()
  const request = async url => {
    const {pathname} = new URL(url)
    paths.add(pathname)
    return new Response(served[pathname], {headers: {'X-Robots-Tag': 'noindex'}})
  }
  const verify = options => check('https://demo.test', dir, options, request, async () => {})
  for (const options of [{preview: 'pr-1', exact: true}, {preview: 'pr-1'}, {}])
    await assert.rejects(verify(options), /app\.js/)
  served['/app.js'] = 'new'
  paths.clear()
  await verify({preview: 'pr-1'})
  assert.deepEqual(paths, new Set(Object.keys(served)))
})

test('preview assets need noindex even when the homepage has it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'public-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  for (const file of ['index.html', 'feed.xml']) writeFileSync(join(dir, file), 'current')
  const request = async url => new Response('current', {
    headers: url.endsWith('/') ? {'X-Robots-Tag': 'noindex, nofollow'} : {}
  })
  const verify = options => check('https://demo.test', dir, options, request)
  await assert.rejects(verify({preview: 'pr-1'}), /noindex.*feed\.xml/)
  await verify({})
})

test('a public Worker can serve its own URLs on both preview hosts and production', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'site-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  writeFileSync(join(directory, 'data.bin'), 'internal')
  const origin = 'https://demo.test', sha = 'a'.repeat(40)
  const verify = (options, revision = sha, robots = 'noindex') =>
    check(origin, directory, {customWorker: true, sha, ...options}, (url, init) => {
      assert.equal(url, origin + '/')
      assert.equal(init.method, 'HEAD')
      assert(!init.headers.Cookie)
      return new Response(null, {headers: {'X-Site-Revision': revision, 'X-Robots-Tag': robots}})
    }, async () => {})
  for (const options of [{preview: 'pr-1', exact: true}, {preview: 'pr-1'}, {}]) {
    await verify(options)
    await assert.rejects(verify(options, 'old'), /stale/)
  }
  await assert.rejects(verify({preview: 'pr-1'}, sha, ''), /noindex/)
})

test('the protected Worker gates pages and direct files before assets, binds sessions and rejects old links', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'site-'))
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  writeFileSync(join(directory, 'index.html'), 'checked')
  writeFileSync(join(directory, 'file.pdf'), 'private')
  const host = 'pr-2-site.demo.workers.dev', origin = 'https://' + host
  const sha = 'f'.repeat(40), password = 'sample only'
  const options = {
    cf: false, modules: true, scriptPath: 'cloudflare/password.mjs', compatibilityDate: '2026-06-01',
    bindings: {SITE_HOST: host, REVISION: sha}, assets: {directory, binding: 'ASSETS', run_worker_first: true, routerConfig: {has_user_worker: true}}
  }
  const worker = new Miniflare(convertV4MiniflareOptions(options))
  t.after(() => worker.dispose())
  const request = (url, init) => worker.dispatchFetch(url, init)
  const status = async (path, init) => (await request(origin + path, init)).status
  assert.equal(await status('/file.pdf'), 503)
  options.bindings.SITE_PASSWORD = password
  await worker.setOptions(convertV4MiniflareOptions(options))
  for (const init of [{}, {method: 'HEAD'}, {headers: {Range: 'bytes=0-1'}}])
    assert.equal(await status('/file.pdf', init), 401)
  const login = value => request(origin + '/', {method: 'POST', headers: {Origin: origin},
    redirect: 'manual', body: new URLSearchParams({password: value})})
  assert.equal((await login('wrong')).status, 401)
  const cookie = (await login(password)).headers.get('set-cookie').split(';')[0]
  assert.equal(await status('/?review=stale', {headers: {cookie}}), 409)
  assert.equal(await status('/file.pdf', {headers: {cookie}}), 200)
  await check(origin, directory, {password, sha, preview: 'pr-2'}, request)

  await check(origin, directory, {password, sha, customWorker: true}, async (url, init) => {
    const response = await request(url, init)
    if (!init.headers?.Cookie) return response
    assert.equal(url, origin + '/?review=' + sha)
    assert.equal(init.method, 'HEAD')
    assert.equal(response.status, 200)
    return new Response(null, {headers: {'X-Site-Revision': sha}})
  })
  for (const customWorker of [false, true]) {
    const options = {password, sha, customWorker}
    await assert.rejects(check(origin, directory, {...options, sha: 'old'}, request,
      async ms => assert.equal(ms, 5000)), /stale gate/)
    await assert.rejects(check(origin, directory, options, (url, init) =>
      init.method === 'POST' && init.body.get('password') !== password
        ? new Response(null, {status: 303, headers: {'Set-Cookie': 'access=granted'}}) : request(url, init)), /anonymous access/)
    await assert.rejects(check(origin, directory, {...options, exact: true}, () => new Response(null)), /anonymous access/)
  }

  await assert.rejects(check(origin, directory, {password, sha}, (url, init) =>
    url.endsWith('/file.pdf') && init.headers?.Cookie ? new Response('stale') : request(url, init),
  async () => {}), /file\.pdf/)
  await check('https://old-site.demo.workers.dev', directory, {password, sha, exact: true}, request)
  await assert.rejects(check(origin, directory, {password, sha, exact: true}, request), /Alternate/)
  await assert.rejects(check(origin, directory, {password, sha}, (url, init) =>
    init.method === 'HEAD' ? new Response(null) : request(url, init)), /anonymous access/)
})
