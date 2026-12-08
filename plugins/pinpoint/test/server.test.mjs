import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { paths, readState, writeState, updateState, setVariantStatus } from '../scripts/lib/core.mjs'
import { proposalHtml, propose, parseNotes, parseVariants, AFTER_START, AFTER_END } from '../scripts/lib/propose.mjs'
import { targetUrl, snapshotName, unmangleRoute } from '../scripts/lib/snapshot.mjs'
import { isServing, portFor, startServer } from '../scripts/lib/serve.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'pinpoint-'))
const CLI = fileURLToPath(new URL('../scripts/pinpoint.mjs', import.meta.url))
const PAGE = '<!doctype html>\n<html class="dark"><head><style>body{margin:0}</style></head><body class="x"><div id="root"><button>Go</button></div><script data-pinpoint-pin>old</script></body></html>'

test('proposal: body stays in place between the after markers, a before copy, meta, no old scripts', () => {
  const h = proposalHtml(PAGE, { slug: 's', title: 'T', notes: [{ note: 'n' }] })
  assert.ok(h.indexOf(AFTER_START) < h.indexOf('<div id="root">') && h.indexOf('<div id="root">') < h.indexOf(AFTER_END))
  assert.match(h, /<body class="x">/)
  assert.match(h, /<template id="pinpoint-before">\s*<div id="root"><button>Go<\/button><\/div>\s*<\/template>/)
  assert.match(h, /<script type="application\/json" id="pinpoint-meta">\{"slug":"s"/)
  assert.ok(!h.includes('>old<'))
  assert.match(h, /window\.pinpointView = /)
})

test('a proposal made from a proposal starts from its After and does not nest', () => {
  const first = proposalHtml(PAGE, { slug: 's', title: 'T' }).replace('<button>Go</button>\n' + AFTER_END, '<button>Went</button>\n' + AFTER_END)
  const after = first.replace(/(pinpoint:after \(edit the change here\) -->\s*<div id="root">)<button>Go<\/button>/, '$1<button>Went</button>')
  const again = proposalHtml(after, { slug: 't', title: 'U' })
  assert.equal(again.match(/<script data-pinpoint-proposal>/g).length, 1)
  assert.equal(again.match(/id="pinpoint-meta"/g).length, 1)
  assert.equal(again.match(/<template id="pinpoint-before">/g).length, 1)
  assert.match(again, /<template id="pinpoint-before">\s*<div id="root"><button>Went<\/button>/)
})

test('meta JSON cannot close its script tag', () => {
  const h = proposalHtml(PAGE, { slug: 's', title: '</script><b>x', notes: [] })
  assert.ok(!/<\/script><b>x/.test(h))
})

test('propose writes <slug>.html flat in .pinpoint and a pending item; refuses to overwrite', async () => {
  const p = paths(tmp())
  mkdirSync(p.snaps, { recursive: true })
  writeFileSync(join(p.snaps, 'pin-n1.html'), PAGE)
  const r = await propose(p, {}, { title: 'Sidebar: compact nav', from: 'pin-n1.html', notes: '["smaller"]' })
  assert.equal(r.slug, 'sidebar-compact-nav')
  assert.ok(existsSync(join(p.dir, 'sidebar-compact-nav.html')))
  const it = readState(p).items[0]
  assert.equal(it.status, 'pending')
  assert.equal(it.ready, false) // a draft until the agent has made the change
  assert.deepEqual(it.notes, [{ note: 'smaller' }])
  await assert.rejects(propose(p, {}, { title: 'x', slug: 'sidebar-compact-nav', from: 'pin-n1.html' }), /exists/)
  await assert.rejects(propose(p, {}, { title: 'y', from: 'snap-missing.html' }), /no page/)
  const r2 = await propose(p, {}, { title: 'Sidebar: compact nav', from: 'pin-n1.html' })
  assert.equal(r2.slug, 'sidebar-compact-nav-2')
})

test('variants: one file per variant with the labels written for the note; approve one, discard one, the last discards all', async () => {
  const p = paths(tmp())
  mkdirSync(p.snaps, { recursive: true })
  writeFileSync(join(p.snaps, 'pin-n1.html'), PAGE)
  const r = await propose(p, {}, { title: 'Projects: quieter button', from: 'pin-n1.html', variants: '3', labels: 'Ghost button|Outline|Moved to the toolbar' })
  assert.deepEqual(r.files.map((f) => f.split(/[\\/]/).pop()), ['projects-quieter-button.html', 'projects-quieter-button.b.html', 'projects-quieter-button.c.html'])
  const it = readState(p).items[0]
  assert.deepEqual(it.variants.map((v) => [v.id, v.label, v.file]), [['a', 'Ghost button', 'projects-quieter-button.html'], ['b', 'Outline', 'projects-quieter-button.b.html'], ['c', 'Moved to the toolbar', 'projects-quieter-button.c.html']])
  assert.equal(it.ready, false)
  assert.match(readFileSync(join(p.dir, 'projects-quieter-button.c.html'), 'utf8'), /"variant":{"id":"c","label":"Moved to the toolbar"}/)
  // labels are the note's own; the count must match, 2 to 4
  assert.deepEqual(parseVariants('2', '["Tabs","Two columns"]').map((v) => v.label), ['Tabs', 'Two columns'])
  assert.equal(parseVariants(undefined, 'x'), null)
  assert.throws(() => parseVariants('3', 'a|b'), /needs 3 names/)
  assert.throws(() => parseVariants('5', 'a|b|c|d|e'), /2 to 4/)
  // a plain preview has no variants
  await propose(p, {}, { title: 'Plain', from: 'pin-n1.html' })
  assert.equal(readState(p).items[1].variants, undefined)
  // discard one, approve another; discarding every one discards the preview
  updateState(p, (s) => setVariantStatus(s, 'projects-quieter-button', 'a', 'discarded'))
  let st = readState(p).items[0]
  assert.deepEqual([st.status, st.variants[0].discarded], ['pending', true])
  updateState(p, (s) => setVariantStatus(s, 'projects-quieter-button', 'b', 'approved'))
  st = readState(p).items[0]
  assert.deepEqual([st.status, st.chosen], ['approved', 'b'])
  const q = await propose(p, {}, { title: 'Two ways', from: 'pin-n1.html', variants: 2, labels: 'One|Two' })
  updateState(p, (s) => { setVariantStatus(s, q.slug, 'a', 'discarded'); setVariantStatus(s, q.slug, 'b', 'discarded') })
  assert.equal(readState(p).items.find((x) => x.slug === q.slug).status, 'discarded')
  assert.throws(() => updateState(p, (s) => setVariantStatus(s, q.slug, 'z', 'discarded')), /no variant "z"/)
})

test('notes: JSON array, single object, or plain text', () => {
  assert.deepEqual(parseNotes('[{"note":"a"},"b"]'), [{ note: 'a' }, { note: 'b' }])
  assert.deepEqual(parseNotes('just text'), [{ note: 'just text' }])
  assert.deepEqual(parseNotes(undefined), [])
})

test('routes: hash for the build, paths for a server, Git Bash mangling undone', () => {
  assert.equal(targetUrl('http://h/', '/', { hash: true }), 'http://h/')
  assert.equal(targetUrl('http://h/', '/settings', { hash: true }), 'http://h/#/settings')
  assert.equal(targetUrl('http://h/', '#/p/1', { hash: true }), 'http://h/#/p/1')
  assert.equal(targetUrl('http://localhost:3000', '/settings', { hash: false }), 'http://localhost:3000/settings')
  assert.equal(unmangleRoute('C:/Program Files/Git/settings'), '/settings')
  assert.equal(unmangleRoute('C:/Program Files/Git/'), '/')
  assert.equal(unmangleRoute('#/x'), '#/x')
  assert.equal(unmangleRoute('#C:/Program Files/Git/settings'), '#/settings')
  assert.equal(unmangleRoute('X:/'), '/x')
  assert.equal(snapshotName('/'), 'snap-home.html')
  assert.equal(snapshotName('#/projects/42'), 'snap-projects-42.html')
})

async function serve() {
  const p = paths(tmp())
  mkdirSync(join(p.app, 'assets'), { recursive: true })
  writeFileSync(join(p.app, 'index.html'), '<!doctype html><title>app</title>')
  writeFileSync(join(p.app, 'assets', 'a.js'), 'x')
  const server = await startServer(p, { name: 'demo', source: 'build' }, { port: 0 })
  const base = `http://127.0.0.1:${server.address().port}`
  const token = /"token":"([0-9a-f]+)"/.exec(await (await fetch(base + '/__pinpoint/')).text())[1]
  const post = (path, body, headers = { 'x-pinpoint': token, origin: base }) =>
    fetch(base + '/__pinpoint/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  return { p, server, base, token, post }
}

test('server: the app at / with an index fallback, the workspace at /__pinpoint/, nothing outside', async () => {
  const { server, base } = await serve()
  try {
    assert.equal(await (await fetch(base + '/assets/a.js')).text(), 'x')
    assert.match(await (await fetch(base + '/settings/profile')).text(), /<title>app<\/title>/)
    assert.equal((await fetch(base + '/assets/missing.js')).status, 404)
    assert.notEqual(await (await fetch(base + '/..%2f..%2fconfig.json')).text(), '{}')
    const ws = await (await fetch(base + '/__pinpoint/')).text()
    assert.match(ws, /window\.__LM = \{"token":"[0-9a-f]{32}","app":"demo","source":"build"\}/)
    assert.match(await (await fetch(base + '/__pinpoint/capture.js')).text(), /async function pinpointCapture\(win\)/)
  } finally {
    server.close()
  }
})

test('server: a frame never gets the workspace, and gets a waiting page (not a redirect to it) while there is no build', async () => {
  const p = paths(tmp())
  const server = await startServer(p, { name: 'demo' }, { port: 0 })
  const base = `http://127.0.0.1:${server.address().port}`
  const frame = { headers: { 'sec-fetch-dest': 'iframe' }, redirect: 'manual' }
  try {
    const ws = await (await fetch(base + '/__pinpoint/', frame)).text()
    assert.ok(!ws.includes('__LM'))
    assert.match(ws, /open it in its own tab/)
    const r = await fetch(base + '/', frame)
    assert.equal(r.status, 200)
    assert.match(await r.text(), /No build of the app yet/)
    assert.equal((await fetch(base + '/', { redirect: 'manual' })).status, 302) // a tab still goes to the workspace
  } finally {
    server.close()
  }
})

test('dev mode: the app comes from the dev server (writes and hot-reload sockets too), without its frame-blocking headers', async () => {
  const { createServer } = await import('node:http')
  const dev = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/plain', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" })
      res.end(`${req.method} ${req.url} ${req.headers.host} ${body}`)
    })
  })
  dev.on('upgrade', (req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.on('data', (d) => socket.write(d)) // echo
  })
  await new Promise((r) => dev.listen(0, '127.0.0.1', r))
  const devUrl = `http://127.0.0.1:${dev.address().port}`
  const p = paths(tmp())
  const server = await startServer(p, { name: 'demo', source: 'dev', dev: { url: devUrl } }, { port: 0 })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const r = await fetch(base + '/src/main.tsx?v=1')
    assert.equal(await r.text(), `GET /src/main.tsx?v=1 ${new URL(devUrl).host} `)
    assert.equal(r.headers.get('x-frame-options'), null)
    assert.ok(!/frame-ancestors/.test(r.headers.get('content-security-policy')))
    assert.equal(await (await fetch(base + '/api/x', { method: 'POST', body: 'hi' })).text(), `POST /api/x ${new URL(devUrl).host} hi`)
    assert.equal((await (await fetch(base + '/__pinpoint/api/state')).json()).mode, 'dev')
    // the hot-reload socket goes through byte for byte
    const { connect } = await import('node:net')
    const echoed = await new Promise((resolve, reject) => {
      const s = connect(server.address().port, '127.0.0.1', () => s.write('GET /?token=t HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'))
      let got = ''
      s.on('data', (d) => {
        got += d
        if (got.includes('101') && !got.includes('ping')) s.write('ping')
        if (got.includes('ping')) { s.destroy(); resolve(got) }
      })
      s.on('error', reject)
    })
    assert.match(echoed, /101 Switching Protocols[\s\S]*ping/)
    // one view: there is no switch to another mode any more
    assert.equal((await (await fetch(base + '/__pinpoint/api/state')).json()).mode, 'dev')
    assert.equal((await fetch(base + '/__pinpoint/api/mode', { method: 'POST', body: '{}' })).status, 403)
  } finally {
    server.close()
    dev.close()
  }
  // the dev server down: a frame gets a page that retries
  const server2 = await startServer(p, { name: 'demo', source: 'dev', dev: { url: 'http://127.0.0.1:1' } }, { port: 0 })
  try {
    const r = await fetch(`http://127.0.0.1:${server2.address().port}/`, { headers: { 'sec-fetch-dest': 'iframe' } })
    assert.match(await r.text(), /dev server is not running/)
  } finally {
    server2.close()
  }
})

