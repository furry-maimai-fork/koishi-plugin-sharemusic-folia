import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { NeteaseAdminAuth, normalizeNeteaseCookie, readStoredNeteaseCookie } from '../../src/music/netease-auth'
import { createMusicClient } from '../../src/music'

const jsonResponse = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })

test('QR login sends the PNG, handles scanned/confirmed states, persists cookie and uses it only on login-status', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-auth-'))
  const file = path.join(dir, 'auth', 'netease.json')
  const cookie = 'MUSIC_U=secret-session-value; __csrf=csrf-value; NMTID=abc'
  let checks = 0
  let scanned = 0
  const requests: Array<{ url: URL; init?: RequestInit }> = []
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    requests.push({ url, init })
    if (url.pathname === '/login/qr/key') return jsonResponse({ data: { code: 200, unikey: 'qr-key-1' }, code: 200 })
    if (url.pathname === '/login/qr/create') return jsonResponse({ data: { qrurl: 'https://music.163.com/login?codekey=qr-key-1', qrimg: 'data:image/png;base64,iVBORw0KGgo=' }, code: 200 })
    if (url.pathname === '/login/qr/check') {
      checks += 1
      return jsonResponse(checks === 1 ? { code: 802, message: '待确认' } : { code: 803, message: '授权登陆成功', cookie })
    }
    if (url.pathname === '/login/status') return jsonResponse({ data: { code: 200, account: { id: 42, anonimousUser: false, vipType: 11 }, profile: { userId: 42, nickname: '管理员' } } })
    if (url.pathname === '/logout') return jsonResponse({ code: 200 })
    throw new Error(`unexpected ${url}`)
  }) as typeof fetch
  let resolveSuccess!: (profile: any) => void
  const success = new Promise<any>(resolve => { resolveSuccess = resolve })
  const auth = new NeteaseAdminAuth({ baseUrl: 'http://localhost:3000/', filePath: file, fetch: fakeFetch, pollIntervalMs: 50 })
  try {
    const ticket = await auth.beginQrLogin({ onScanned: () => { scanned += 1 }, onSuccess: profile => resolveSuccess(profile), onError: error => { throw error } })
    assert.equal(ticket.key, 'qr-key-1')
    assert.match(ticket.qrimg, /^data:image\/png;base64,/)
    assert.equal(ticket.qrurl, 'https://music.163.com/login?codekey=qr-key-1')
    const profile = await Promise.race([success, new Promise((_, reject) => setTimeout(() => reject(new Error('login polling timeout')), 3000))])
    assert.equal(scanned, 1)
    assert.equal(profile.nickname, '管理员')
    assert.equal(auth.getCookie(), cookie)
    assert.deepEqual(auth.status(), { loggedIn: true, savedAt: auth.status().savedAt, profile: { userId: 42, nickname: '管理员', vipType: 11 } })
    assert.equal(readStoredNeteaseCookie(file), cookie)
    const create = requests.find(request => request.url.pathname === '/login/qr/create')!
    assert.equal(create.url.searchParams.get('key'), 'qr-key-1')
    assert.equal(create.url.searchParams.get('qrimg'), 'true')
    for (const request of requests.filter(item => item.url.pathname.startsWith('/login/qr/'))) {
      assert.equal(new Headers(request.init?.headers).has('cookie'), false, 'QR endpoints never receive a cookie')
    }
    const status = requests.find(request => request.url.pathname === '/login/status')!
    assert.equal(new Headers(status.init?.headers).get('cookie'), cookie)
    // Logout removes local secret and notifies the API with the saved cookie.
    assert.equal(await auth.logout(), true)
    assert.equal(auth.getCookie(), undefined)
    assert.equal(fs.existsSync(file), false)
    assert.equal(new Headers(requests.at(-1)?.init?.headers).get('cookie'), cookie)
  } finally {
    auth.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('expired QR reaches onError and never stores a cookie', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-auth-exp-'))
  const file = path.join(dir, 'netease.json')
  let resolveError!: (error: Error) => void
  const failed = new Promise<Error>(resolve => { resolveError = resolve })
  const fakeFetch = (async (input: string | URL | Request) => {
    const pathname = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname
    if (pathname === '/login/qr/key') return jsonResponse({ data: { unikey: 'expired-key' } })
    if (pathname === '/login/qr/create') return jsonResponse({ data: { qrurl: 'https://music.163.com/login?codekey=expired-key', qrimg: 'data:image/png;base64,AAAA' } })
    if (pathname === '/login/qr/check') return jsonResponse({ code: 800, message: '二维码已过期' })
    throw new Error(`unexpected ${pathname}`)
  }) as typeof fetch
  const auth = new NeteaseAdminAuth({ baseUrl: 'http://localhost:3000', filePath: file, fetch: fakeFetch, pollIntervalMs: 50 })
  try {
    await auth.beginQrLogin({ onError: error => resolveError(error) })
    const error = await Promise.race([failed, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('expiry callback timeout')), 3000))])
    assert.match(error.message, /二维码已过期/)
    assert.equal(auth.status().loggedIn, false)
    assert.equal(fs.existsSync(file), false)
  } finally {
    auth.dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('saved API cookie is attached only to the self-hosted origin and never when anonymous', async () => {
  const calls: Array<{ url: URL; init?: any }> = []
  const fake = async (rawUrl: string, init?: any) => {
    const url = new URL(rawUrl)
    calls.push({ url, init })
    return new Response(url.hostname === 'localhost' ? '{"result":{"songs":[]}}' : '[]', { status: 200 })
  }
  const client = createMusicClient({ fetch: fake as any, neteaseBaseUrl: 'http://localhost:3000', getNeteaseCookie: () => 'MUSIC_U=secret-cookie' })
  await client.search('netease', 'test')
  assert.equal(new Headers(calls[0].init?.headers).get('cookie'), 'MUSIC_U=secret-cookie')
  assert.equal(calls[0].url.searchParams.has('cookie'), false, 'cookie stays in header, never in URLs/logs')

  calls.length = 0
  const anonymous = createMusicClient({ fetch: fake as any, neteaseBaseUrl: 'http://localhost:3000' })
  await anonymous.search('netease', 'test')
  assert.equal(calls[0].init?.headers, undefined)
})

test('Set-Cookie attributes and duplicate values are normalized; legacy auth file is migrated on load', () => {
  const raw = 'MUSIC_A_T=aaa; Max-Age=1296000; Expires=Wed, 23 Dec 2026 02:00:00 GMT; Path=/; MUSIC_R_T=rrr; Max-Age=1296000; Path=/; MUSIC_U=vip-session; Max-Age=1296000; Path=/; __csrf=csrf; Path=/; MUSIC_A_T=aaa; Max-Age=1296000; Path=/; NMTID=nm; Path=/'
  const clean = normalizeNeteaseCookie(raw)
  assert.equal(clean, 'MUSIC_A_T=aaa; MUSIC_R_T=rrr; MUSIC_U=vip-session; __csrf=csrf; NMTID=nm')
  assert.ok(!/Max-Age|Expires|Path=/.test(clean!))
  assert.equal(normalizeNeteaseCookie('Max-Age=1; Path=/; HttpOnly'), undefined)
  assert.equal(normalizeNeteaseCookie('MUSIC_U=x\r\nEvil: y'), undefined)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-auth-migrate-'))
  const file = path.join(dir, 'auth.json')
  try {
    fs.writeFileSync(file, JSON.stringify({ version: 1, cookie: raw, savedAt: 123456, profile: { nickname: 'VIP用户' } }))
    const auth = new NeteaseAdminAuth({ baseUrl: 'http://localhost:3000', filePath: file })
    assert.equal(auth.getCookie(), 'MUSIC_A_T=aaa; MUSIC_R_T=rrr; MUSIC_U=vip-session; __csrf=csrf; NMTID=nm')
    assert.equal(auth.status().savedAt, 123456)
    assert.equal(auth.status().profile?.nickname, 'VIP用户')
    const persisted = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(persisted.cookie, auth.getCookie())
    assert.equal(readStoredNeteaseCookie(file), auth.getCookie())
    auth.dispose()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
