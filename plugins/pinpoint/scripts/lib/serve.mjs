// The Pinpoint server, one per repo on its own port:
//   /                      the app (.pinpoint/app/, the build), with an index.html fallback so path routers work
//   /__pinpoint/           the workspace: the app in a frame + Point mode + notes, previews and archive in one view
//   /__pinpoint/api/...    state, live events, notes (pins with the page as it was), screenshots, send
//   /__pinpoint/p/<f>      a proposal (.pinpoint/<slug>.html); /__pinpoint/snaps/<f> a captured page
// The app and the workspace share one origin, so the workspace reaches into the app's frame directly: nothing is
// injected into the app. Writes need the per-run token the workspace page carries and a same-origin request.
import { isUtf8 } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect as tlsConnect } from 'node:tls'
import { connect as netConnect } from 'node:net'
import { createReadStream, existsSync, openSync, readFileSync, readdirSync, rmSync, statSync, watch, writeFileSync } from 'node:fs'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { discardPreview, ensureDir, isShelved, readState, updateState, writeConfig } from './core.mjs'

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
      if (size > MAX_BODY) {
        // answer 413 instead of dropping the socket, so the workspace can say why; the rest of the body is drained
        if (!chunks.over) { chunks.over = true; chunks.length = 0; reject(Object.assign(new Error('too much at once: over 80 MB'), { status: 413 })) }
      } else chunks.push(c)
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
  // variants: how many the person asked for (2 to 4), or which one a note or an answer is about
  const n = Number(body.variants)
  if (Number.isInteger(n) && n >= 2 && n <= 4) o.variants = n
  if (/^[a-d]$/.test(String(body.variant || ''))) o.variant = String(body.variant)
  if (o.variant && body.label) o.label = String(body.label).slice(0, 40)
  return o
}

/**
 * What the workspace shows as the app: the dev server (proxied, live reload) when there is one, else the build in
 * .pinpoint/app/. Pages from anywhere else (a URL, a debugging port) come in through Connect.
 */
export function appMode(cfg, wanted) {
  const mode = wanted || (cfg.dev?.url ? 'dev' : 'build')
  if (mode === 'dev' && !cfg.dev?.url) throw new Error('config.json has no dev.url (the running dev server, e.g. http://localhost:5173)')
  return mode
}

// a local dev server on https usually has a self-signed certificate: accepted there, never for a remote host
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|::1|[^.]+\.localhost|[^.]+\.test)$/i
const tlsOpts = (t) => (t.protocol === 'https:' ? { servername: t.hostname.replace(/^\[|\]$/g, ''), rejectUnauthorized: !LOCAL.test(t.hostname) } : {})
const portOf = (t) => Number(t.port) || (t.protocol === 'https:' ? 443 : 80)

/** Passes a request to the dev server. Its frame-blocking headers are dropped: the workspace shows it in a frame.
 * onPage hears how each page load (not its files) went, so the workspace can say when the app did not load here. */