test('dev mode: a redirect to another site or an error answer is reported, and a page that loads clears it', async () => {
  const { createServer } = await import('node:http')
  const dev = createServer((req, res) => {
    if (req.url === '/login') { res.writeHead(302, { location: 'https://auth.example.com/sso?x=1' }); return res.end() }
    if (req.url === '/inside') { res.writeHead(302, { location: `http://${req.headers.host}/ok` }); return res.end() }
    if (req.url === '/broken') { res.writeHead(500); return res.end('boom') }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>ok</p>')
  })
  await new Promise((r) => dev.listen(0, '127.0.0.1', r))
  const p = paths(tmp())
  const server = await startServer(p, { name: 'demo', source: 'dev', dev: { url: `http://127.0.0.1:${dev.address().port}` } }, { port: 0, startDev: false })
  const base = `http://127.0.0.1:${server.address().port}`
  const page = (path) => fetch(base + path, { redirect: 'manual', headers: { 'sec-fetch-dest': 'iframe' } })
  const issue = async () => (await (await fetch(base + '/__pinpoint/api/state')).json()).appIssue
  try {
    assert.equal((await page('/inside')).headers.get('location'), '/ok') // inside the app: made relative, no warning
    assert.equal(await issue(), null)
    assert.equal((await page('/login')).headers.get('location'), 'https://auth.example.com/sso?x=1')
    assert.match((await issue()).detail, /sent you to auth\.example\.com/)
    await fetch(base + '/app.js') // a file, not a page: changes nothing
    assert.equal((await issue()).kind, 'redirect')
    await page('/broken')
    assert.match((await issue()).detail, /answered 500/)
    await page('/')
    assert.equal(await issue(), null)
  } finally {
    server.close()
    dev.close()
  }
})

