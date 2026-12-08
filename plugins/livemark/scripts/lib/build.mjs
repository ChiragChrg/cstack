// Builds the app into .lavish/livemark/app/ with relative asset paths, then makes its index.html behave inside
// Lavish: no Content-Security-Policy meta (it would block Lavish's annotation layer), no service worker (it would
// serve stale builds), and live reload when any built file changes.
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDir } from './core.mjs'
import { serveOrigin } from './serve.mjs'

const fill = (s, out) => String(s).replaceAll('{out}', out)

export function runBuild(p, cfg, { quiet = false } = {}) {
  const b = cfg.build
  if (!b) throw new Error('config.json has no "build": this app is reviewed through snapshots or screenshots')
  const cwd = resolve(p.root, b.cwd || '.')
  const out = p.app
  // keep uploaded screenshots across rebuilds
  const shots = existsSync(p.shots) ? readdirSync(p.shots).map((f) => [f, readFileSync(join(p.shots, f))]) : []
  const snaps = existsSync(out) ? readdirSync(out).filter((f) => /^snap-.*\.html$/.test(f)).map((f) => [f, readFileSync(join(out, f))]) : []

  if (b.copy) {
    rmSync(out, { recursive: true, force: true })
    cpSync(cwd, out, { recursive: true, filter: (src) => !/[\\/](node_modules|\.git|\.lavish)([\\/]|$)/.test(src) })
  } else {
    const env = { ...process.env }
    for (const [k, v] of Object.entries(b.env || {})) env[k] = fill(v, out)
    const started = Date.now()
    const r = spawnSync(fill(b.cmd, out), { cwd, env, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    const log = (r.stdout || '') + (r.stderr || '')
    if (r.status !== 0) {
      const tail = log.trim().split(/\r?\n/).slice(-25).join('\n')
      throw new Error(`build failed (exit ${r.status}):\n${tail}`)
    }
    if (!quiet) console.log(`built in ${((Date.now() - started) / 1000).toFixed(1)}s`)
  }

  // Angular 17+ writes to <out>/browser/
  if (!existsSync(join(out, 'index.html')) && existsSync(join(out, 'browser', 'index.html'))) {
    for (const f of readdirSync(join(out, 'browser'))) renameSync(join(out, 'browser', f), join(out, f))
  }
  const index = join(out, 'index.html')
  if (!existsSync(index)) throw new Error(`the build produced no index.html in ${out}`)
  writeFileSync(index, prepareIndex(readFileSync(index, 'utf8'), serveOrigin(cfg)))

  ensureDir(p.shots)
  for (const [f, buf] of shots) writeFileSync(join(p.shots, f), buf)
  for (const [f, buf] of snaps) writeFileSync(join(out, f), buf)
  return index
}

// Runs before the app. Lavish's frame has no origin, so the browser throws on localStorage/sessionStorage and
// has no service workers: give the app in-memory storage (kept for this page load) and a refused register().
const SHIM = `<script data-livemark-shim>(() => {
  const mem = () => { const m = new Map(); return { get length() { return m.size }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null), setItem: (k, v) => void m.set(String(k), String(v)),
    removeItem: (k) => void m.delete(String(k)), clear: () => m.clear() } }
  for (const name of ['localStorage', 'sessionStorage']) {
    let ok = false; try { ok = !!window[name] && (window[name].getItem('x'), true) } catch {}
    if (!ok) { try { Object.defineProperty(window, name, { value: mem(), configurable: true }) } catch {} }
  }
  try { if ('serviceWorker' in navigator) navigator.serviceWorker.register = () => Promise.reject(new Error('no service worker in a livemark preview')) } catch {}
})()</script>`

export const PIN_JS = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates', 'pin.js'), 'utf8')
/** Adds the Alt+click pin (once) before </body>. */
export function withPin(html) {
  if (/data-livemark-pin/.test(html)) return html
  const tag = `<script data-livemark-pin>${PIN_JS}</script>`
  return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, () => tag + '\n</body>') : html + tag
}

const isRelative = (u) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u)

/** index.html as Lavish should serve it: assets from the livemark server (origin), no CSP meta, the shim first. */
export function prepareIndex(html, origin) {
  let h = html.replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '')
  h = h.replace(/<(script|link|img|source)\b([^>]*?)\s(src|href)=(["'])([^"']+)\4/gi, (all, tag, mid, attr, q, url) => {
    if (!isRelative(url)) return all
    const abs = origin + '/' + url.replace(/^\.?\//, '')
    return `<${tag}${mid} ${attr}=${q}${abs}${q}`
  })
  if (!/data-livemark-shim/.test(h)) h = h.replace(/<head([^>]*)>/i, (m) => `${m}\n<meta name="lavish-live-reload" content="root">\n${SHIM}`)
  return withPin(h)
}
