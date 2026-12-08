import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { paths, readState } from '../scripts/lib/core.mjs'
import { proposalHtml, propose, parseNotes, AFTER_START, AFTER_END } from '../scripts/lib/propose.mjs'
import { targetUrl, snapshotName, unmangleRoute } from '../scripts/lib/snapshot.mjs'
import { startServer } from '../scripts/lib/serve.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'livemark-'))
const PAGE = '<!doctype html>\n<html class="dark"><head><style>body{margin:0}</style></head><body class="x"><div id="root"><button>Go</button></div><script data-livemark-pin>old</script></body></html>'

test('proposal: body stays in place between the after markers, a before copy, meta, one pin', () => {
  const h = proposalHtml(PAGE, { slug: 's', title: 'T', notes: [{ note: 'n' }] })
  assert.ok(h.indexOf(AFTER_START) < h.indexOf('<div id="root">') && h.indexOf('<div id="root">') < h.indexOf(AFTER_END))
  assert.match(h, /<body class="x">/)
  assert.match(h, /<template id="livemark-before">\s*<div id="root"><button>Go<\/button><\/div>\s*<\/template>/)
  assert.match(h, /<script type="application\/json" id="livemark-meta">\{"slug":"s"/)
  assert.equal(h.match(/<script data-livemark-pin>/g).length, 1)
  assert.ok(!h.includes('>old<'))
  // a proposal made from a proposal does not nest
  const again = proposalHtml(h.replace(/<template[\s\S]*<\/template>/, ''), { slug: 's', title: 'T' })
  assert.equal(again.match(/<script data-livemark-proposal>/g).length, 1)
})

test('meta JSON cannot close its script tag', () => {
  const h = proposalHtml(PAGE, { slug: 's', title: '</script><b>x', notes: [] })
  assert.ok(!/<\/script><b>x/.test(h))
})

test('propose writes <slug>.html flat in .lavish/livemark and a pending item; refuses to overwrite', async () => {
  const p = paths(tmp())
  mkdirSync(p.snaps, { recursive: true })
  writeFileSync(join(p.snaps, 'snap-home.html'), PAGE)
  const r = await propose(p, {}, { title: 'Sidebar: compact nav', from: 'snap-home.html', notes: '["smaller"]' })
  assert.equal(r.slug, 'sidebar-compact-nav')
  assert.ok(existsSync(join(p.dir, 'sidebar-compact-nav.html')))
  const it = readState(p).items[0]
  assert.equal(it.status, 'pending')
  assert.deepEqual(it.notes, [{ note: 'smaller' }])
  await assert.rejects(propose(p, {}, { title: 'x', slug: 'sidebar-compact-nav', from: 'snap-home.html' }), /exists/)
  await assert.rejects(propose(p, {}, { title: 'y', from: 'snap-missing.html' }), /no page/)
  const r2 = await propose(p, {}, { title: 'Sidebar: compact nav', from: 'snap-home.html' })
  assert.equal(r2.slug, 'sidebar-compact-nav-2')
})

test('notes: JSON array, single object, or plain text', () => {
  assert.deepEqual(parseNotes('[{"note":"a"},"b"]'), [{ note: 'a' }, { note: 'b' }])
  assert.deepEqual(parseNotes('just text'), [{ note: 'just text' }])
  assert.deepEqual(parseNotes(undefined), [])
})

test('routes: hash for the build, paths for a server, Git Bash mangling undone', () => {
  assert.equal(targetUrl('http://h/index.html', '/', { hash: true }), 'http://h/index.html')
  assert.equal(targetUrl('http://h/index.html', '/settings', { hash: true }), 'http://h/index.html#/settings')
  assert.equal(targetUrl('http://h/index.html', '#/p/1', { hash: true }), 'http://h/index.html#/p/1')
  assert.equal(targetUrl('http://localhost:3000', '/settings', { hash: false }), 'http://localhost:3000/settings')
  assert.equal(unmangleRoute('C:/Program Files/Git/settings'), '/settings')
  assert.equal(unmangleRoute('C:/Program Files/Git/'), '/')
  assert.equal(unmangleRoute('#/x'), '#/x')
  assert.equal(unmangleRoute('#C:/Program Files/Git/settings'), '#/settings')
  assert.equal(unmangleRoute('#C:/Program Files/Git/'), '#/')
  assert.equal(unmangleRoute('X:/'), '/x')
  assert.equal(snapshotName('/'), 'snap-home.html')
  assert.equal(snapshotName('#/projects/42'), 'snap-projects-42.html')
})

test('asset server: CORS on files; snapshot upload needs the token and lands in the snaps folder', async () => {
  const p = paths(tmp())
  mkdirSync(p.app, { recursive: true })
  writeFileSync(join(p.app, 'a.js'), 'x')
  writeFileSync(p.token, 'tok')
  const server = await startServer(p.app, 0, { tokenFile: p.token, snapsDir: p.snaps })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const r = await fetch(base + '/a.js')
    assert.equal(r.headers.get('access-control-allow-origin'), '*')
    assert.equal((await fetch(base + '/../core.mjs')).status === 200, false)
    const bad = await fetch(base + '/__livemark/snapshot?name=pin-1&token=nope', { method: 'POST', body: '<!doctype html><html></html>' })
    assert.equal(bad.status, 403)
    const ok = await fetch(base + '/__livemark/snapshot?name=../../evil&token=tok', { method: 'POST', body: '<!doctype html><html><body></body></html>' })
    assert.equal(ok.status, 200)
    const { file } = await ok.json()
    assert.equal(file, '.lavish/livemark-snaps/snap-evil.html')
    assert.match(readFileSync(join(p.snaps, 'snap-evil.html'), 'utf8'), /<script data-livemark-pin>/)
  } finally {
    server.close()
  }
})

test('extract saves JSON-escaped data-URL images and never returns their data', async () => {
  const { extract } = await import('../scripts/lib/extract.mjs')
  const p = paths(tmp())
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
  const poll = `prompts: "...{\\"images\\":[{\\"name\\":\\"Sidebar shot\\",\\"dataUrl\\":\\"data:image/png;base64,${png.replace(/\//g, '\/')}\\"}]}"`
  const f = join(tmp(), 'poll.txt')
  writeFileSync(f, poll)
  const r = extract(p, f, 'S1')
  assert.equal(r.saved.length, 1)
  assert.match(r.saved[0], /S1-1-Sidebar-shot\.png$/)
  assert.deepEqual(readFileSync(r.saved[0]).subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'))
  assert.ok(!r.text.includes(png.slice(0, 6)))
  assert.match(r.text, /<image>/)
})

test('each repo gets its own port, and a server only counts as running for the app/ it serves', async () => {
  const { portFor, isServing } = await import('../scripts/lib/serve.mjs')
  const a = portFor('D:/work/one'), b = portFor('D:/work/two')
  assert.ok(a >= 47300 && a < 47900 && b >= 47300 && b < 47900)
  assert.equal(portFor('D:/Work/One'), a)
  const p = paths(tmp()), q = paths(tmp())
  mkdirSync(p.app, { recursive: true })
  const server = await startServer(p.app, 0)
  const cfg = { serve: { port: server.address().port } }
  try {
    assert.equal(await isServing(cfg, p.app), 'mine')
    assert.equal(await isServing(cfg, q.app), 'other')
  } finally {
    server.close()
  }
  assert.equal(await isServing(cfg, p.app), false)
})