test('build lands whole: built beside app/, swapped in, then built.json', async () => {
  const { runBuild } = await import('../scripts/lib/build.mjs')
  const root = tmp()
  mkdirSync(join(root, 'site'))
  const p = paths(root)
  for (const v of ['one', 'two']) {
    writeFileSync(join(root, 'site', 'index.html'), `<!doctype html><title>${v}</title>`)
    runBuild(p, { build: { cwd: 'site', copy: true } }, { quiet: true })
    assert.match(readFileSync(join(p.app, 'index.html'), 'utf8'), new RegExp(v))
  }
  assert.ok(!existsSync(p.app + '.next') && !existsSync(p.app + '.old'))
  assert.ok(existsSync(join(p.dir, 'built.json')))
})

test('server: writes need the token and the same origin; a pin saves its page; send marks the queue sent', async () => {
  const { p, server, base, token, post } = await serve()
  try {
    assert.equal((await post('notes', { note: 'x' }, { 'x-pinpoint': 'nope', origin: base })).status, 403)
    assert.equal((await post('notes', { note: 'x' }, { 'x-pinpoint': token, origin: 'http://evil.test' })).status, 403)
    const r = await post('notes', { kind: 'pin', note: 'smaller', tag: 'button', capture: '<!doctype html><html><body>page</body></html>', junk: 1 })
    const note = await r.json()
    assert.equal(note.status, 'queued')
    assert.equal(note.junk, undefined)
    assert.equal(note.snapshot, `.pinpoint/snaps/pin-${note.id}.html`)
    assert.match(readFileSync(join(p.snaps, `pin-${note.id}.html`), 'utf8'), /page/)
    // one queued answer per preview
    await post('notes', { kind: 'action', action: 'approve', slug: 'a' })
    await post('notes', { kind: 'action', action: 'discard', slug: 'a' })
    assert.deepEqual(readState(p).notes.filter((n) => n.kind === 'action').map((n) => n.action), ['discard'])
    // an area keeps a dozen elements, each only its selector, tag and text
    const many = Array.from({ length: 20 }, (_, i) => ({ selector: `li:nth-child(${i + 1})`, tag: 'li', text: 'x'.repeat(200), html: '<li>' }))
    const area = await (await post('notes', { kind: 'area', note: 'tighter', tag: 'ul', rect: { x: 1, y: 2, w: 3, h: 4 }, elements: many })).json()
    assert.equal(area.elements.length, 12)
    assert.deepEqual(Object.keys(area.elements[0]), ['selector', 'tag', 'text'])
    assert.equal(area.elements[0].text.length, 80)
    // options asked for on a pin (2 to 4), and the variant a note or an answer is about
    const opt = await (await post('notes', { kind: 'pin', note: 'options please', tag: 'div', variants: 3 })).json()
    assert.equal(opt.variants, 3)
    const nine = await (await post('notes', { kind: 'pin', note: 'x', tag: 'div', variants: 9 })).json()
    assert.equal(nine.variants, undefined)
    const onB = await (await post('notes', { kind: 'pin-preview', slug: 's', note: 'y', tag: 'p', variant: 'b', label: 'Outline' })).json()
    assert.deepEqual([onB.variant, onB.label], ['b', 'Outline'])
    const bad = await (await post('notes', { kind: 'pin-preview', slug: 's', note: 'y', tag: 'p', variant: 'b"><x' })).json()
    assert.equal(bad.variant, undefined)
    for (const n of [opt, nine, onB, bad]) await fetch(`${base}/__pinpoint/api/notes/${n.id}`, { method: 'DELETE', headers: { 'x-pinpoint': token, origin: base } })
    // images on a pin: saved as files (4 at most, images only), the note keeps their paths
    const png = 'data:image/png;base64,' + Buffer.from('png').toString('base64')
    const imgs = [{ name: 'Ref 1', dataUrl: png }, { name: 'x', dataUrl: 'data:text/html;base64,PGI+' }, ...Array.from({ length: 5 }, () => ({ name: 'more', dataUrl: png }))]
    const withImgs = await (await post('notes', { kind: 'pin', note: 'like this', tag: 'div', images: imgs })).json()
    assert.equal(withImgs.images.length, 3) // the first 4 sent, the html one refused
    assert.match(withImgs.images[0], /^\.pinpoint\/shots\/n[0-9a-f]+-1-ref-1\.png$/)
    assert.equal(readFileSync(join(p.dir, '..', withImgs.images[0]), 'utf8'), 'png')
    assert.equal((await (await post('notes', { kind: 'action', action: 'approve', slug: 'b', images: imgs })).json()).images, undefined)
    for (const n of [withImgs]) await fetch(`${base}/__pinpoint/api/notes/${n.id}`, { method: 'DELETE', headers: { 'x-pinpoint': token, origin: base } })
    await fetch(`${base}/__pinpoint/api/notes/${readState(p).notes.find((n) => n.slug === 'b').id}`, { method: 'DELETE', headers: { 'x-pinpoint': token, origin: base } })
    await fetch(`${base}/__pinpoint/api/notes/${area.id}`, { method: 'DELETE', headers: { 'x-pinpoint': token, origin: base } })
    const sent = await (await post('send', {})).json()
    assert.equal(sent.sent, 2)
    assert.ok(readState(p).notes.every((n) => n.status === 'sent' && n.batch === sent.batch))
    // a sent note cannot be edited
    assert.equal((await fetch(`${base}/__pinpoint/api/notes/${note.id}`, { method: 'DELETE', headers: { 'x-pinpoint': token, origin: base } })).status, 404)
  } finally {
    server.close()
  }
})

