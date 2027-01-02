import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {Miniflare, convertV4MiniflareOptions} from 'miniflare'
import {check, operation, protectedWorker, Exposure} from '../cloudflare/run.mjs'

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
  await assert.rejects(check(origin, directory, {password, sha}, (url, init) =>
    url.endsWith('/file.pdf') && init.headers?.Cookie ? new Response('stale') : request(url, init),
  async () => {}), /file\.pdf/)
  await check('https://old-site.demo.workers.dev', directory, {password, sha, exact: true}, request)
  await assert.rejects(check(origin, directory, {password, sha, exact: true}, request), /Alternate/)
  await assert.rejects(check(origin, directory, {password, sha}, (url, init) =>
    init.method === 'HEAD' ? new Response(null) : request(url, init)), /anonymous access/)
})

test('custom Workers check the gate on routes and assets, leaving signed-in files to the app', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'private-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const assets = join(dir, 'assets')
  mkdirSync(assets)
  writeFileSync(join(assets, 'internal.bin'), 'part')
  writeFileSync(join(dir, 'worker.mjs'), 'throw Error("do not execute")')
  const load = extra => {
    writeFileSync(join(dir, 'routes.json'), JSON.stringify({'/index.html': {}, ...extra}))
    return protectedWorker(dir)
  }
  for (const path of ['/..', '//other', 'other']) assert.throws(() => load({[path]: {}}))
  const {paths} = load({'/docs/index.html': {}, '/book.pdf': {}})
  assert(paths.includes('/docs/'))
  const origin = 'https://pr-1-demo.team.workers.dev'
  const options = {password: 'sample', sha: 'a'.repeat(40), preview: 'pr-1', paths}
  const headers = {'X-Site-Revision': options.sha, 'X-Robots-Tag': 'noindex', 'Cache-Control': 'no-store'}
  const worker = (url, init) => {
    if (init.body?.get('password') === options.password) return new Response(null, {status: 303, headers: {'Set-Cookie': 'session=ok'}})
    if (!init.headers?.Cookie) return new Response(null, {status: 401, headers})
    assert.equal(init.method, 'HEAD', 'do not download the app files a second time')
    assert.equal(url, origin + '/?review=' + options.sha)
    return new Response(null, {headers})
  }
  const verify = request => check(origin, assets, options, request, async () => {})
  await verify(worker)
  await assert.rejects(check(origin, assets, {...options, password: ''}, worker), /protected/)
  await assert.rejects(verify((url, init) => init.method === 'HEAD' ? new Response(null, {status: 404}) : worker(url, init)), /stale gate/)
  for (const leak of [
    (url, init) => url.endsWith('/book.pdf') && init.method === 'HEAD',
    (url, init) => url.endsWith('/internal.bin') && !init.headers?.Cookie,
    (url, init) => url.endsWith('/docs/') && init.headers?.Range,
    (url, init) => init.body && init.body.get('password') !== options.password
  ]) await assert.rejects(verify((url, init) => leak(url, init) ? new Response(null, {status: 304}) : worker(url, init)), Exposure)
  headers['X-Site-Revision'] = 'stale'
  await assert.rejects(verify(worker), /stale gate/)
})
