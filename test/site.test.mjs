import assert from 'node:assert/strict'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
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
  await check('https://old-site.demo.workers.dev', directory, {password, sha, exact: true}, request)
  await assert.rejects(check(origin, directory, {password, sha, exact: true}, request), /Alternate/)
  await assert.rejects(check(origin, directory, {password, sha}, (url, init) =>
    init.method === 'HEAD' ? new Response(null) : request(url, init)), /anonymous access/)
})