test('server: screenshots become files and the note carries only their paths', async () => {
  const { p, server, post } = await serve()
  try {
    const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
    const note = await (await post('shots', { note: 'fix this', where: 'Settings', images: [{ name: '../Evil shot', dataUrl: png }, { dataUrl: 'data:text/html;base64,AAAA' }] })).json()
    assert.equal(note.images.length, 1)
    assert.match(note.images[0], /^\.pinpoint\/shots\/s\d+[0-9a-f]{4}-1-evil-shot\.png$/)
    assert.ok(!JSON.stringify(readState(p)).includes('base64'))
    assert.deepEqual(readFileSync(join(p.root, note.images[0])).subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'))
  } finally {
    server.close()
  }
})

test('each repo gets its own port, and a server only counts as running for its own repo', async () => {
  const a = portFor('D:/work/one'), b = portFor('D:/work/two')
  assert.ok(a >= 47300 && a < 47900 && b >= 47300 && b < 47900)
  assert.equal(portFor('D:/Work/One'), a)
  const { p, server } = await serve()
  const cfg = { serve: { port: server.address().port } }
  try {
    assert.equal(await isServing(cfg, p.root), 'mine')
    assert.equal(await isServing(cfg, tmp()), 'other')
  } finally {
    server.close()
  }
  assert.equal(await isServing(cfg, p.root), false)
})

test('cli: wait prints the sent notes once and marks them delivered; reply shows a message', () => {
  const root = tmp()
  execFileSync('git', ['init', '-q'], { cwd: root })
  const p = paths(root)
  mkdirSync(p.dir, { recursive: true })
  writeFileSync(p.config, JSON.stringify({ name: 'demo', source: 'build' }))
  writeState(p, { items: [], messages: [], notes: [
    { id: 'n1', status: 'sent', kind: 'pin', route: '#/s', tag: 'button', text: 'Save', note: 'make it blue', selector: 'main > button', snapshot: '.pinpoint/snaps/pin-n1.html' },
    { id: 'n2', status: 'queued', kind: 'pin', note: 'not yet' },
    { id: 'n3', status: 'sent', kind: 'area', route: '#/p', tag: 'ul', note: 'tighter', rect: { x: 0, y: 0, w: 300, h: 120 }, viewport: { w: 1280, h: 800 }, elements: [{ selector: 'ul > li:nth-child(1)', tag: 'li', text: 'One' }, { selector: 'ul > li:nth-child(2)', tag: 'li', text: 'Two' }] },
  ] })
  const run = (...a) => execFileSync(process.execPath, [CLI, ...a], { cwd: root, encoding: 'utf8' })
  const out = run('wait', '--timeout', '0')
  assert.match(out, /\[1\] PIN · #\/s · <button> "Save"/)
  assert.match(out, /note: make it blue/)
  assert.match(out, /page as it was: \.pinpoint\/snaps\/pin-n1\.html/)
  assert.ok(!out.includes('not yet'))
  assert.match(out, /AREA · #\/p · 2 element\(s\) in <ul>/)
  assert.match(out, /box: 0,0 300x120 in 1280x800/)
  assert.match(out, /- <li> "Two"  ul > li:nth-child\(2\)/)
  assert.deepEqual(readState(p).notes.map((n) => n.status), ['delivered', 'queued', 'delivered'])
  assert.match(run('wait', '--timeout', '0'), /nothing sent yet/)
  run('reply', 'Made', 'a', 'preview')
  assert.equal(readState(p).messages[0].text, 'Made a preview')
})

test('capture: checks what it is given, lists older snapshots, and remembers an old debugging port', async () => {
  const p = paths(tmp())
  mkdirSync(p.snaps, { recursive: true })
  writeFileSync(join(p.snaps, 'snap-window.html'), '<!doctype html><p>real</p>')
  writeFileSync(join(p.snaps, 'pin-n1.html'), '<!doctype html><p>a pin</p>')
  const server = await startServer(p, { name: 'demo', source: 'build', build: {}, snapshot: { cdpPort: 1 } }, { port: 0 })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const st = await (await fetch(base + '/__pinpoint/api/state')).json()
    assert.equal(st.mode, 'build')
    assert.deepEqual(st.captureDefaults, { url: null, port: 1 }) // an old snapshot.cdpPort becomes Capture's port
    assert.deepEqual(st.captures.map((c) => [c.file, c.from]), [['snap-window.html', 'snapshot']]) // pins are not captures
    const token = /"token":"([0-9a-f]+)"/.exec(await (await fetch(base + '/__pinpoint/')).text())[1]
    const cap = (body, t = token) => fetch(base + '/__pinpoint/api/capture', { method: 'POST', headers: { 'x-pinpoint': t, origin: base }, body: JSON.stringify(body) })
    assert.equal((await cap({ from: 'url', url: 'https://example.com' }, 'nope')).status, 403)
    assert.equal((await cap({ from: 'disk', url: 'x' })).status, 400)
    assert.equal((await cap({ from: 'url', url: 'file:///etc/passwd' })).status, 400)
    assert.equal((await cap({ from: 'url', url: 'javascript:alert(1)' })).status, 400)
    assert.equal((await cap({ from: 'port', port: 0 })).status, 400)
    const r = await cap({ from: 'port', port: 1 }) // nothing listens there
    assert.equal(r.status, 409)
    assert.match((await r.json()).error, /Nothing is listening on port 1/)
  } finally {
    server.close()
  }
})

test('state is only written when it changes, and a draft preview opens up on ready or on a reply', () => {
  const root = tmp()
  execFileSync('git', ['init', '-q'], { cwd: root })
  const p = paths(root)
  mkdirSync(p.dir, { recursive: true })
  writeFileSync(p.config, JSON.stringify({ name: 'demo', source: 'build' }))
  writeState(p, { items: [
    { slug: 'a', status: 'pending', ready: false },
    { slug: 'b', status: 'pending', ready: false },
    { slug: 'old', status: 'pending' },
  ], notes: [], messages: [] })
  utimesSync(p.state, new Date(2000, 0, 1), new Date(2000, 0, 1))
  updateState(p, (s) => s.notes.filter((n) => n.status === 'sent')) // what `wait` does twice a second
  assert.equal(statSync(p.state).mtime.getFullYear(), 2000)
  const run = (...a) => execFileSync(process.execPath, [CLI, ...a], { cwd: root, encoding: 'utf8' })
  assert.match(run('ready', 'a'), /ready: a/)
  assert.deepEqual(readState(p).items.map((x) => x.ready), [true, false, undefined])
  assert.match(run('reply', 'Preview ready'), /ready: b/)
  assert.deepEqual(readState(p).items.map((x) => x.ready), [true, true, undefined])
})