function proxyHttp(req, res, target, onDown, onPage) {
  const t = new URL(target)
  const headers = { ...req.headers, host: t.host }
  // the app's own requests name this server as their origin; the dev server may check it
  if (headers.origin) headers.origin = t.origin
  if (headers.referer) headers.referer = t.origin + new URL(headers.referer, t.origin).pathname
  const page = /^(i?frame|document)$/.test(String(req.headers['sec-fetch-dest'] || ''))
  const send = t.protocol === 'https:' ? httpsRequest : httpRequest
  const up = send({ hostname: t.hostname.replace(/^\[|\]$/g, ''), port: portOf(t), path: req.url, method: req.method, headers, ...tlsOpts(t) }, (r) => {
    const h = { ...r.headers }
    delete h['x-frame-options']
    if (h['content-security-policy']) h['content-security-policy'] = String(h['content-security-policy']).replace(/frame-ancestors[^;]*;?/gi, '')
    let away = null
    if (h.location) {
      const loc = new URL(String(h.location), t.origin)
      if (loc.origin === t.origin) h.location = loc.pathname + loc.search + loc.hash
      else away = loc.host
    }
    // this server is plain http on 127.0.0.1: cookies for an https site or another domain would be dropped
    if (t.protocol === 'https:' && h['set-cookie']) h['set-cookie'] = [].concat(h['set-cookie']).map((c) => c.replace(/;\s*secure/gi, '').replace(/;\s*domain=[^;]*/gi, '').replace(/;\s*samesite=none/gi, '; SameSite=Lax'))
    if (page && onPage) {
      const code = r.statusCode || 502
      onPage(away ? { kind: 'redirect', detail: `The app sent you to ${away} (a sign-in page?), which cannot be shown through Pinpoint.` }
        : code >= 400 ? { kind: 'status', detail: `The app answered ${code} for ${req.url.slice(0, 120)}.` } : code < 300 ? null : undefined)
    }
    res.writeHead(r.statusCode || 502, h)
    r.pipe(res)
  })
  up.on('error', (e) => {
    if (res.headersSent) return res.destroy()
    if (page && onPage && /CERT|SSL|TLS/i.test(String(e?.code || e?.message))) {
      onPage({ kind: 'tls', detail: `${t.host}'s certificate was refused: ${e.code || e.message}.` })
      return res.writeHead(502).end()
    }
    onDown()
  })
  req.pipe(up)
}

/** Passes a WebSocket (the dev server's hot reload) through, byte for byte. */
function proxyUpgrade(req, socket, head, target) {
  const t = new URL(target)
  const open = t.protocol === 'https:' ? (cb) => tlsConnect({ port: portOf(t), host: t.hostname.replace(/^\[|\]$/g, ''), ...tlsOpts(t) }, cb) : (cb) => netConnect(portOf(t), t.hostname.replace(/^\[|\]$/g, ''), cb)
  const up = open(() => {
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
// (a connection is enough: an https dev server's certificate or a 404 at / still means it is running)
export const devUp = (cfg) => new Promise((resolve) => {
  const t = new URL(cfg.dev.url)
  const s = netConnect(portOf(t), t.hostname.replace(/^\[|\]$/g, ''))
  const done = (up) => { s.destroy(); resolve(up) }
  s.setTimeout(1500, () => done(false))
  s.once('connect', () => done(true))
  s.once('error', () => done(false))
})

/** Where Capture looks by default: the last URL and debugging port used (an old snapshot.cdpPort counts as one). */
export const captureDefaults = (cfg) => ({ url: cfg.capture?.url || null, port: cfg.capture?.port || cfg.snapshot?.cdpPort || null })
const CAPTURES_KEPT = 12
const NOTE_IMAGES = 4

/** Images sent as data URLs (png, jpeg, webp, gif), saved in .pinpoint/shots/; the note keeps only their paths. */
function saveImagesIn(p, id, list, max = 6) {
  const out = []
  for (const [i, img] of (Array.isArray(list) ? list : []).slice(0, max).entries()) {
    const mm = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(img?.dataUrl || ''))
    if (!mm) continue
    const name = `${id}-${i + 1}-${safeName(img.name) || 'shot'}.${mm[1] === 'jpeg' ? 'jpg' : mm[1]}`
    writeFileSync(join(ensureDir(p.shots), name), Buffer.from(mm[2], 'base64'))
    out.push(`.pinpoint/shots/${name}`)
  }
  return out
}

// files on a message: a PDF or a text file (code, logs, data, docs), 10 MB each, 6 at most. The workspace gets this list.
export const FILE_EXT = new Set('pdf txt md markdown json jsonc csv tsv log html htm css scss less svg xml yaml yml toml ini js mjs cjs ts mts cts jsx tsx vue svelte astro py rb go rs java kt swift c h cc cpp hpp cs php sh ps1 sql graphql prisma diff patch'.split(' '))
export const FILE_MAX = 10 * 1024 * 1024
const NOTE_FILES = 6
/**
 * Files sent as data URLs, checked by what they hold and not by their name (a PDF starts with %PDF-, anything else
 * must be UTF-8 text with no NUL byte), saved in .pinpoint/files/. The note keeps each one's path, name, type and size;
 * refused files are reported back by name with the reason.
 */
function saveFilesIn(p, id, list) {
  const saved = [], refused = []
  for (const [i, f] of (Array.isArray(list) ? list : []).slice(0, NOTE_FILES).entries()) {
    const name = String(f?.name || '').slice(0, 120)
    const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] || '').toLowerCase()
    const mm = /^data:[^;,]*(?:;[^;,]*)*;base64,([A-Za-z0-9+/=]*)$/.exec(String(f?.dataUrl || ''))
    if (!FILE_EXT.has(ext)) { refused.push(`${name || 'a file'}: not a PDF or text file`); continue }
    if (!mm) { refused.push(`${name}: could not be read`); continue }
    let buf = Buffer.from(mm[1], 'base64')
    // UTF-16 with a byte-order mark (what PowerShell's `>` writes) is text too: kept as UTF-8
    if (ext !== 'pdf' && buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
      const body = Buffer.from(buf.subarray(2))
      if (buf[0] === 0xfe) body.swap16()
      buf = Buffer.from(body.toString('utf16le'), 'utf8')
    }
    if (!buf.length) { refused.push(`${name}: empty`); continue }
    if (buf.length > FILE_MAX) { refused.push(`${name}: over 10 MB`); continue }
    const pdf = ext === 'pdf'
    if (pdf ? buf.subarray(0, 5).toString('latin1') !== '%PDF-' : buf.includes(0) || !isUtf8(buf)) { refused.push(`${name}: not ${pdf ? 'a PDF' : 'a text file'}`); continue }
    const file = `${id}-${i + 1}-${safeName(name.replace(/\.[^.]+$/, '')) || 'file'}.${ext}`
    writeFileSync(join(ensureDir(p.files), file), buf)
    saved.push({ path: `.pinpoint/files/${file}`, name: name.replace(/[\r\n]/g, ' '), type: pdf ? 'pdf' : ext, size: buf.length })
  }
  return { saved, refused }
}

