/** Last-resort QQ-hard-limit transcode fallback; normal renders already cap maxrate from the same budget. */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { TranscodedArtifact, TranscodeRequest } from '../delivery/koishi'
import { buildFfmpegTranscodeArgs, resolveBitrateBudget } from '../delivery/bitrate'
import { QQ_FILE_HARD_LIMIT_BYTES } from '../delivery/plan'
import { probeBinaryPath, probeDurationSeconds } from './media'

function runFfmpeg(ffmpegPath: string, args: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-8000) })
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`TRANSCODE_FAILED: ${stderr.trim() || `exit ${code}`}`)))
  })
}

export async function transcodeForQq(request: TranscodeRequest, ffmpegPath: string): Promise<TranscodedArtifact> {
  const durationSeconds = await probeDurationSeconds(request.src, probeBinaryPath(ffmpegPath))
  const videoQuotaRecovery = request.reason === 'qq-group-file-limit'
  const resolved = resolveBitrateBudget({
    durationSeconds,
    maxBytes: request.maxBytes ?? QQ_FILE_HARD_LIMIT_BYTES,
    // Leave extra GOP/VBV/container slack for the group-quota recovery target (must land below 30MB).
    sizeHeadroomRatio: Math.min(0.24, (videoQuotaRecovery ? 0.12 : 0.05) + request.attempt * 0.04),
  })
  if (!resolved.ok) throw new Error('TRANSCODE_NO_FEASIBLE_PROFILE')
  const output = `${request.src}.qq${request.attempt}.mp4`
  await runFfmpeg(ffmpegPath, buildFfmpegTranscodeArgs({
    input: request.src,
    output,
    budget: resolved.budget,
    profile: resolved.profile,
    preset: 'veryfast',
  }))
  const stat = fs.statSync(output)
  if (!stat.isFile() || stat.size < 1024) throw new Error('TRANSCODE_OUTPUT_EMPTY')
  if (/\.qq\d+\.mp4$/i.test(request.src) && request.src !== output) {
    try { fs.rmSync(request.src, { force: true }) } catch { /* previous intermediate cleanup is best effort */ }
  }
  return { src: output, bytes: stat.size, filename: path.basename(request.filename || output) }
}
