// The Pinpoint server, one per repo on its own port:
//   /                      the app (.pinpoint/app/, the build), with an index.html fallback so path routers work
//   /__pinpoint/           the workspace: the app in a frame + Point mode + notes, previews and archive in one view
//   /__pinpoint/api/...    state, live events, notes (pins with the page as it was), screenshots, send
//   /__pinpoint/p/<f>      a proposal (.pinpoint/<slug>.html); /__pinpoint/snaps/<f> a captured page
// The app and the workspace share one origin, so the workspace reaches into the app's frame directly: nothing is
// injected into the app. Writes need the per-run token the workspace page carries and a same-origin request.
import { createHash, randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { createReadStream, existsSync, openSync, readFileSync, readdirSync, statSync, watch, writeFileSync } from 'node:fs'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDir, readState, updateState } from './core.mjs'

export const DEFAULT_PORT = 47390
const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates')

/** A port of its own for each repo (47300-47899), saved in config.serve.port. */
export function portFor(root) {
  const h = createHash('sha1').update(normalize(root).toLowerCase()).digest()
  return 47300 + (h.readUInt16BE(0) % 600)
}
export function servePort(cfg) {
  return Number(cfg?.serve?.port) || DEFAULT_PORT
}
export function serveOrigin(cfg) {
  return `http://127.0.0.1:${servePort(cfg)}`
}
/** What /__pinpoint/id answers: which repo this server is for, without telling a web page the path. */
export function serverId(root) {
  return 'pinpoint ' + createHash('sha1').update(normalize(root).toLowerCase()).digest('hex').slice(0, 12)
}
/** 'mine' = serving this repo; 'other' = the port is taken by something else; false = free. */
export async function isServing(cfg, root) {
  try {
    const r = await fetch(serveOrigin(cfg) + '/__pinpoint/id', { signal: AbortSignal.timeout(800) })
    if (!r.ok) return 'other'
    return !root || (await r.text()) === serverId(root) ? 'mine' : 'other'
  } catch {
    return false
  }
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
}
const MAX_BODY = 80 * 1024 * 1024
const newId = (prefix) => prefix + new Date().toISOString().replace(/\D/g, '').slice(2, 14) + randomBytes(2).toString('hex')
const safeName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80)

/** What a frame gets instead of the app (no build yet) or the workspace (never nested). */
function waiting(res, text, retry = false) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end('<!doctype html><meta charset="utf-8"><title>Pinpoint</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:#0f1117;color:#aab0c2;font:14px system-ui,sans-serif">' +
    '<p>' + text.replace(/[<&]/g, '') + '</p>' + (retry ? '<script>setTimeout(() => location.reload(), 2000)</script>' : '') + '</body>')
}

function sendFile(res, file, extra = {}) {
  res.writeHead(200, { 'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', ...extra })
  createReadStream(file).pipe(res)
}
function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY) { reject(new Error('too large')); req.destroy() } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
/** A file under dir, or null if the path tries to leave it. */
function inside(dir, rel) {
  const base = normalize(dir + sep)
  const f = normalize(join(dir, rel))
  return f.startsWith(base) ? f : null
}

// what a note may carry (never the captured page itself: that goes to a file)
const NOTE_FIELDS = ['kind', 'page', 'route', 'selector', 'tag', 'text', 'html', 'rect', 'viewport', 'note', 'slug', 'action', 'title', 'where']
function pick(body) {
  const o = {}
  for (const k of NOTE_FIELDS) if (body[k] !== undefined) o[k] = body[k]
  if (o.html) o.html = String(o.html).slice(0, 400)
  // an area's elements: only their selector, tag and text, a dozen at most
  if (Array.isArray(body.elements)) o.elements = body.elements.slice(0, 12).map((e) => ({ selector: String(e?.selector || '').slice(0, 300), tag: String(e?.tag || '').slice(0, 20), text: String(e?.text || '').slice(0, 80) }))
  if (o.note) o.note = String(o.note).slice(0, 4000)
  return o
}

/**
 * What the workspace shows as the app. The person picks one of two views:
 *   Browser: the app in the browser, clickable: the dev server (proxied, live reload) when there is one, else the
 *            build in .pinpoint/app/ (modes 'dev' and 'build'; Pinpoint picks)
 *   Desktop: snapshots of the running desktop app's window, with its real data (mode 'desktop')
 */
