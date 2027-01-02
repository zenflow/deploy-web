import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {text} from 'node:stream/consumers'
import test from 'node:test'
import {stage} from '../cloudflare/static.mjs'
import {workers, target} from '../cloudflare/workers.mjs'

const site = 'demo.unit.workers.dev', preview = 'pr-5', sha = 'a'.repeat(40)
const moving = 'https://pr-5-' + site, exact = 'https://deadbeef-' + site
const older = 'https://abcdef12-' + site
const first = '11111111-1111-1111-1111-111111111111', next = '22222222-2222-2222-2222-222222222222'
const env = {CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32), CLOUDFLARE_API_TOKEN: 'fixture'}

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'deploy-'))
  t.after(() => rmSync(cwd, {force: true, recursive: true}))
  const directory = join(cwd, 'generated')
  mkdirSync(directory)
  writeFileSync(join(cwd, 'private.txt'), 'draft')
  writeFileSync(join(directory, 'index.html'), 'approved')
  return {cwd, directory, site, compatibilityDate: '2026-06-01'}
}

test('refuse unsafe hosts, preview names and symlinks', t => {
  assert.throws(() => target('demo.example.com'))
  assert.throws(() => target(site, '../other'))
  const input = fixture(t)
  symlinkSync('../private.txt', join(input.directory, 'hidden'))
  assert.throws(() => stage(input), /symlink/)
})

