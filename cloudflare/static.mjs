import assert from 'node:assert/strict'
import {cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {target} from './workers.mjs'

// Use Cloudflare Build Output v1 so cf consumes files without executing a project's configuration.
export function stage({cwd, directory, site, preview, compatibilityDate, gate, script}) {
  const {worker, host} = target(site, preview)
  const root = join(cwd, '.cloudflare/output/v1')
  const output = join(root, 'workers/default')
  const assets = join(output, 'assets')
  const config = {name: worker, compatibilityDate}
  assert.match(compatibilityDate, /^\d{4}-\d\d-\d\d$/)
  assert(lstatSync(directory).isDirectory(), 'Expected an asset directory')
  for (const name of readdirSync(directory, {recursive: true})) {
    const file = lstatSync(join(directory, name))
    assert(file.isDirectory() || file.isFile(), 'No symlinks or special files in the upload')
    assert(!/(^|\/)(\.git|\.env(?:\..*)?|\.dev\.vars.*|\.npmrc|\.cloudflare|node_modules)(\/|$)/.test(name),
      'Remove development files from the upload')
  }
  mkdirSync(output, {recursive: true})
  cpSync(directory, assets, {recursive: true, force: false, errorOnExist: true})
  if (script || gate) {
    const {revision, bundle, assets: rules, env} = script || gate
    assert(revision, 'A Worker needs a revision')
    if (script) assert(bundle?.length, 'Empty Worker')
    const text = value => ({type: 'text', value})
    if (gate) config.observability = {enabled: false}
    config.assets = {runWorkerFirst: true, ...rules}
    assert.equal(config.assets.runWorkerFirst, true)
    config.env = {ASSETS: {type: 'assets'}, SITE_HOST: text(host), REVISION: text(revision), ...env}
    config.manifest = {type: 'complete', mainModule: 'index.mjs', modules: {'index.mjs': {type: 'esm'}}}
    mkdirSync(join(output, 'bundle'))
    writeFileSync(join(output, 'bundle/index.mjs'), bundle ?? readFileSync(new URL('password.mjs', import.meta.url)))
  }
  writeFileSync(join(root, 'config.json'), JSON.stringify({buildContext: {isPreview: Boolean(preview)}}))
  writeFileSync(join(output, 'worker.config.json'), JSON.stringify(config))
  return assets
}
