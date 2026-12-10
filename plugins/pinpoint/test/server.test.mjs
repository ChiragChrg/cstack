import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { paths, readState, writeState, updateState, setVariantStatus, upsertItem } from '../scripts/lib/core.mjs'
import { proposalHtml, propose, parseNotes, parseVariants, breakTags, externalize, excerpt, exportHtml, AFTER_START, AFTER_END } from '../scripts/lib/propose.mjs'
import { targetUrl, snapshotName, unmangleRoute } from '../scripts/lib/snapshot.mjs'
import { isServing, portFor, startServer } from '../scripts/lib/serve.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'pinpoint-'))
const CLI = fileURLToPath(new URL('../scripts/pinpoint.mjs', import.meta.url))
const PAGE = '<!doctype html>\n<html class="dark"><head><style>body{margin:0}</style></head><body class="x"><div id="root"><button>Go</button></div><script data-pinpoint-pin>old</script></body></html>'

test('proposal: body stays in place between the after markers, the Before beside it, meta, no old scripts', () => {
  const { html: h, before } = proposalHtml(PAGE, { slug: 's', title: 'T', notes: [{ note: 'n' }] })
  assert.ok(h.indexOf(AFTER_START) < h.indexOf('<div\n id="root">') && h.indexOf('<div\n id="root">') < h.indexOf(AFTER_END))
  assert.match(h, /<body class="x">/)
  assert.ok(!h.includes('<template id="pinpoint-before">'))
  assert.equal(before.replace(/<(\w+)\n/g, '<$1'), '<div id="root"><button>Go</button></div>')
  assert.match(h, /<script type="application\/json" id="pinpoint-meta">\{"slug":"s".*"before":"before\/s\.html"/)
  assert.ok(!h.includes('>old<'))
  assert.match(h, /window\.pinpointView = /)
})

test('a proposal made from a proposal starts from its After and does not nest, older inline Befores included', () => {
  const first = proposalHtml(PAGE, { slug: 's', title: 'T' }).html.replace('<button\n>Go</button>', '<button\n>Went</button>')
  const again = proposalHtml(first, { slug: 't', title: 'U' })
  assert.equal(again.html.match(/<script data-pinpoint-proposal>/g).length, 1)
  assert.equal(again.html.match(/id="pinpoint-meta"/g).length, 1)
  assert.equal(again.html.match(new RegExp(AFTER_START.replace(/[()]/g, '\\$&'), 'g')).length, 1)
  assert.match(again.before, /<button\n>Went<\/button>/)
  const old = `<html><head></head><body>${AFTER_START}\n<p>new</p>\n${AFTER_END}\n<template id="pinpoint-before">\n<p>old</p>\n</template>\n</body></html>`
  const fromOld = proposalHtml(old, { slug: 'u', title: 'V' })
  assert.ok(!fromOld.html.includes('<template id="pinpoint-before">') && !fromOld.html.includes('>old<'))
})

test('line breaks go inside opening tags only: the text is unchanged, raw text is left alone, and it is idempotent', () => {
  const src = '<div class="a"><pre>  x <b>y</b>\n z</pre><script>if (a<b) x()</script><textarea>a<b</textarea><a href="?q=<x>">l</a><!-- <c> --><br/></div>'
  const out = breakTags(src)
  assert.equal(out.replace(/<([a-zA-Z][\w:.-]*)\n/g, '<$1'), src)
  assert.match(out, /<script\n>if \(a<b\) x\(\)<\/script>/)
  assert.match(out, /<textarea\n>a<b<\/textarea>/)
  assert.match(out, /<!-- <c> -->/)
  assert.equal(breakTags(out), out)
})

test('big styles and data URLs move to res/; small ones stay inline', () => {
  const b64 = Buffer.alloc(2000, 7).toString('base64')
  const big = 'a{color:red}\n'.repeat(100) + `@font-face{src:url("data:font/woff2;base64,${b64}")}`
  const page = `<!doctype html><html><head><style>p{margin:0}</style><style media="print">${big}</style></head><body><img src="data:image/png;base64,${b64}"><img src="data:image/png;base64,AAAA"></body></html>`
  const res = new Map()
  const html = externalize(page, res)
  assert.match(html, /<style>p\{margin:0\}<\/style>/)
  const css = /<link rel="stylesheet" href="res\/([0-9a-f]{16}\.css)" media="print" data-pinpoint-res>/.exec(html)[1]
  const font = /url\("([0-9a-f]{16}\.woff2)"\)/.exec(res.get(css))[1]
  assert.deepEqual(res.get(font), Buffer.alloc(2000, 7))
  assert.match(html, /<img src="res\/[0-9a-f]{16}\.png">/)
  assert.match(html, /data:image\/png;base64,AAAA/)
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

test('propose writes a small preview: the Before and res/ beside it, and says where to edit; export makes one file again', async () => {
  const p = paths(tmp())
  mkdirSync(p.snaps, { recursive: true })
  const b64 = Buffer.alloc(3000, 1).toString('base64')
  const page = `<!doctype html><html><head><style>${'.x{color:red}\n'.repeat(200)}</style></head><body><div id="root"><nav><a href="/">Home</a></nav><main><h1>Title</h1><img src="data:image/png;base64,${b64}"><button class="save" data-pinpoint-pinned="">Save</button></main></div></body></html>`
  writeFileSync(join(p.snaps, 'pin-n1.html'), page)
  const r = await propose(p, {}, { title: 'Save: bigger', from: 'pin-n1.html' })
  const html = readFileSync(r.file, 'utf8')
  assert.ok(!html.includes('data:image') && !html.includes('.x{color:red}') && !html.includes('<template id="pinpoint-before">'))
  assert.ok(Math.max(...html.split('\n').map((l) => l.length)) < 2048, 'no long lines in the preview')
  assert.ok(existsSync(join(p.dir, 'before', 'save-bigger.html')))
  const lines = html.split('\n')
  const [a, b] = r.map.after
  assert.match(lines[a - 2], /pinpoint:after/)
  assert.match(lines[b], /\/pinpoint:after/)
  assert.equal(r.map.pinned.length, 1)
  assert.match(lines[r.map.pinned[0] - 1], /class="save" data-pinpoint-pinned/)
  assert.match(excerpt(html, { context: 1 }), new RegExp(`^\\s*${r.map.pinned[0]}\\t class="save" data-pinpoint-pinned=""`, 'm'))
  assert.match(excerpt(html, { find: 'Title', context: 0 }), /\t>Title<\/h1>/)
  assert.match(excerpt(html, { find: 'nowhere' }), /no "nowhere"/)
  const one = exportHtml(p, html)
  assert.ok(one.includes('.x{color:red}') && one.includes(`data:image/png;base64,${b64}`))
  assert.match(one, /<template id="pinpoint-before">[\s\S]*class="save"[\s\S]*<\/template>/)
  assert.ok(!/(href|src)="res\//.test(one))
  // the CLI prints the map
  const cli = execFileSync(process.execPath, [CLI, 'propose', '--title', 'Save: again', '--from', 'pin-n1.html', '--repo', p.root], { cwd: p.root, encoding: 'utf8' })
  assert.match(cli, /edit lines \d+-\d+ only/)
  assert.match(cli, /pinned element\(s\) at line \d+/)
})

test('propose --ids takes the notes and their captured page from state: nothing is retyped', async () => {
  const p = paths(tmp())
  mkdirSync(p.snaps, { recursive: true })
  writeFileSync(join(p.snaps, 'pin-n7.html'), PAGE)
  updateState(p, (s) => {
    s.notes.push({ id: 'n7', status: 'delivered', delivered: 'x', kind: 'pin', route: '#/projects', selector: '#root > button', tag: 'button', text: 'Go', note: 'make it quieter', snapshot: '.pinpoint/snaps/pin-n7.html', images: ['.pinpoint/shots/a.png'] })
    s.notes.push({ id: 'n8', status: 'delivered', kind: 'pin', note: 'and smaller' })
  })
  const r = await propose(p, {}, { title: 'Go: quieter', ids: 'n7, n8' })
  const it = readState(p).items.find((x) => x.slug === r.slug)
  assert.equal(it.route, '#/projects')
  assert.equal(it.from, '.pinpoint/snaps/pin-n7.html')
  assert.deepEqual(it.notes.map((n) => [n.id, n.note, n.status]), [['n7', 'make it quieter', undefined], ['n8', 'and smaller', undefined]])
  assert.deepEqual(it.notes[0].images, ['.pinpoint/shots/a.png'])
  await assert.rejects(propose(p, {}, { title: 'x', ids: 'n9' }), /no note "n9"/)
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
    assert.match(ws, /window\.__LM = \{"token":"[0-9a-f]{32}","app":"demo","source":"build","fileExt":\["pdf","txt",/)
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

test('cli: reply, done and discard end a turn in one command: the message is shown, then --wait waits for notes', () => {
  const root = tmp()
  execFileSync('git', ['init', '-q'], { cwd: root })
  const p = paths(root)
  mkdirSync(p.dir, { recursive: true })
  writeFileSync(p.config, JSON.stringify({ name: 'demo', source: 'build' }))
  writeState(p, { items: [{ slug: 'a', title: 'A', status: 'approved' }, { slug: 'b', title: 'B', status: 'pending', ready: false }, { slug: 'c', title: 'C', status: 'pending', variants: [{ id: 'a' }, { id: 'b' }] }], messages: [], notes: [{ id: 'n1', status: 'sent', kind: 'pin', note: 'next one' }] })
  const run = (...a) => execFileSync(process.execPath, [CLI, ...a], { cwd: root, encoding: 'utf8' })
  // --wait never swallows the reply's text
  const out = run('reply', '--wait', 'Preview', 'ready', '--timeout', '5')
  assert.match(out, /shown in the workspace \(ready: b\)/)
  assert.match(out, /note: next one/)
  assert.equal(readState(p).messages[0].text, 'Preview ready')
  assert.match(run('done', 'a', 'Changed src/x.tsx', '--wait', '--timeout', '0'), /a: implemented; shown[\s\S]*nothing sent yet/)
  assert.ok(readState(p).items[0].archived)
  assert.match(run('discard', 'c', 'Dropped B', '--variant', 'b'), /variant b discarded/)
  run('discard', 'b', 'Dropped')
  const s = readState(p)
  assert.deepEqual([s.items[1].status, s.items[2].status], ['discarded', 'pending'])
  assert.deepEqual(s.messages.map((m) => m.text), ['Preview ready', 'Changed src/x.tsx', 'Dropped B', 'Dropped'])
  assert.throws(() => run('done', 'a'), /done <slug> <text>/)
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

test('every preview keeps one number, and no number is given twice, even after a preview is removed', () => {
  const p = paths(mkdtempSync(join(tmpdir(), 'pinpoint-')))
  // a state from before numbering: its previews are numbered in list order
  writeState(p, { items: [{ slug: 'a', status: 'pending' }, { slug: 'b', status: 'implemented' }] })
  assert.deepEqual(readState(p).items.map((x) => x.n), [1, 2])
  updateState(p, (s) => { upsertItem(s, { slug: 'c', title: 'C' }) })
  updateState(p, (s) => { upsertItem(s, { slug: 'a', title: 'A again', n: 99 }) }) // an update keeps its number
  updateState(p, (s) => { s.items = s.items.filter((x) => x.slug !== 'c') })
  updateState(p, (s) => { upsertItem(s, { slug: 'd', title: 'D' }) })
  const n = Object.fromEntries(readState(p).items.map((x) => [x.slug, x.n]))
  assert.deepEqual(n, { a: 1, b: 2, d: 4 }) // 3 went to c and is not reused
})

test('server: a message keeps PDFs and text files (checked by content), refuses the rest by name, and serves them inertly', async () => {
  const { p, server, base, post } = await serve()
  const data = (buf, type = 'application/octet-stream') => `data:${type};base64,${Buffer.from(buf).toString('base64')}`
  try {
    const r = await post('notes', { kind: 'message', note: 'see the guide and the log', files: [
      { name: 'Brand Guide.pdf', dataUrl: data('%PDF-1.7 tiny', 'application/pdf') },
      { name: 'errors.log', dataUrl: data('12:00 owners timed out\n') },
      { name: 'page.html', dataUrl: data('<script>alert(1)</script>', 'text/html') },
      { name: 'tool.exe', dataUrl: data('MZ') },
      { name: 'fake.pdf', dataUrl: data('not a pdf') },
      { name: 'binary.txt', dataUrl: data(Buffer.from([0x41, 0, 0x42])) },
      { name: 'empty.md', dataUrl: data('') },
    ] })
    assert.equal(r.status, 200)
    const note = await r.json()
    assert.deepEqual(note.files.map((f) => [f.name, f.type]), [['Brand Guide.pdf', 'pdf'], ['errors.log', 'log'], ['page.html', 'html']])
    assert.deepEqual(note.refused.map((x) => x.split(':')[0]), ['tool.exe', 'fake.pdf', 'binary.txt'])
    for (const f of note.files) assert.ok(existsSync(join(p.root, f.path)), f.path)
    assert.ok(!('refused' in readState(p).notes[0]), 'refusals are told to the person, not stored')
    // an HTML file is shown as text, never run on the workspace's origin
    const html = await fetch(base + '/__pinpoint/files/' + note.files[2].path.split('/').pop())
    assert.equal(html.headers.get('content-type'), 'text/plain; charset=utf-8')
    assert.equal(html.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(html.headers.get('content-security-policy'), 'sandbox')
    assert.equal((await fetch(base + '/__pinpoint/files/..%2fstate.json')).status, 404)
    // files only ride on a message, and a message with nothing in it is refused
    const pin = await (await post('notes', { kind: 'pin', note: 'x', tag: 'p', files: [{ name: 'a.txt', dataUrl: data('hi') }] })).json()
    assert.equal(pin.files, undefined)
    assert.equal((await post('notes', { kind: 'message', note: '', files: [{ name: 'tool.exe', dataUrl: data('MZ') }] })).status, 400)
  } finally {
    server.close()
  }
})

test('wait: a MESSAGE lists its files as paths (never their text) and points at message.md', () => {
  const root = tmp()
  execFileSync('git', ['init', '-q'], { cwd: root })
  const p = paths(root)
  mkdirSync(p.dir, { recursive: true })
  writeFileSync(p.config, JSON.stringify({ name: 'demo', source: 'build' }))
  writeState(p, { items: [], messages: [], notes: [
    { id: 'n1', status: 'sent', kind: 'message', note: 'use the guide colours', files: [{ path: '.pinpoint/files/n1-1-brand-guide.pdf', name: 'Brand Guide.pdf', type: 'pdf', size: 2400000 }, { path: '.pinpoint/files/n1-2-errors.log', name: 'errors.log', type: 'log', size: 154 }] },
    { id: 'n2', status: 'sent', kind: 'message', note: 'thanks' },
  ] })
  const out = execFileSync(process.execPath, [CLI, 'wait', '--timeout', '0'], { cwd: root, encoding: 'utf8' })
  assert.match(out, /MESSAGE   \(id n1\)/)
  assert.match(out, /file: \.pinpoint\/files\/n1-1-brand-guide\.pdf \(pdf, 2\.3 MB, "Brand Guide\.pdf"\)/)
  assert.match(out, /file: \.pinpoint\/files\/n1-2-errors\.log \(log, 154 B\)/)
  assert.match(out, /how to handle a MESSAGE with files or the page: read .*message\.md/)
  assert.ok(out.length <= 900, `two messages printed ${out.length} characters`)
  // a plain message brings no reference file
  writeState(p, { items: [], messages: [], notes: [{ id: 'n3', status: 'sent', kind: 'message', note: 'hi' }] })
  assert.ok(!execFileSync(process.execPath, [CLI, 'wait', '--timeout', '0'], { cwd: root, encoding: 'utf8' }).includes('how to handle'))
})

test('propose --ids: a message sent with the page becomes a preview of that page', async () => {
  const p = paths(tmp())
  mkdirSync(p.snaps, { recursive: true })
  writeFileSync(join(p.snaps, 'pin-n1.html'), '<!doctype html><html><head><title>t</title></head><body><main><h1>Projects</h1></main></body></html>')
  writeState(p, { items: [], messages: [], notes: [{ id: 'n1', status: 'sent', kind: 'message', note: 'make the heading bigger', route: '#/projects', snapshot: '.pinpoint/snaps/pin-n1.html' }] })
  const r = await propose(p, {}, { title: 'Projects: bigger heading', ids: 'n1' })
  assert.ok(existsSync(r.file))
  assert.equal(readState(p).items[0].notes[0].id, 'n1')
})

test('server: UTF-16 text (PowerShell `>`) is kept as UTF-8, a PDF opens unsandboxed, a removed note takes its files, too much is a 413', async () => {
  const { p, server, base, post } = await serve()
  const b64 = (buf) => 'data:;base64,' + Buffer.from(buf).toString('base64')
  try {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('ERROR timed out\n', 'utf16le')])
    const note = await (await post('notes', { kind: 'message', note: 'logs', files: [{ name: 'build.log', dataUrl: b64(utf16) }, { name: 'g.pdf', dataUrl: b64('%PDF-1.7 x') }] })).json()
    assert.equal(readFileSync(join(p.root, note.files[0].path), 'utf8'), 'ERROR timed out\n')
    const pdf = await fetch(base + '/__pinpoint/files/' + note.files[1].path.split('/').pop())
    assert.equal(pdf.headers.get('content-type'), 'application/pdf')
    assert.equal(pdf.headers.get('content-security-policy'), null)
    assert.equal((await fetch(base + '/__pinpoint/api/notes/' + note.id, { method: 'DELETE', headers: { 'x-pinpoint': /"token":"([0-9a-f]+)"/.exec(await (await fetch(base + '/__pinpoint/')).text())[1], origin: base } })).status, 200)
    for (const f of note.files) assert.ok(!existsSync(join(p.root, f.path)), `${f.path} is left behind`)
    const big = await post('notes', { kind: 'message', note: 'x'.repeat(81 * 1024 * 1024) })
    assert.equal(big.status, 413)
  } finally {
    server.close()
  }
})

// ---- Disconnect: the workspace ends the session ----
const closed = (server) => new Promise((r) => (server.listening ? server.once('close', r) : r()))
const answers = (port) => fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false)
async function freePort() {
  const { createServer } = await import('node:net')
  const s = createServer()
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  const port = s.address().port
  await new Promise((r) => s.close(r))
  return port
}

test('Disconnect: only the workspace can stop the session; it closes the server, and wait reports SESSION ENDED', async () => {
  const { p, server, post } = await serve()
  execFileSync('git', ['init', '-q'], { cwd: p.root })
  writeFileSync(p.config, JSON.stringify({ name: 'demo', source: 'build' }))
  try {
    assert.equal((await post('stop', {}, {})).status, 403)
    assert.ok(server.listening)
    const r = await post('stop', {})
    assert.deepEqual(Object.keys(await r.json()).sort(), ['at', 'stoppedApp'])
    await closed(server)
    assert.equal(readState(p).ended.stoppedApp, false)
    const out = execFileSync(process.execPath, [CLI, 'wait', '--timeout', '5'], { cwd: p.root, encoding: 'utf8' })
    assert.match(out, /^SESSION ENDED: the person disconnected in the workspace; Pinpoint stopped\./)
    assert.match(out, /Stop the loop/)
  } finally {
    server.close()
  }
  // the next session starts clean
  const again = await startServer(p, { name: 'demo', source: 'build' }, { port: 0 })
  try { assert.equal(readState(p).ended, undefined) } finally { again.close() }
})

test('Disconnect stops the dev server Pinpoint started, and leaves one that was already running', async () => {
  const port = await freePort()
  const p = paths(tmp())
  const cmd = `"${process.execPath}" -e "require('http').createServer((q,s)=>s.end('ok')).listen(${port},'127.0.0.1')"`
  const server = await startServer(p, { name: 'demo', source: 'dev', dev: { url: `http://127.0.0.1:${port}`, cmd } }, { port: 0 })
  const base = `http://127.0.0.1:${server.address().port}`
  const token = /"token":"([0-9a-f]+)"/.exec(await (await fetch(base + '/__pinpoint/')).text())[1]
  const stop = () => fetch(base + '/__pinpoint/api/stop', { method: 'POST', headers: { 'x-pinpoint': token, origin: base } })
  try {
    for (let i = 0; i < 50 && !(await answers(port)); i++) await new Promise((r) => setTimeout(r, 200))
    const st = await (await fetch(base + '/__pinpoint/api/state')).json()
    assert.equal(st.startedApp, true)
    assert.equal(st.devUp, true)
    assert.equal((await (await stop()).json()).stoppedApp, true)
    await closed(server)
    assert.equal(await answers(port), false)
  } finally {
    server.close()
  }
  // already running before Pinpoint: not Pinpoint's to stop
  const { createServer } = await import('node:http')
  const dev = createServer((q, s) => s.end('ok'))
  await new Promise((r) => dev.listen(port, '127.0.0.1', r))
  const server2 = await startServer(p, { name: 'demo', source: 'dev', dev: { url: `http://127.0.0.1:${port}`, cmd } }, { port: 0 })
  const base2 = `http://127.0.0.1:${server2.address().port}`
  const token2 = /"token":"([0-9a-f]+)"/.exec(await (await fetch(base2 + '/__pinpoint/')).text())[1]
  try {
    assert.equal((await (await fetch(base2 + '/__pinpoint/api/state')).json()).startedApp, false)
    const r = await fetch(base2 + '/__pinpoint/api/stop', { method: 'POST', headers: { 'x-pinpoint': token2, origin: base2 } })
    assert.equal((await r.json()).stoppedApp, false)
    await closed(server2)
    assert.equal(await answers(port), true)
  } finally {
    server2.close()
    dev.close()
  }
})
