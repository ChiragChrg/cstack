// `livemark extract <poll-output> <id>`: saves the images a Lavish poll carries (data URLs, possibly JSON-escaped)
// into .lavish/livemark-snaps/shots/ and returns the text with <image> in place of the data, so image bytes never
// reach the agent's context.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureDir } from './core.mjs'

const DATA_URL = /data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\\]+)/g

export function extract(p, file, id) {
  const raw = readFileSync(file, 'utf8')
  const safeId = String(id).replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40) || 'shot'
  const saved = []
  let n = 0
  for (const m of raw.matchAll(DATA_URL)) {
    n++
    const b64 = m[2].replace(/\\/g, '')
    // the name, when it sits just before this image in the JSON
    const before = raw.slice(Math.max(0, m.index - 400), m.index)
    const names = [...before.matchAll(/\\?"name\\?"\s*:\s*\\?"([^"\\]{1,60})/g)]
    const name = (names.at(-1)?.[1] || 'shot').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'shot'
    const ext = m[1] === 'jpeg' || m[1] === 'jpg' ? 'jpg' : m[1]
    const out = join(ensureDir(p.shots), `${safeId}-${n}-${name}.${ext}`)
    writeFileSync(out, Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64'))
    saved.push(out)
  }
  const text = raw.replace(DATA_URL, '<image>')
  return { text: text.length > 8000 ? text.slice(0, 8000) + '\n… (cut)' : text, saved }
}
