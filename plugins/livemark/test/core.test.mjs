import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { paths, readState, writeState, upsertItem, setStatus, slugify, uniqueSlug, takenSlugs, ensureIgnored } from '../scripts/lib/core.mjs'
import { detect } from '../scripts/lib/detect.mjs'
import { prepareIndex } from '../scripts/lib/inject.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'livemark-'))

test('slugs are short, lowercase, hyphenated, and unique', () => {
  assert.equal(slugify('Projects: New Project button → secondary!'), 'projects-new-project-button-secondary')
  assert.equal(slugify('   '), 'change')
  assert.equal(uniqueSlug('Review', new Set()), 'review-change')
  assert.equal(uniqueSlug('sidebar nav', new Set(['sidebar-nav', 'sidebar-nav-2'])), 'sidebar-nav-3')
})

test('state round-trips through state.js and archives on a non-pending status', () => {
  const p = paths(tmp())
  const s = readState(p)
  upsertItem(s, { slug: 'a', title: 'A' })
  writeState(p, s)
  assert.match(readFileSync(p.state, 'utf8'), /^window\.LIVEMARK = /)
  const again = readState(p)
  assert.equal(again.items[0].status, 'pending')
  setStatus(again, 'a', 'implemented')
  assert.ok(again.items[0].archived)
  setStatus(again, 'a', 'pending')
  assert.equal(again.items[0].archived, undefined)
  assert.throws(() => setStatus(again, 'a', 'bogus'))
})

test('taken slugs include proposal files on disk', () => {
  const p = paths(tmp())
  mkdirSync(p.dir, { recursive: true })
  writeFileSync(join(p.dir, 'chat-send.html'), '')
  assert.ok(takenSlugs(p, { items: [] }).has('chat-send'))
})

test('detect: vite app in frontend/, with a typecheck script', () => {
  const root = tmp()
  mkdirSync(join(root, 'frontend'))
  writeFileSync(join(root, 'frontend', 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc' }, devDependencies: { vite: '6' }, dependencies: { 'react-router': '7' } }))
  const c = detect(root)
  assert.equal(c.framework, 'vite')
  assert.equal(c.build.cwd, 'frontend')
  assert.match(c.build.cmd, /--base \.\/ --outDir \{out\}/)
  assert.equal(c.verify, 'cd frontend && npm run typecheck')
})

test('detect: next.js goes to snapshots; nothing found goes to screenshots', () => {
  const a = tmp()
  writeFileSync(join(a, 'package.json'), JSON.stringify({ dependencies: { next: '15' } }))
  assert.equal(detect(a).source, 'snapshot')
  assert.equal(detect(tmp()).source, 'screenshots')
})

test('prepareIndex: assets from the livemark server, CSP meta gone, shim + pin once', () => {
  const html = `<html><head><meta http-equiv="Content-Security-Policy" content="x"><script type="module" crossorigin src="./assets/a.js"></script><link rel="stylesheet" href="assets/a.css"><link rel="icon" href="https://x.test/i.png"></head><body><div id="root"></div></body></html>`
  const out = prepareIndex(html, 'http://127.0.0.1:1', 'tok')
  assert.ok(!/Content-Security-Policy/i.test(out))
  assert.match(out, /src="http:\/\/127\.0\.0\.1:1\/assets\/a\.js"/)
  assert.match(out, /href="http:\/\/127\.0\.0\.1:1\/assets\/a\.css"/)
  assert.match(out, /href="https:\/\/x\.test\/i\.png"/)
  assert.ok(out.includes('window.__LIVEMARK = {"origin":"http://127.0.0.1:1","token":"tok"}'))
  assert.equal(prepareIndex(out, 'http://127.0.0.1:1', 'tok').match(/<script data-livemark-pin>/g).length, 1)
  assert.equal(out.match(/data-livemark-shim/g).length, 1)
})

test('ensureIgnored writes .git/info/exclude, never .gitignore', () => {
  const root = tmp()
  execFileSync('git', ['init', '-q'], { cwd: root })
  assert.equal(ensureIgnored(root), 'added .lavish/ to .git/info/exclude')
  assert.match(readFileSync(join(root, '.git', 'info', 'exclude'), 'utf8'), /^\.lavish\/$/m)
  assert.equal(ensureIgnored(root), 'already ignored')
})

test('the injected pin script runs: capture and pin both install', async () => {
  const { withPin } = await import('../scripts/lib/inject.mjs')
  const code = /<script data-livemark-pin>([\s\S]*?)<\/script>/.exec(withPin('<html><body></body></html>', { origin: 'o', token: 't' }))[1]
  const win = { addEventListener() {} }
  const doc = { readyState: 'loading', addEventListener() {} }
  new Function('window', 'document', 'addEventListener', code)(win, doc, () => {})
  assert.equal(typeof win.__livemarkCapture, 'function')
  assert.equal(win.__livemarkPin, true)
  assert.deepEqual(win.__LIVEMARK, { origin: 'o', token: 't' })
})
