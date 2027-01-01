// A session belongs to one hostname, including when two previews use the same password.
const utf8 = new TextEncoder()
const lifetime = 7 * 86400
const policy = {'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}

function login(failed) {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in</title><main><h1>Private site</h1>${failed ? '<p role="alert">Incorrect password.</p>' : ''}
<form method="post"><label>Password <input type="password" name="password" autocomplete="current-password" required></label>
<button>Sign in</button></form></main>`
}

export async function protect(request, {host, password, revision, serve, form = login, headers = policy, cookie = '__Host-site'}) {
  const url = new URL(request.url)
  const reply = (status, body, extra) => new Response(body, {status, headers: {...headers, ...extra}})
  if (!host || !password?.trim() || !revision || !serve) return reply(503)
  if (url.protocol !== 'https:' || url.host !== host) return reply(404)
  const denied = failed => reply(401, request.method === 'HEAD' ? null : form(failed),
    {'Content-Type': 'text/html; charset=utf-8'})
  const key = await crypto.subtle.importKey('raw', utf8.encode(password),
    {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify'])
  const sign = async text => new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8.encode(text)))
  const verify = (text, signature) => crypto.subtle.verify('HMAC', key, signature, utf8.encode(text))
  const session = (value, seconds) => `${cookie}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`

  if (request.method === 'POST') {
    if (request.headers.get('Origin') !== url.origin) return reply(403)
    if (url.pathname === '/logout') return reply(303, null, {Location: '/', 'Set-Cookie': session('', 0), 'Clear-Site-Data': '"cache"'})
    const length = Number(request.headers.get('Content-Length'))
    if (!(length > 0 && length <= 4096) ||
        request.headers.get('Content-Type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return reply(400)
    const guess = new URLSearchParams(await request.text()).get('password')
    if (!guess || !await verify(password, await sign(guess))) return denied(true)
    const expires = Math.floor(Date.now() / 1000) + lifetime
    const mac = await sign(host + '/' + expires)
    const hex = Array.from(mac, b => b.toString(16).padStart(2, '0')).join('')
    return reply(303, null, {Location: url.href, 'Set-Cookie': session(expires + '.' + hex, lifetime)})
  }
  if (!['GET', 'HEAD'].includes(request.method)) return reply(405)
  const value = request.headers.get('Cookie')?.split(';').map(v => v.trim()).find(v => v.startsWith(cookie + '='))
  const parts = value?.slice(cookie.length + 1).match(/^(\d{10})\.([a-f0-9]{64})$/)
  if (!parts || Number(parts[1]) <= Date.now() / 1000 ||
      !await verify(host + '/' + parts[1], Uint8Array.from(parts[2].match(/../g), s => parseInt(s, 16)))) return denied(false)
  if (url.searchParams.has('review') && url.searchParams.get('review') !== revision)
    return reply(409, 'This preview has changed. Ask for the latest review link.')
  return serve()
}

export default {
  fetch(request, env) {
    return protect(request, {host: env.SITE_HOST, password: env.SITE_PASSWORD, revision: env.REVISION,
      headers: {...policy, 'X-Site-Revision': env.REVISION ?? ''},
      serve: env.ASSETS && (async () => {
        const asset = new Request(request)
        asset.headers.delete('Cookie')
        const result = await env.ASSETS.fetch(asset)
        const response = new Response(result.body, result)
        response.headers.set('Cache-Control', 'private, no-store')
        response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive')
        return response
      })})
  }
}
