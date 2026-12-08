// `pinpoint snapshot` and the workspace's Capture: one page as a self-contained HTML file in .pinpoint/snaps/, through the Chrome
// DevTools protocol (Node 22's built-in WebSocket; no Playwright). Three ways in:
//  - attach: something already listens on config.capture.port (a desktop app's web view: WebView2 / Electron
//    started with a remote-debugging port, or a Chrome you started with one) → real data, the page as it is
//  - build:  the static build in .pinpoint/app/, through the Pinpoint server, in a headless Chrome/Edge
//  - live:   config.snapshot.url (a running dev server) in a headless Chrome/Edge
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { ensureDir, slugify } from './core.mjs'
import { isServing, serveOrigin, servePort, startServer } from './serve.mjs'

/** The page-capture function (templates/capture.js), to evaluate in a page. */
export const captureSource = () => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates', 'capture.js'), 'utf8')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function getJson(url, ms = 1500) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) })
  if (!r.ok) throw new Error(`${url}: ${r.status}`)
  return r.json()
}

class Cdp {
  static open(wsUrl) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const c = new Cdp(ws)
      ws.onopen = () => resolve(c)
      ws.onerror = () => reject(new Error(`cannot connect to ${wsUrl}`))
    })
  }
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.pending = new Map()
    this.waiters = []
    ws.onmessage = (m) => {
      const msg = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data).toString())
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
      } else if (msg.method) this.waiters = this.waiters.filter((w) => !(w.method === msg.method && (w.resolve(msg.params), true)))
    }
  }
  send(method, params = {}) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }
  once(method, ms = 15000) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      timer.unref()
      this.waiters.push({ method, resolve: (v) => { clearTimeout(timer); resolve(v) } })
    })
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error('in the page: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text))
    return r.result.value
  }
  close() {
    try { this.ws.close() } catch {}
  }
}

