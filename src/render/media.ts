/** FFprobe/FFmpeg process helpers used by the CPU render pipeline. */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export function probeBinaryPath(ffmpegPath: string): string {
  const base = path.basename(ffmpegPath)
  const dir = path.dirname(ffmpegPath)
  const candidate = path.join(dir, base.toLowerCase().startsWith('ffmpeg') ? base.replace(/ffmpeg/i, 'ffprobe') : 'ffprobe')
  return fs.existsSync(candidate) ? candidate : 'ffprobe'
}

export async function probeDurationSeconds(filePath: string, ffprobePath = 'ffprobe', signal?: AbortSignal): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(ffprobePath, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath], {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    const abort = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000) })
    child.once('error', (error) => {
      signal?.removeEventListener('abort', abort)
      reject(error)
    })
    child.once('exit', (code) => {
      signal?.removeEventListener('abort', abort)
      if (code !== 0) return reject(new Error(`FFPROBE_FAILED: ${stderr.trim() || `exit ${code}`}`))
      const value = Number.parseFloat(stdout.trim())
      if (!Number.isFinite(value) || value <= 0) return reject(new Error('FFPROBE_INVALID_DURATION'))
      resolve(value)
    })
  })
}