export function startServer(p, cfg, { port = servePort(cfg), mode: wanted, startDev = true } = {}) {
  const mode = appMode(cfg, wanted)
  const saveImages = (id, list, max) => saveImagesIn(p, id, list, max)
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
  // a new session: the last one's Disconnect no longer applies
  updateState(p, (s) => { delete s.ended })
  process.once('exit', stopDev)
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { stopDev(); process.exit(0) })
  const token = randomBytes(16).toString('hex')
  const origins = () => { const n = server.address().port; return [`http://127.0.0.1:${n}`, `http://localhost:${n}`] }
  const clients = new Set()
  const broadcast = (event, data) => { for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) }
  // why the app did not load through Pinpoint (a redirect away, an error status, a refused certificate), until a page loads
  let appIssue = null
  const onPage = (issue) => {
    if (issue === undefined) return // a redirect inside the app: wait for where it lands
    if ((issue?.detail || null) === (appIssue?.detail || null)) return
    appIssue = issue ? { ...issue, at: new Date().toISOString() } : null
    broadcast('issue', { issue: appIssue })
  }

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
    .replace('/*PINPOINT_BOOT*/', () => `window.__LM = ${JSON.stringify({ token, app: cfg.name || '', source: cfg.source || 'build', fileExt: [...FILE_EXT] }).replace(/</g, '\\u003c')};`)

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
        }, onPage)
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
      json(res, e?.status || 500, { error: String(e?.message || e) })
    }
  })

  async function api(path, req, res) {
    if (path === '/id') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(serverId(p.root)) }
    if (path === '/' || path === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(workspace()) }
    if (path === '/capture.js') return sendFile(res, join(TEMPLATES, 'capture.js'))
    // a file on a message: never run as a page here (it could be HTML or SVG): plain text, or the PDF, sandboxed
    if (path.startsWith('/files/')) {
      const f = inside(p.files, path.slice('/files/'.length))
      if (!f || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); return res.end('not found') }
      const pdf = f.toLowerCase().endsWith('.pdf')
      return sendFile(res, f, pdf
        ? { 'Content-Type': 'application/pdf', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' }
        : { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Content-Disposition': 'inline' })
    }
    for (const [prefix, dir, onlyHtml] of [['/p/', p.dir, true], ['/snaps/', p.snaps, false], ['/shots/', p.shots, false]]) {
      if (!path.startsWith(prefix)) continue
      const f = inside(dir, path.slice(prefix.length))
      // a preview's styles and pictures (res/) are not pages, but they are served with it
      if (f && (!onlyHtml || f.endsWith('.html') || path.startsWith('/p/res/')) && existsSync(f) && statSync(f).isFile()) return sendFile(res, f)
      res.writeHead(404); return res.end('not found')
    }
    if (path === '/api/state' && req.method === 'GET') {
      const st = readState(p)
      // captures, newest first; snapshots from before Capture existed are listed after them
      const known = new Set(st.captures.map((c) => c.file))
      const older = existsSync(p.snaps) ? readdirSync(p.snaps).filter((f) => /^snap-.*\.html$/.test(f) && !known.has(f)).map((f) => ({ id: 'old-' + f.replace(/\.html$/, ''), file: f, from: 'snapshot', label: f.replace(/^snap-|\.html$/g, ''), at: new Date(statSync(join(p.snaps, f)).mtimeMs).toISOString() })) : []
      const captures = [...st.captures, ...older].sort((a, b) => String(b.at).localeCompare(String(a.at)))
      return json(res, 200, { ...st, captures, captureDefaults: captureDefaults(cfg), source: cfg.source, mode, appIssue, devUrl: mode === 'dev' ? cfg.dev.url : null, devUp: mode === 'dev' ? await devUp(cfg) : null, startedApp: !!devChild, hasBuild: mode === 'dev' || existsSync(join(p.app, 'index.html')) })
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
      // images the person attached to the note (pasted, dropped or picked in its popup)
      const images = body.kind === 'action' ? [] : saveImages(id, body.images, NOTE_IMAGES)
      // files: only on a message
      const { saved: files, refused } = body.kind === 'message' ? saveFilesIn(p, id, body.files) : { saved: [], refused: [] }
      const note = { id, status: 'queued', created: new Date().toISOString(), ...pick(body), ...(snapshot ? { snapshot: `.pinpoint/snaps/${snapshot}` } : {}), ...(images.length ? { images } : {}), ...(files.length ? { files } : {}) }
      if (note.kind === 'message' && !note.note && !images.length && !files.length && !snapshot) return json(res, 400, { error: refused.length ? 'Nothing to send: ' + refused.join(' · ') : 'An empty message' })
      updateState(p, (s) => {
        // a changed mind replaces what was not sent yet: one Modify per option, one approval per preview
        const about = (n) => [n.kind, n.slug, n.action === 'modify', n.action === 'modify' && n.variant].join()
        if (note.kind === 'action') s.notes = s.notes.filter((n) => !(n.status === 'queued' && about(n) === about(note)))
        s.notes.push(note)
      })
      return json(res, 200, refused.length ? { ...note, refused } : note)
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
      if (out && req.method === 'DELETE') {
        // what only this note used: its page, images and files
        for (const rel of [out.snapshot, ...(out.images || []), ...(out.files || []).map((f) => f.path)]) {
          const f = rel && inside(p.dir, String(rel).replace(/^\.pinpoint[\\/]/, ''))
          if (f && existsSync(f)) rmSync(f, { force: true })
        }
      }
      return out ? json(res, 200, out) : json(res, 404, { error: 'not a queued note' })
    }
    // the person discards a preview, or undoes it: done here, the agent is told with its next notes
    const d = /^\/api\/previews\/([a-z0-9-]+)\/(discard|restore)$/.exec(path)
    if (d && req.method === 'POST') return json(res, 200, updateState(p, (s) => discardPreview(s, d[1], d[2] === 'restore')))
    // screenshots: saved as files, the note carries only their paths
    if (path === '/api/shots' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req))
      const id = newId('s')
      const images = saveImages(id, body.images)
      const note = { id, status: 'queued', created: new Date().toISOString(), kind: 'shot', note: String(body.note || '').slice(0, 4000), where: String(body.where || '').slice(0, 200), images }
      updateState(p, (s) => { s.notes.push(note) })
      return json(res, 200, note)
    }
    // Capture: a page from a URL (Pinpoint's own headless browser) or from whatever listens on a debugging port (a
    // desktop app's web view, the person's own Chrome), saved as a page to point at
    if (path === '/api/capture' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req))
      const from = body.from === 'port' ? 'port' : body.from === 'url' ? 'url' : null
      if (!from) return json(res, 400, { error: 'Connect to a URL or a debugging port' })
      const url = from === 'url' ? String(body.url || '').trim() : null
      const cport = from === 'port' ? Number(body.port) : null
      if (from === 'url' && !/^https?:\/\/\S{1,2000}$/.test(url)) return json(res, 400, { error: 'Enter a web address starting with http:// or https://' })
      if (from === 'port' && !(Number.isInteger(cport) && cport > 0 && cport < 65536)) return json(res, 400, { error: 'Enter a port number' })
      if (from === 'port') {
        const up = await fetch(`http://127.0.0.1:${cport}/json/version`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false)
        if (!up) return json(res, 409, { error: `Nothing is listening on port ${cport}. Start your app with its debugging port open, then try again.` })
      }
      const id = newId('c')
      const file = `cap-${id}.html`
      const { snapshot } = await import('./snapshot.mjs')
      const use = from === 'port'
        ? { ...cfg, source: 'snapshot', capture: { port: cport }, snapshot: { ...cfg.snapshot, url: null } }
        : { ...cfg, source: 'snapshot', capture: { port: null }, snapshot: { ...cfg.snapshot, cdpPort: null, url } }
      try {
        await snapshot(p, use, from === 'port' ? 'current' : url, { live: true, out: file })
      } catch (e) {
        return json(res, 502, { error: 'Could not capture that page: ' + String(e?.message || e) })
      }
      const title = /<title[^>]*>([^<]{1,120})/i.exec(readFileSync(join(p.snaps, file), 'utf8'))?.[1]?.trim()
      const where = from === 'port' ? `port ${cport}` : url.replace(/^https?:\/\//, '').slice(0, 80)
      const cap = { id, file, from, ...(url ? { url } : { port: cport }), label: title ? `${where} · ${title}` : where, at: new Date().toISOString() }
      const dropped = updateState(p, (st) => {
        st.captures.unshift(cap)
        return st.captures.splice(CAPTURES_KEPT)
      })
      for (const c of dropped) if (/^cap-[a-z0-9]+\.html$/.test(c.file)) rmSync(join(p.snaps, c.file), { force: true })
      // remembered for next time (only the address or port, nothing from the page)
      cfg.capture = { ...captureDefaults(cfg), [from]: url || cport }
      writeConfig(p, cfg)
      return json(res, 200, cap)
    }
    // Disconnect: end the session. The dev server this server started stops with it (server close → stopDev); one that
    // was already running is not ours to stop. `wait` sees `ended` and returns; `open` exits when the server closes.
    if (path === '/api/stop' && req.method === 'POST') {
      const ended = { at: new Date().toISOString(), stoppedApp: !!devChild }
      updateState(p, (s) => { s.ended = ended })
      broadcast('stopped', ended)
      json(res, 200, ended)
      setTimeout(() => { server.close(); server.closeAllConnections() }, 100)
      return
    }
    if (path === '/api/send' && req.method === 'POST') {
      // `ids`: only those notes (a Modify goes by itself); without, everything waiting
      const { ids } = JSON.parse((await readBody(req)) || '{}')
      const batch = newId('b')
      const sent = updateState(p, (s) => {
        const q = s.notes.filter((n) => n.status === 'queued' && (!Array.isArray(ids) || ids.includes(n.id)) && !isShelved(s, n))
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
