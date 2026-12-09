// Token budgets: what the agent reads on every session and every pin stays small. A test here fails when a change
// makes the skill, a note or a preview file grow past what daily use can afford; raise a limit only on purpose.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { paths, writeState } from '../scripts/lib/core.mjs'
import { propose } from '../scripts/lib/propose.mjs'

const SKILL_DIR = fileURLToPath(new URL('../skills/pinpoint/', import.meta.url))
const CLI = fileURLToPath(new URL('../scripts/pinpoint.mjs', import.meta.url))
const tmp = () => mkdtempSync(join(tmpdir(), 'pinpoint-'))

test('SKILL.md stays under 5.5 KB and its description under 300 characters (both load every session)', () => {
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
  assert.ok(Buffer.byteLength(skill) <= 5500, `SKILL.md is ${Buffer.byteLength(skill)} bytes`)
  const description = /^description: (.*)$/m.exec(skill)[1]
  assert.ok(description.length <= 300, `description is ${description.length} characters`)
})

test('every reference file is named where the agent will need it, and every name points at a real file', () => {
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8')
  const cli = readFileSync(CLI, 'utf8')
  const files = readdirSync(join(SKILL_DIR, 'references'))
  for (const f of files) assert.ok(skill.includes(f) || cli.includes(`'${f}'`), `${f} is never pointed at`)
  for (const [, f] of skill.matchAll(/references\/([\w-]+\.md)/g)) assert.ok(existsSync(join(SKILL_DIR, 'references', f)), `${f} is missing`)
})

test('wait: a note costs under 900 characters, and a rare kind brings its reference file only when it arrives', () => {
  const root = tmp()
  execFileSync('git', ['init', '-q'], { cwd: root })
  const p = paths(root)
  mkdirSync(p.dir, { recursive: true })
  writeFileSync(p.config, JSON.stringify({ name: 'demo', source: 'build' }))
  const pin = { id: 'n1', status: 'sent', kind: 'pin', route: '#/settings/profile', tag: 'button', text: 'Save changes', note: 'make it the primary button and move it to the right', selector: 'main > section:nth-of-type(2) > form > div.actions > button.btn', html: '<button class="btn">' + 'x'.repeat(400), rect: { x: 1, y: 2, w: 3, h: 4 }, viewport: { w: 1280, h: 800 }, snapshot: '.pinpoint/snaps/pin-n1.html', images: ['.pinpoint/shots/a.png'] }
  const run = () => execFileSync(process.execPath, [CLI, 'wait', '--timeout', '0'], { cwd: root, encoding: 'utf8' })
  writeState(p, { items: [], messages: [], notes: [pin] })
  const one = run()
  assert.ok(one.length <= 900, `one pin printed ${one.length} characters`)
  assert.ok(!one.includes('how to handle'))
  writeState(p, { items: [], messages: [], notes: [
    { ...pin, id: 'n2', variants: 3 },
    { id: 'n3', status: 'sent', kind: 'area', tag: 'ul', note: 'tighter', elements: [] },
    { id: 'n4', status: 'sent', kind: 'shot', note: 'like this', images: ['.pinpoint/shots/b.png'] },
  ] })
  const rare = run()
  for (const f of ['options.md', 'area.md', 'screenshot.md']) {
    const line = rare.split('\n').find((l) => l.includes(f))
    assert.ok(line, `no pointer to ${f}`)
    assert.ok(existsSync(/read (.*)$/.exec(line)[1]), `${line} names no file`)
  }
})

test('a preview file is a fraction of the captured page: no inlined CSS, no base64, no long lines', async () => {
  const p = paths(tmp())
  mkdirSync(p.snaps, { recursive: true })
  const css = Array.from({ length: 3000 }, (_, i) => `.c${i}{padding:${i % 9}px;color:#${(i * 2654435761 % 0xffffff).toString(16).padStart(6, '0')}}`).join('\n')
  const font = Buffer.alloc(50_000, 3).toString('base64')
  const rows = Array.from({ length: 300 }, (_, i) => `<tr class="c${i}"><td><a href="/item/${i}">Item ${i}</a></td><td><span class="badge">open</span></td><td><button class="c${i + 1}">Edit</button></td></tr>`).join('')
  const page = `<!doctype html><html><head><style data-pinpoint-css>${css}\n@font-face{font-family:F;src:url("data:font/woff2;base64,${font}")}</style></head><body><div id="root"><table>${rows}</table><button data-pinpoint-pinned="">Save</button></div></body></html>`
  writeFileSync(join(p.snaps, 'pin-big.html'), page)
  const r = await propose(p, {}, { title: 'Table: tighter', from: 'pin-big.html' })
  const html = readFileSync(r.file, 'utf8')
  assert.ok(html.length <= page.length * 0.4, `preview is ${html.length} bytes for a ${page.length}-byte page`)
  const longest = Math.max(...html.split('\n').map((l) => l.length))
  assert.ok(longest <= 2048, `a line of ${longest} characters`)
  assert.ok(!/base64,[A-Za-z0-9+/=]{1024}/.test(html), 'base64 left in the preview')
  assert.ok(!/<style[^>]*>[^<]{1024}/.test(html), 'a big <style> left in the preview')
})

test('the workspace page scripts parse, and every icon it names is in its Lucide table', () => {
  const html = readFileSync(fileURLToPath(new URL('../templates/workspace.html', import.meta.url)), 'utf8')
  for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(js)
  const table = html.slice(html.indexOf('const LUCIDE = {'), html.indexOf('const ICON ='))
  for (const [, name] of html.matchAll(/data-icon="(\w+)"/g)) assert.match(table, new RegExp('\\n\\s+' + name + ':'), `no Lucide icon "${name}"`)
  for (const [, name] of html.matchAll(/ICON\.(\w+)/g)) assert.match(table, new RegExp('\\n\\s+' + name + ':'), `no Lucide icon "${name}"`)
  // shapes are icons, not characters
  const ui = html.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '').replace(/placeholder="[^"]*"/g, '')
  assert.doesNotMatch(ui, /[✓✔✕✖×→←‹›▸▾•●]/u)
})

test('the dev harness client parses (a broken harness shows a page with no fake server)', () => {
  new Function(readFileSync(fileURLToPath(new URL('../dev/harness-client.js', import.meta.url)), 'utf8'))
})