export function findBrowser() {
  if (process.env.PINPOINT_BROWSER) return process.env.PINPOINT_BROWSER
  const e = process.env
  const list =
    process.platform === 'win32'
      ? [
          join(e['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
          join(e['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
          join(e.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
          join(e['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
          join(e['PROGRAMFILES'] || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
        ]
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium']
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium']
  const hit = list.find((f) => f && existsSync(f))
  if (!hit) throw new Error('no Chrome or Edge found: set PINPOINT_BROWSER to a Chromium-based browser')
  return hit
}

async function launchHeadless(width, height) {
  const profile = mkdtempSync(join(tmpdir(), 'pinpoint-chrome-'))
  const proc = spawn(findBrowser(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', `--window-size=${width},${height}`, 'about:blank'], { stdio: 'ignore' })
  const portFile = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100)
  if (!existsSync(portFile)) {
    proc.kill()
    throw new Error('the headless browser did not start')
  }
  await sleep(100)
  const port = Number(readFileSync(portFile, 'utf8').split(/\r?\n/)[0])
  const stop = async () => {
    proc.kill()
    await sleep(300)
    try { rmSync(profile, { recursive: true, force: true }) } catch {}
  }
  return { port, stop }
}

async function pageTarget(port, prefer) {
  const list = await getJson(`http://127.0.0.1:${port}/json/list`)
  const pages = list.filter((t) => t.type === 'page' && !/^devtools:|^chrome-extension:/.test(t.url))
  return (prefer && pages.find((t) => t.url.startsWith(prefer))) || pages[0]
}

/** Git Bash (MSYS) rewrites path-like arguments: "/settings" → "C:/Program Files/Git/settings",
 *  "#/settings" → "#C:/Program Files/Git/settings", "/x" → "X:/". Undo that. */
export function unmangleRoute(route) {
  const s = String(route || '')
  const hash = s.startsWith('#') ? '#' : ''
  const r = hash ? s.slice(1) : s
  const git = /^[A-Za-z]:[\\/](?:.*[\\/])?Git(?:[\\/](.*))?$/i.exec(r)
  if (git) return hash + '/' + (git[1] || '').replace(/\\/g, '/')
  const drive = /^([A-Za-z]):[\\/]?$/.exec(r)
  if (drive) return hash + '/' + drive[1].toLowerCase()
  return s
}

/** True when an argument names a route or URL (not a file). */
export const isRouteLike = (s) => /^(#|\/|https?:\/\/|current$)/.test(unmangleRoute(String(s || '')))

/** Where a route lives: the build's index.html (hash routes) or the running app's URL. */
export function targetUrl(base, route, { hash }) {
  if (/^https?:\/\//.test(route)) return route
  if (!route || route === '/' || route === 'current') return base
  if (route.startsWith('#')) return base + route
  return hash ? `${base}#${route.startsWith('/') ? route : '/' + route}` : base.replace(/\/$/, '') + (route.startsWith('/') ? route : '/' + route)
}

export function snapshotName(route) {
  const r = String(route || '/').replace(/^https?:\/\/[^/]+/, '').replace(/^#/, '')
  return 'snap-' + (r === '/' || r === '' || r === 'current' ? 'home' : slugify(r)) + '.html'
}

export async function snapshot(p, cfg, rawRoute, { out, wait = 1200, width = 1440, height = 900, live = false } = {}) {
  const route = unmangleRoute(rawRoute)
  const cdpPort = cfg.capture ? cfg.capture.port : cfg.snapshot?.cdpPort // the page Capture attaches to (a debugging port)
  let attach = false
  if ((live || cfg.source === 'snapshot') && cdpPort) {
    try { await getJson(`http://127.0.0.1:${cdpPort}/json/version`, 800); attach = true } catch {}
  }
  let server = null
  let browser = null
  let url
  let port
  if (attach) {
    port = cdpPort
  } else {
    if (cfg.source === 'dev' && cfg.dev?.url && !live) {
      url = targetUrl(cfg.dev.url, route, { hash: false })
    } else if (live || cfg.source === 'snapshot') {
      if (!cfg.snapshot?.url) throw new Error('config.snapshot.url is not set (the running app to snapshot)')
      url = targetUrl(cfg.snapshot.url, route, { hash: false })
    } else {
      if (!existsSync(join(p.app, 'index.html'))) throw new Error('no build yet: run "pinpoint build" first')
      const st = await isServing(cfg, p.root)
      if (st === 'other') throw new Error(`port ${servePort(cfg)} is used by something else: set another serve.port in .pinpoint/config.json`)
      if (!st) server = await startServer(p, cfg)
      url = targetUrl(serveOrigin(cfg) + '/', route, { hash: true })
    }
    browser = await launchHeadless(width, height)
    port = browser.port
  }
  let cdp
  try {
    const t = await pageTarget(port, attach ? cfg.snapshot?.url : null)
    if (!t) throw new Error('no page to snapshot on the debugging port')
    cdp = await Cdp.open(t.webSocketDebuggerUrl)
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    if (attach) {
      // the real window: move only when asked for a route, and only by its hash when it is a hash route
      if (route && route !== 'current') {
        if (String(route).startsWith('#')) await cdp.evaluate(`location.hash = ${JSON.stringify(route)}`)
        else if (/^https?:/.test(route)) {
          const loaded = cdp.once('Page.loadEventFired')
          await cdp.send('Page.navigate', { url: route })
          await loaded
        }
      }
    } else {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      const loaded = cdp.once('Page.loadEventFired')
      await cdp.send('Page.navigate', { url })
      await loaded
    }
    await sleep(wait)
    await cdp.evaluate(`document.fonts ? document.fonts.ready.then(() => true) : true`)
    const html = await cdp.evaluate(captureSource() + '\n;pinpointCapture(window)')
    if (!html || html.length < 100) throw new Error('the page came back empty')
    const file = out ? (isAbsolute(out) ? out : join(ensureDir(p.snaps), out)) : join(ensureDir(p.snaps), snapshotName(route))
    writeFileSync(file, html)
    return file
  } finally {
    cdp?.close()
    if (browser) await browser.stop()
    if (server) server.close()
  }
}