test('the pinned CLI uploads only the selected files and keeps secrets behind the gate', async t => {
  let live = {id: 'a', versions: [{version_id: first, percentage: 100}]}
  let manifest, metadata, created
  const pr = {id: 'p5', name: preview, slug: preview, urls: [moving + '/']}
  const server = createServer(async (req, res) => {
    const path = req.method + ' ' + req.url.split('/workers/').at(-1)
    const body = await text(req)
    res.setHeader('Content-Type', 'application/json')
    let result
    if (['GET workers/demo/previews/pr-5', 'PATCH workers/demo/previews/pr-5'].includes(path)) {
      if (!created) return res.writeHead(404).end(JSON.stringify({success: false, errors: [{code: 10025, message: 'Preview not found'}]}))
      result = pr
    } else if (path.startsWith('POST workers/demo/previews/p5/deployments')) {
      metadata = body
      result = {id: 'd1', urls: [exact + '/']}
    } else if (path.startsWith('POST workers/demo/previews')) {
      created = JSON.parse(body).name
      result = pr
    } else if (path === 'GET workers/demo/previews/p5/deployments/latest') result = {id: 'prior'}
    else if (path === 'GET services/demo') result = {default_environment: {script: {tag: 'test'}}}
    else if (path === 'GET scripts/demo/secrets') result = []
    else if (path === 'GET scripts/demo/settings') result = {bindings: []}
    else if (path === 'POST scripts/demo/assets-upload-session') {
      manifest = JSON.parse(body).manifest
      result = {buckets: [], jwt: 'test'}
    } else if (path.startsWith('POST scripts/demo/versions')) {
      metadata = body
      result = {id: next, number: 2, metadata: {}, resources: {}}
    } else {
      res.writeHead(400).end('Unexpected ' + path)
      return
    }
    res.end(JSON.stringify({success: true, result}))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const api = workers(site, {...env, CLOUDFLARE_API_BASE_URL: 'http://127.0.0.1:' + server.address().port},
    async (url, {method, body}) => {
      assert(url.endsWith('/workers/scripts/demo/deployments'))
      if (method === 'POST') live = {id: 'b', versions: JSON.parse(body).versions}
      return Response.json({success: true, result: method === 'POST' ? live : {deployments: [live]}})
    })
  const build = fixture(t)
  writeFileSync(join(build.directory, 'preview.html'), 'sample')
  const headers = '/*\n  X-Robots-Tag: noindex\n'
  writeFileSync(join(build.directory, '_headers'), headers)
  stage({...build, preview, gate: {revision: sha}})
  const review = {preview, sha, cwd: build.cwd, secrets: {SITE_PASSWORD: 'demo-only'}, current() {},
    verify(links) { assert.deepEqual(links, {moving, exact}) }}
  await api.deploy(review)
  assert.equal(created, preview)
  assert.deepEqual(Object.keys(manifest).sort(), ['/index.html', '/preview.html'])
  assert(metadata.includes(headers), 'Missing Preview header rules')
  assert.match(metadata, /"run_worker_first":true/)
  assert.match(metadata, /"type":"secret_text","text":"demo-only"/)
  assert.match(metadata, /pr-5-demo\.unit\.workers\.dev/)
  assert.equal(live.id, 'a')
  await api.deploy(review)
  const script = {revision: sha, bundle: 'export default {fetch() { return new Response("custom") }}'}
  for (const protectedSite of [false, true]) {
    const app = fixture(t)
    stage({...app, preview, script, gate: protectedSite && {revision: sha}})
    await api.deploy({...review, cwd: app.cwd, secrets: protectedSite && review.secrets})
    assert(metadata.includes(script.bundle))
    assert.match(metadata, /"run_worker_first":true/)
    assert.equal(metadata.includes('secret_text'), protectedSite)
  }
  const locked = fixture(t)
  stage({...locked, gate: {revision: sha}})
  await api.deploy({sha, cwd: locked.cwd, current() {}, secrets: review.secrets,
    verify({moving, version}) { assert.equal(moving, 'https://' + site); assert.equal(version, next) }})
  assert.match(metadata, /"run_worker_first":true/)
  assert.match(metadata, /"type":"secret_text","text":"demo-only"/)
  live = {id: 'a', versions: [{version_id: first, percentage: 100}]}
  const release = fixture(t)
  const cache = '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n'
  writeFileSync(join(release.directory, '_headers'), cache)
  stage(release)
  let reads = 0
  const publish = {sha, cwd: release.cwd, current() {}, verify({version}) { assert.equal(version, next) }}
  await assert.rejects(api.deploy({...publish, current() { if (++reads > 1) throw Error('Stale main') }}), /Stale/)
  assert.equal(live.id, 'a')
  await assert.rejects(api.deploy({...publish, verify() { throw Error('Live check failed') }}), /Live check failed/)
  assert.equal(live.versions[0].version_id, next)
  await assert.rejects(api.deploy({...publish, before: {id: 'a', version: first}}), /Production changed/)
  await api.deploy(publish)
  assert.deepEqual(Object.keys(manifest), ['/index.html'])
  assert(metadata.includes(JSON.stringify(cache)), 'Missing version header rules')
  assert.doesNotMatch(metadata, /secret_text/)
  assert.equal(live.versions[0].version_id, next)
})

const missing = () => Response.json({success: false, errors: [{code: 10025}]}, {status: 404})
const found = (id = 'p5') => Response.json({success: true, result: {id, name: preview, urls: [moving]}})

function previewService(probe, pages = [{result: [{urls: [exact]}], result_info: {total_pages: 1}}]) {
  let gone = false
  const request = async (url, {method}) => {
    if (!url.startsWith('https://api.')) return probe(url)
    if (url.endsWith('previews/pr-5')) return gone ? missing() : found()
    if (url.includes('p5/deployments?')) {
      const page = new URL(url).searchParams.get('page')
      assert(pages[page - 1], 'Unexpected deployment page ' + page)
      return Response.json({success: true, ...pages[page - 1]})
    }
    assert(!gone && url.endsWith('workers/workers/demo/previews/p5') && method === 'DELETE')
    gone = true
    return Response.json({success: true})
  }
  return () => workers(site, env, request, async () => {})
}

test('public close and retry need no deployment list or URL probes, even on a fresh runner', async () => {
  const connect = previewService(assert.fail, [])
  const reopened = () => { throw Error('Reopened') }
  await assert.rejects(connect().retirePublic(preview, reopened), /Reopened/)
  await connect().retirePublic(preview, () => {})
  assert.equal(await connect().latest(preview), null)
  await assert.rejects(connect().retirePublic(preview, reopened), /Reopened/)
  await connect().retirePublic(preview, () => {})
})

test('public cleanup rejects changed targets, failed lookups and unconfirmed deletion', async () => {
  const close = (...responses) => workers(site, env, (url, {method}) => {
    if (method === 'DELETE') {
      assert(url.endsWith('/workers/workers/demo/previews/p5') && responses.length === 1)
      return Response.json({success: true})
    }
    assert.equal(method, 'GET')
    return responses.shift()
  }).retirePublic(preview, () => {})
  const failed = (status, ...codes) => Response.json({success: false, errors: codes.map(code => ({code}))}, {status})
  await assert.rejects(close(found(), found('replacement')), /changed/)
  await assert.rejects(close(missing(), found()), /still exists/)
  await assert.rejects(close(found('..')), /identity/)
  await assert.rejects(close(failed(403, 10000)), /Cloudflare GET/)
  await assert.rejects(close(failed(404, 10025, 7003)), /Cloudflare GET/)
  await assert.rejects(close(found(), failed(404, 7003)), /Cloudflare GET/)
  await assert.rejects(close(found(), found(), failed(500, 10025)), /Cloudflare GET/)
  await assert.rejects(close(found(), found(), found()), /still exists/)
})

test('protected cleanup rejects live content, redirects and errors on old deployment URLs', async () => {
  for (const status of [200, 302, 500]) {
    const connect = previewService(url => new Response(null, {status: url === moving ? 404 : status}))
    await assert.rejects(connect().retire(preview, () => {}), /Preview still responds.*deadbeef/)
  }
})

test('retirement rechecks ownership, deletes just one Preview and always checks the moving URL', async () => {
  const calls = []
  const api = previewService(url => {
    calls.push(url)
    return new Response(null, {status: 404})
  })()
  await assert.rejects(api.retire(preview, () => { throw Error('Reopened') }), /Reopened/)
  await assert.rejects(api.retire(preview, assert.fail, {path: 'old', urls: [moving]}), /changed/)
  await api.retire(preview, () => {})
  await api.retire(preview, () => {})
  assert.deepEqual(calls, [moving, exact, moving])
})

test('inventory follows full pages even when Cloudflare omits result_info', async () => {
  const urls = Array.from({length: 100}, (_, i) => 'https://' + i + '-' + site)
  const full = {result: urls.map(url => ({urls: [url]}))}
  for (const tail of [[], [older]]) {
    const api = previewService(assert.fail, [full, {result: tail.map(url => ({urls: [url]}))}])()
    assert.deepEqual((await api.inventory(preview)).urls, [moving, ...urls, ...tail])
  }
})

test('inventory honors a smaller page size or a declared total', async () => {
  const oldest = 'https://12345678-' + site
  const result = [{urls: [exact]}, {urls: [older]}]
  for (const result_info of [{per_page: 2}, {total_count: 3}, {total_pages: 2}]) {
    const api = previewService(assert.fail, [{result, result_info}, {result: [{urls: [oldest]}]}])()
    assert.deepEqual((await api.inventory(preview)).urls, [moving, exact, older, oldest])
  }
})

test('retirement stops before deletion on a repeated or incomplete page', async () => {
  const start = {result: [{urls: [exact]}], result_info: {total_pages: 2}}
  const retire = pages => previewService(assert.fail, pages)().retire(preview, assert.fail)
  await assert.rejects(retire([start, start]), /Repeated Preview/)
  await assert.rejects(retire([start, {result: []}]), /Incomplete Preview/)
  await assert.rejects(retire([{...start, result_info: {total_pages: 1, total_count: 2}}]), /Incomplete Preview/)
})

test('a fresh runner retries saved deployment URLs even if deletion already succeeded', async () => {
  const calls = []
  let offline = true
  const connect = previewService(url => {
    calls.push(url)
    if (url === exact && offline) throw Error('Interrupted')
    return new Response(null, {status: 404})
  }, [{result: [{urls: [exact]}, {urls: [older]}]}])
  const saved = JSON.stringify(await connect().inventory(preview))
  const attempt = () => connect().retire(preview, () => {}, JSON.parse(saved))
  await assert.rejects(attempt(), /Interrupted/)
  await assert.rejects(attempt(), /Interrupted/)
  offline = false
  await attempt()
  assert.deepEqual(calls, [moving, exact, moving, exact, moving, exact, older])
})