export const browserMode = (cfg) => (cfg.dev?.url ? 'dev' : 'build')
export function appMode(cfg, wanted) {
  if (wanted === 'browser') wanted = browserMode(cfg)
  const mode = wanted || (cfg.source === 'snapshot' && cfg.snapshot?.cdpPort ? 'desktop' : cfg.source === 'build' || cfg.source === 'dev' ? browserMode(cfg) : 'build')
  if (mode === 'desktop' && !cfg.snapshot?.cdpPort) throw new Error('config.json has no snapshot.cdpPort (the debugging port of the desktop app)')
  if (mode === 'dev' && !cfg.dev?.url) throw new Error('config.json has no dev.url (the running dev server, e.g. http://localhost:5173)')
  return mode
}

/** Passes a request to the dev server. Its frame-blocking headers are dropped: the workspace shows it in a frame. */
function proxyHttp(req, res, target, onDown) {
  const t = new URL(target)
  const headers = { ...req.headers, host: t.host }
  const up = httpRequest({ hostname: t.hostname, port: t.port || 80, path: req.url, method: req.method, headers }, (r) => {
    const h = { ...r.headers }
    delete h['x-frame-options']
    if (h['content-security-policy']) h['content-security-policy'] = String(h['content-security-policy']).replace(/frame-ancestors[^;]*;?/gi, '')
    if (h.location && String(h.location).startsWith(t.origin)) h.location = String(h.location).slice(t.origin.length) || '/'
    res.writeHead(r.statusCode || 502, h)
    r.pipe(res)
  })
  up.on('error', () => { if (!res.headersSent) onDown(); else res.destroy() })
  req.pipe(up)
}

/** Passes a WebSocket (the dev server's hot reload) through, byte for byte. */
function proxyUpgrade(req, socket, head, target) {
  const t = new URL(target)
  const up = netConnect(Number(t.port) || 80, t.hostname, () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i]
      lines.push(`${k}: ${k.toLowerCase() === 'host' ? t.host : req.rawHeaders[i + 1]}`)
    }
    up.write(lines.join('\r\n') + '\r\n\r\n')
    if (head?.length) up.write(head)
    up.pipe(socket)
    socket.pipe(up)
  })
  up.on('error', () => socket.destroy())
  socket.on('error', () => up.destroy())
}

/** Is something answering at the dev server's address? */
export const devUp = (cfg) => fetch(cfg.dev.url, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false)

