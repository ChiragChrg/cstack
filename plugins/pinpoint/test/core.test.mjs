import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { paths, readState, writeState, updateState, upsertItem, setStatus, addMessage, slugify, uniqueSlug, takenSlugs, ensureIgnored, moveLegacyDir } from '../scripts/lib/core.mjs'
import { detect, setDev } from '../scripts/lib/detect.mjs'
import { stripCsp } from '../scripts/lib/build.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'pinpoint-'))

test('slugs are short, lowercase, hyphenated, and unique', () => {
  assert.equal(slugify('Projects: New Project button → secondary!'), 'projects-new-project-button-secondary')
  assert.equal(slugify('   '), 'change')
  assert.equal(uniqueSlug('State', new Set()), 'state-change')
  assert.equal(uniqueSlug('sidebar nav', new Set(['sidebar-nav', 'sidebar-nav-2'])), 'sidebar-nav-3')
})

test('state is JSON in .pinpoint/state.json; a non-pending status archives and drops its queued answer', () => {
  const p = paths(tmp())
  assert.match(p.state.replace(/\\/g, '/'), /\/\.pinpoint\/state\.json$/)
  const s = readState(p)
  assert.deepEqual([s.items, s.notes, s.messages], [[], [], []])
  upsertItem(s, { slug: 'a', title: 'A' })
  s.notes.push({ id: 'n1', status: 'queued', kind: 'action', action: 'approve', slug: 'a' }, { id: 'n2', status: 'queued', kind: 'pin', note: 'x' })
  writeState(p, s)
  JSON.parse(readFileSync(p.state, 'utf8'))
  updateState(p, (x) => setStatus(x, 'a', 'implemented'))
  const again = readState(p)
  assert.ok(again.items[0].archived)
  assert.deepEqual(again.notes.map((n) => n.id), ['n2'])
  setStatus(again, 'a', 'pending')
  assert.equal(again.items[0].archived, undefined)
  assert.throws(() => setStatus(again, 'a', 'bogus'))
  addMessage(again, 'hi')
  assert.equal(again.messages[0].from, 'claude')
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
  assert.match(c.build.cmd, /--outDir \{out\}/)
  assert.equal(c.verify, 'cd frontend && npm run typecheck')
})

test('detect: next.js uses its dev server; nothing found asks where the app runs', () => {
  const a = tmp()
  writeFileSync(join(a, 'package.json'), JSON.stringify({ dependencies: { next: '15' }, scripts: { dev: 'next dev' } }))
  assert.equal(detect(a).source, 'dev')
  const none = detect(tmp())
  assert.equal(none.source, 'snapshot')
  assert.deepEqual(none.needs, ['dev.url', 'dev.cmd'])
})

test('detect: any stack: server frameworks by their marker file, an unknown dev script asks only for the address', () => {
  const dj = tmp()
  writeFileSync(join(dj, 'manage.py'), '')
  assert.deepEqual(detect(dj).dev, { url: 'http://localhost:8000', cwd: '.', cmd: 'python manage.py runserver' })
  const rails = tmp()
  writeFileSync(join(rails, 'Gemfile'), "gem 'rails', '~> 7'")
  assert.equal(detect(rails).framework, 'rails')
  const other = tmp()
  mkdirSync(join(other, 'web'))
  writeFileSync(join(other, 'web', 'package.json'), JSON.stringify({ scripts: { start: 'node server.js' } }))
  const o = detect(other)
  assert.deepEqual([o.source, o.dev, o.needs], ['dev', { url: null, cwd: 'web', cmd: 'npm start' }, ['dev.url']])
  // the person's answer: any address, local or not; no command = only passed through
  setDev(o, { url: 'https://staging.example.com/' })
  assert.deepEqual([o.dev, o.needs], [{ url: 'https://staging.example.com', cwd: 'web', cmd: 'npm start' }, undefined])
  setDev(o, { url: 'http://localhost:9000', cmd: '' })
  assert.equal(o.dev.cmd, null)
  assert.throws(() => setDev(o, { url: 'localhost:9000' }), /--url needs an address/)
})

test('the build runs as it is: only a CSP meta is dropped', () => {
  const html = `<html><head><meta http-equiv="Content-Security-Policy" content="x"><script type="module" src="./assets/a.js"></script></head><body></body></html>`
  assert.equal(stripCsp(html), `<html><head><script type="module" src="./assets/a.js"></script></head><body></body></html>`)
})

test('ensureIgnored adds .pinpoint/ to .gitignore once, after a blank line, keeping CRLF', () => {
  const root = tmp()
  execFileSync('git', ['init', '-q'], { cwd: root })
  writeFileSync(join(root, '.gitignore'), 'node_modules/\r\n')
  assert.equal(ensureIgnored(root), 'added .pinpoint/ to .gitignore')
  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), 'node_modules/\r\n\r\n# Pinpoint review files\r\n.pinpoint/\r\n')
  assert.equal(ensureIgnored(root), 'already ignored')
  assert.equal(ensureIgnored(tmp()), 'not a git repo')
})

test('a repo set up as Livemark moves to .pinpoint/ once, its .gitignore line too', () => {
  const root = tmp()
  mkdirSync(join(root, '.livemark'))
  writeFileSync(join(root, '.livemark', 'state.json'), '{"items":[]}')
  writeFileSync(join(root, '.gitignore'), 'node_modules/\r\n\r\n# Livemark review files\r\n.livemark/\r\n')
  assert.equal(moveLegacyDir(root), true)
  assert.equal(readFileSync(join(root, '.pinpoint', 'state.json'), 'utf8'), '{"items":[]}')
  assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), 'node_modules/\r\n\r\n# Pinpoint review files\r\n.pinpoint/\r\n')
  assert.equal(moveLegacyDir(root), false)
})
