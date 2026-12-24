/** Split a long audio file into QQ voice-message-sized MP3 parts using FFmpeg. */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export interface SplitAudioForVoiceInput {
  input: Buffer
  /** Source container extension, used only to choose stream-copy for MP3 inputs. */
  inputFormat?: string
  ffmpegPath?: string
  tempDir: string
  /** Each part stays below QQ's 300-second voice limit. */
  segmentSeconds?: number
}

function runFfmpeg(ffmpegPath: string, args: string[]): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000) })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`FFMPEG_AUDIO_SPLIT_FAILED: ${stderr.trim() || `exit ${code}`}`))
    })
  })
}

export async function splitAudioForVoice(input: SplitAudioForVoiceInput): Promise<Buffer[]> {
  if (!input.input.length) throw new Error('AUDIO_SPLIT_EMPTY_INPUT')
  fs.mkdirSync(input.tempDir, { recursive: true })
  const workDir = fs.mkdtempSync(path.join(input.tempDir, 'voice-split-'))
  const partsDir = path.join(workDir, 'parts')
  fs.mkdirSync(partsDir, { recursive: true })
  try {
    const declared = String(input.inputFormat ?? '').trim().toLowerCase().replace(/^\./, '')
    const extension = /^[a-z0-9]{1,5}$/.test(declared) ? declared : 'mp3'
    const inputPath = path.join(workDir, `source.${extension}`)
    fs.writeFileSync(inputPath, input.input)
    const segmentSeconds = Math.max(5, Math.min(295, Math.trunc(input.segmentSeconds ?? 295)))
    const codecArgs = extension === 'mp3'
      ? ['-c:a', 'copy']
      : ['-c:a', 'libmp3lame', '-b:a', '128k']
    await runFfmpeg(input.ffmpegPath || process.env.FFMPEG_PATH || 'ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-i', inputPath,
      '-map', '0:a:0', '-vn', '-sn', '-dn',
      ...codecArgs,
      '-f', 'segment', '-segment_time', String(segmentSeconds), '-reset_timestamps', '1',
      '-segment_format', 'mp3',
      path.join(partsDir, 'part-%03d.mp3'),
    ])
    const files = fs.readdirSync(partsDir).filter(name => /^part-\d{3}\.mp3$/i.test(name)).sort()
    const parts = files.map(name => fs.readFileSync(path.join(partsDir, name))).filter(bytes => bytes.length > 0)
    if (!parts.length) throw new Error('FFMPEG_AUDIO_SPLIT_FAILED: no output parts')
    return parts
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }) } catch { /* best effort temp cleanup */ }
  }
}