export function startServer(p, cfg, { port = servePort(cfg), mode: wanted, startDev = true } = {}) {
  let mode = appMode(cfg, wanted)
  // the dev server this server started (when none was running), stopped with it; its output goes to .pinpoint/dev.log
  let devChild = null
  async function ensureDev() {
    if (!startDev || devChild || !cfg.dev?.cmd || (await devUp(cfg))) return
    const log = openSync(join(ensureDir(p.dir), 'dev.log'), 'a')
    devChild = spawn(cfg.dev.cmd, { cwd: join(p.root, cfg.dev.cwd || '.'), shell: true, stdio: ['ignore', log, log], windowsHide: true })
    devChild.on('exit', () => { devChild = null })
  }
  function stopDev() {
    if (!devChild) return
    if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(devChild.pid)], { stdio: 'ignore' })
    else devChild.kill()
    devChild = null
  }
  if (mode === 'dev') ensureDev()
  process.once('exit', stopDev)
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { stopDev(); process.exit(0) })
  const token = randomBytes(16).toString('hex')
  const origins = () => { const n = server.address().port; return [`http://127.0.0.1:${n}`, `http://localhost:${n}`] }
  const clients = new Set()
  const broadcast = (event, data) => { for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) }

  // live updates: state.json and proposal files change → the workspace refreshes what it shows; a rebuild reloads the app
  ensureDir(p.dir)
  let timer = null
  const changed = new Set()
  // a build lands whole (see build.mjs) and then writes built.json: that is the one signal to reload the app
  let appTimer = null
  const watcher = watch(p.dir, (_e, name) => {
    if (!name || /\.tmp$|^app(\.next|\.old)?$/.test(name)) return
    if (name === 'built.json') { clearTimeout(appTimer); appTimer = setTimeout(() => broadcast('rebuilt', {}), 200); return }
    changed.add(String(name))
    clearTimeout(timer)
    timer = setTimeout(() => { broadcast('change', { files: [...changed] }); changed.clear() }, 120)
  })

  const workspace = () => readFileSync(join(TEMPLATES, 'workspace.html'), 'utf8')
    .replace('/*PINPOINT_BOOT*/', () => `window.__LM = ${JSON.stringify({ token, app: cfg.name || '', source: cfg.source || 'build' }).replace(/</g, '\\u003c')};`)

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x')
      const path = decodeURIComponent(url.pathname)
      const write = req.method !== 'GET' && req.method !== 'HEAD'
      if (path === '/__pinpoint' ) { res.writeHead(302, { Location: '/__pinpoint/' }); return res.end() }
      // the workspace is never shown inside a frame (it would show itself, with the app inside, again)
      const framed = /^i?frame$/.test(String(req.headers['sec-fetch-dest'] || ''))
      if (framed && (path === '/__pinpoint/' || path === '/__pinpoint/index.html')) return waiting(res, 'This is the Pinpoint workspace: open it in its own tab.')
      if (path.startsWith('/__pinpoint/')) {
        if (write) {
          const o = req.headers.origin
          if ((o && !origins().includes(o)) || req.headers['x-pinpoint'] !== token) return json(res, 403, { error: 'not from the workspace' })
        }
        return await api(path.slice('/__pinpoint'.length), req, res)
      }
      // the app: the dev server, passed through as it is (its own API calls included)
      if (mode === 'dev') {
        return proxyHttp(req, res, cfg.dev.url, () => {
          if (framed) return waiting(res, `The dev server is not running at ${cfg.dev.url}. This reloads when it is up.`, true)
          json(res, 502, { error: `the dev server is not running at ${cfg.dev.url}` })
        })
      }
      if (write) return json(res, 405, { error: 'read only' })
      // the app: the build
      if (!existsSync(join(p.app, 'index.html'))) {
        if (framed) return waiting(res, 'No build of the app yet. This reloads when it lands.', true)
        res.writeHead(302, { Location: '/__pinpoint/' }); return res.end()
      }
      let f = inside(p.app, path)
      if (f && existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html')
      if (f && existsSync(f)) return sendFile(res, f)
      if (!extname(path)) return sendFile(res, join(p.app, 'index.html')) // a path router's URL
      res.writeHead(404); res.end('not found')
    } catch (e) {
      json(res, 500, { error: String(e?.message || e) })
    }
  })

  async function api(path, req, res) {
    if (path === '/id') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(serverId(p.root)) }
    if (path === '/' || path === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(workspace()) }
    if (path === '/capture.js') return sendFile(res, join(TEMPLATES, 'capture.js'))
    for (const [prefix, dir, onlyHtml] of [['/p/', p.dir, true], ['/snaps/', p.snaps, false], ['/shots/', p.shots, false]]) {
      if (!path.startsWith(prefix)) continue
      const f = inside(dir, path.slice(prefix.length))
      if (f && (!onlyHtml || f.endsWith('.html')) && existsSync(f) && statSync(f).isFile()) return sendFile(res, f)
      res.writeHead(404); return res.end('not found')
    }
    if (path === '/api/state' && req.method === 'GET') {
      // snapshots (not pin captures), newest first: what the stage shows when there is no build
      const snaps = existsSync(p.snaps) ? readdirSync(p.snaps).filter((f) => /^snap-.*\.html$/.test(f)).map((f) => [f, statSync(join(p.snaps, f)).mtimeMs]).sort((a, b) => b[1] - a[1]).map((x) => x[0]) : []
      const snapTime = snaps.length ? new Date(statSync(join(p.snaps, snaps[0])).mtimeMs).toISOString() : null
      return json(res, 200, { ...readState(p), source: cfg.source, mode, view: mode === 'desktop' ? 'desktop' : 'browser', canDesktop: !!cfg.snapshot?.cdpPort, desktop: cfg.snapshot?.cdpPort ? { port: cfg.snapshot.cdpPort, start: cfg.snapshot.start || null } : null, hasBuild: mode === 'dev' || (mode === 'build' && existsSync(join(p.app, 'index.html'))), snaps, snapTime })
    }
    if (path === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
      res.write('event: hello\ndata: {}\n\n')
      clients.add(res)
      const ping = setInterval(() => res.write(': ping\n\n'), 25000)
      req.on('close', () => { clearInterval(ping); clients.delete(res) })
      return
    }
    // a note: a pin (with the page as it was), an answer on a preview, or a plain message
    if (path === '/api/notes' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req))
      const id = newId('n')
      let snapshot = null
      if (typeof body.capture === 'string' && /^<!doctype html>/i.test(body.capture.trimStart())) {
        ensureDir(p.snaps)
        snapshot = `pin-${id}.html`
        writeFileSync(join(p.snaps, snapshot), body.capture)
      }
      const note = { id, status: 'queued', created: new Date().toISOString(), ...pick(body), ...(snapshot ? { snapshot: `.pinpoint/snaps/${snapshot}` } : {}) }
      updateState(p, (s) => {
        // one queued answer per preview: a changed mind replaces it
        if (note.kind === 'action') s.notes = s.notes.filter((n) => !(n.status === 'queued' && n.kind === 'action' && n.slug === note.slug))
        s.notes.push(note)
      })
      return json(res, 200, note)
    }
    const m = /^\/api\/notes\/([a-z0-9]+)$/.exec(path)
    if (m && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const body = req.method === 'PATCH' ? JSON.parse(await readBody(req)) : null
      const out = updateState(p, (s) => {
        const i = s.notes.findIndex((n) => n.id === m[1])
        if (i === -1 || s.notes[i].status !== 'queued') return null
        if (req.method === 'DELETE') return s.notes.splice(i, 1)[0]
        s.notes[i] = { ...s.notes[i], note: String(body.note ?? s.notes[i].note).slice(0, 4000) }
        return s.notes[i]
      })
      return out ? json(res, 200, out) : json(res, 404, { error: 'not a queued note' })
    }
    // screenshots: saved as files, the note carries only their paths
    if (path === '/api/shots' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req))
      const id = newId('s')
      const images = []
      for (const [i, img] of (Array.isArray(body.images) ? body.images : []).slice(0, 6).entries()) {
        const mm = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(img.dataUrl || ''))
        if (!mm) continue
        const name = `${id}-${i + 1}-${safeName(img.name) || 'shot'}.${mm[1] === 'jpeg' ? 'jpg' : mm[1]}`
        writeFileSync(join(ensureDir(p.shots), name), Buffer.from(mm[2], 'base64'))
        images.push(`.pinpoint/shots/${name}`)
      }
      const note = { id, status: 'queued', created: new Date().toISOString(), kind: 'shot', note: String(body.note || '').slice(0, 4000), where: String(body.where || '').slice(0, 200), images }
      updateState(p, (s) => { s.notes.push(note) })
      return json(res, 200, note)
    }
    // the workspace's Browser / Desktop switch
    if (path === '/api/mode' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req))
      if (!['browser', 'desktop', 'dev', 'build'].includes(body.mode)) return json(res, 400, { error: 'mode is browser or desktop' })
      if (body.mode === 'dev' && !cfg.dev?.url) return json(res, 400, { error: 'config.json has no dev.url' })
      if (body.mode === 'desktop' && !cfg.snapshot?.cdpPort) return json(res, 400, { error: 'config.json has no snapshot.cdpPort' })
      mode = body.mode === 'browser' ? browserMode(cfg) : body.mode
      if (mode === 'dev') await ensureDev()
      broadcast('mode', { mode })
      return json(res, 200, { mode })
    }
    // a new snapshot of the running desktop window (only by attaching to it: never a browser tab, which has mock data)
    if (path === '/api/snapshot' && req.method === 'POST') {
      const port = cfg.snapshot?.cdpPort
      if (!port) return json(res, 400, { error: 'config.json has no snapshot.cdpPort' })
      const up = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false)
      if (!up) return json(res, 409, { error: 'The desktop app is not reachable', notRunning: true })
      const { snapshot } = await import('./snapshot.mjs')
      const file = await snapshot(p, cfg, 'current', { live: true, out: 'snap-window.html' })
      return json(res, 200, { file: file.split(/[\\/]/).pop() })
    }
    if (path === '/api/send' && req.method === 'POST') {
      const batch = newId('b')
      const sent = updateState(p, (s) => {
        const q = s.notes.filter((n) => n.status === 'queued')
        for (const n of q) { n.status = 'sent'; n.batch = batch; n.sent = new Date().toISOString() }
        return q.length
      })
      return json(res, 200, { batch, sent })
    }
    res.writeHead(404); res.end('not found')
  }

  // the dev server's hot reload connects back to this origin
  server.on('upgrade', (req, socket, head) => {
    if (mode !== 'dev' || String(req.url).startsWith('/__pinpoint')) return socket.destroy()
    proxyUpgrade(req, socket, head, cfg.dev.url)
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.on('close', () => { stopDev(); watcher.close(); clearTimeout(appTimer); clearTimeout(timer); for (const c of clients) c.end() })
      resolve(server)
    })
  })
}
