/**
 * Re-apply the export-only performance pin after rebuilding vendor/folia-runtime/dist from folia-major.
 * Folia's mod-export page pins DEFAULT_LYRIC_RENDER_QUALITY; set its antialias default to off for CPU export.
 * This touches only the built vendor bundle in this repository, never the source checkout.
 */
import fs from 'node:fs'
import path from 'node:path'

const assets = path.resolve('vendor/folia-runtime/dist/assets')
let patched = 0
for (const name of fs.readdirSync(assets).filter(name => name.endsWith('.js'))) {
  const file = path.join(assets, name)
  const source = fs.readFileSync(file, 'utf8')
  const pattern = /([A-Za-z_$][\w$]*)=\{scale:1,antialias:`auto`\}/g
  if (!pattern.test(source)) continue
  const matches = source.match(pattern) ?? []
  if (matches.length !== 1) throw new Error(`${name}: expected exactly one pinned quality constant, found ${matches.length}`)
  fs.writeFileSync(file, source.replace(pattern, '$1={scale:1,antialias:`off`}'))
  patched += 1
  console.log(`patched ${name}: export antialias auto -> off`)
}
if (patched === 0) {
  const alreadyOff = fs.readdirSync(assets).some(name => name.endsWith('.js') && fs.readFileSync(path.join(assets, name), 'utf8').includes('={scale:1,antialias:`off`}'))
  if (!alreadyOff) throw new Error('Could not locate Folia export DEFAULT_LYRIC_RENDER_QUALITY; inspect rebuilt bundle')
  console.log('already patched: export antialias off')
}
