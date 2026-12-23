/** Job executor decorator: a valid completed artifact matching the immutable render inputs skips CPU work. */

import fs from 'node:fs'
import path from 'node:path'
import type { Config, RuntimePaths } from '../config'
import type { ExecutionContext, ExecutionResult, JobExecutor } from '../core/scheduler'
import { renderKeyFor } from './render-key'

export class ContentAddressedExecutor implements JobExecutor {
  constructor(private readonly inner: JobExecutor, private readonly config: Config, private readonly paths: RuntimePaths) {}

  cachePath(key: string): string {
    return path.join(this.paths.artifactsDir, 'cache', `${key}.mp4`)
  }

  async run(context: ExecutionContext): Promise<ExecutionResult> {
    // Trial clips are only five seconds. Never return a cached full video for them, and never overwrite
    // the full-song cache entry with a trial artifact.
    if (Number(context.job.payload.trialSeconds) > 0 || context.job.payload.renderRange) return this.inner.run(context)
    const key = renderKeyFor(context.job.payload, this.config)
    const cached = this.cachePath(key)
    try {
      const stat = fs.statSync(cached)
      if (stat.isFile() && stat.size > 1024) {
        context.report({ percent: 100, stage: 'cache_hit' })
        return {
          resultPath: cached,
          thumbnailPath: typeof context.job.payload.previewPath === 'string' ? context.job.payload.previewPath : null,
          payloadPatch: { renderKey: key, cacheHit: true, sizeBytes: stat.size },
        }
      }
    } catch { /* cache miss */ }
    const result = await this.inner.run(context)
    let cacheWritten = false
    try {
      if (context.signal.aborted) throw new Error('RENDER_ABORTED')
      const stat = fs.statSync(result.resultPath)
      if (stat.isFile() && stat.size > 1024) {
        fs.mkdirSync(path.dirname(cached), { recursive: true })
        const temp = `${cached}.${process.pid}.tmp`
        fs.copyFileSync(result.resultPath, temp)
        fs.renameSync(temp, cached)
        cacheWritten = true
      }
    } catch {
      // Cache write failure must never turn a complete render into a failed/refunded job.
    }
    return { ...result, payloadPatch: { ...(result.payloadPatch ?? {}), renderKey: key, cacheHit: false, cacheWritten } }
  }
}
