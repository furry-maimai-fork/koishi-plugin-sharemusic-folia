/**
 * Embedded NetEase Cloud Music API.
 *
 * The enhanced API package runs in this Node process as the sole music backend; the plugin
 * talks to it over an ephemeral loopback HTTP port. It still reaches NetEase upstream for
 * catalog data/audio, but no separately installed or externally managed local API is required.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const PACKAGE_NAME = '@neteasecloudmusicapienhanced/api'

async function freeLoopbackPort(host: string): Promise<number> {
  const probe = net.createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, host, () => resolve())
  })
  const address = probe.address()
  if (!address || typeof address === 'string') throw new Error('无法为内置网易云服务分配本地端口')
  await new Promise<void>(resolve => probe.close(() => resolve()))
  return address.port
}

export interface EmbeddedNeteaseBackend {
  readonly baseUrl: string
  readonly port: number
  close(): Promise<void>
}

export interface EmbeddedNeteaseOptions {
  /** Loopback port; 0 (default) asks the OS for a free port. */
  port?: number
  host?: string
  timeoutMs?: number
}

/** Start the bundled API. The returned baseUrl is the actual loopback origin (including port 0). */
export async function startEmbeddedNeteaseBackend(options: EmbeddedNeteaseOptions = {}): Promise<EmbeddedNeteaseBackend> {
  const host = options.host || '127.0.0.1'
  const requested = Number(options.port ?? 0)
  const port = Number.isInteger(requested) && requested > 0 ? requested : await freeLoopbackPort(host)
  if (port > 65535) throw new RangeError('内置网易云服务端口必须在 1–65535 之间（0 表示自动）')

  // The upstream package synchronously reads these files when its request module is loaded.
  const tokenPath = path.join(os.tmpdir(), 'anonymous_token')
  if (!fs.existsSync(tokenPath)) fs.writeFileSync(tokenPath, '', 'utf-8')
  try {
    const generate = require(`${PACKAGE_NAME}/generateConfig`)
    await generate()
  } catch {
    // generateConfig already catches upstream registration errors; an existing anonymous token is enough.
  }
  const { serveNcmApi } = require(`${PACKAGE_NAME}/server`) as {
    serveNcmApi(options: { port: number; host: string; checkVersion?: boolean }): Promise<{ server: import('node:http').Server }>
  }
  const app = await serveNcmApi({ port, host, checkVersion: false })
  const server = app.server
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`内置网易云服务在 ${options.timeoutMs ?? 15_000}ms 内未开始监听`)), options.timeoutMs ?? 15_000)
    const ok = () => { clearTimeout(timer); resolve() }
    const fail = (error: Error) => { clearTimeout(timer); reject(error) }
    if (server.listening) ok()
    else {
      server.once('listening', ok)
      server.once('error', fail)
    }
  }).catch(error => {
    try { server.close() } catch { /* already closed */ }
    throw error
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('内置网易云服务未暴露监听端口')
  let closed = false
  return {
    port: address.port,
    baseUrl: `http://${host}:${address.port}`,
    async close() {
      if (closed) return
      closed = true
      server.closeAllConnections?.()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}
