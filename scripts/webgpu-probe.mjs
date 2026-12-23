/** Diagnostic: check real browser WebGPU/WebGL adapter availability under different Chromium flags. */
import { chromium } from 'playwright-core'
import http from 'node:http'

const executablePath = process.env.FOLIA_BROWSER_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const common = ['--no-first-run', '--disable-extensions', '--mute-audio', '--hide-scrollbars']
const variants = [
  { name: 'current-cpu', headless: true, args: ['--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  { name: 'default-headless', headless: true, args: [] },
  { name: 'webgpu-headless', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU', '--ignore-gpu-blocklist'] },
  { name: 'webgpu-swiftshader', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  { name: 'd3d11-webgpu-headless', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization'] },
]
const server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>webgpu probe</title><body>probe</body>') })
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}/`

for (const variant of variants) {
  const started = Date.now()
  let browser
  try {
    browser = await chromium.launch({ executablePath, headless: variant.headless, args: [...common, ...variant.args], timeout: 30000 })
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } })
    await page.goto(origin)
    const result = await page.evaluate(async () => {
      const out = { hasNavigatorGpu: Boolean(navigator.gpu), webgpu: null, webgl: null, webgl2: null }
      const info = (gl) => {
        if (!gl) return null
        const ext = gl.getExtension('WEBGL_debug_renderer_info')
        return ext ? { vendor: gl.getParameter(ext.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) } : { vendor: gl.getParameter(gl.VENDOR), renderer: gl.getParameter(gl.RENDERER) }
      }
      try { out.webgl = info(document.createElement('canvas').getContext('webgl')) } catch (e) { out.webgl = { error: String(e) } }
      try { out.webgl2 = info(document.createElement('canvas').getContext('webgl2')) } catch (e) { out.webgl2 = { error: String(e) } }
      try {
        if (navigator.gpu) {
          let adapter = await navigator.gpu.requestAdapter()
          if (!adapter) adapter = await navigator.gpu.requestAdapter({ forceFallbackAdapter: true })
          if (!adapter) out.webgpu = { adapter: null }
          else {
            const ai = adapter.info || {}
            let deviceOk = false
            let error = null
            try { const device = await adapter.requestDevice(); deviceOk = Boolean(device); device?.destroy?.() } catch (e) { error = String(e) }
            out.webgpu = { adapter: { vendor: ai.vendor, architecture: ai.architecture, device: ai.device, description: ai.description, fallbackAdapter: Boolean(adapter.info?.isFallbackAdapter), features: [...adapter.features].slice(0, 12) }, deviceOk, error }
          }
        }
      } catch (e) { out.webgpu = { error: String(e) } }
      return out
    })
    console.log(JSON.stringify({ variant: variant.name, ms: Date.now() - started, ...result }))
  } catch (e) {
    console.log(JSON.stringify({ variant: variant.name, ms: Date.now() - started, error: String(e).slice(0, 400) }))
  } finally {
    await browser?.close().catch(() => {})
  }
}
server.close()
