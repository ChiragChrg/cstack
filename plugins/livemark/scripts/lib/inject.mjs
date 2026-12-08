// What Livemark adds to pages it shows in Lavish: the storage/service-worker shim (built app only), and the
// Alt+click pin with the page-capture script (every page: built app, snapshots, proposals).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates')
const PIN_JS = readFileSync(join(TEMPLATES, 'pin.js'), 'utf8')
const CAPTURE_JS = readFileSync(join(TEMPLATES, 'capture.js'), 'utf8')
export const captureSource = () => CAPTURE_JS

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

const PIN_RE = /<script data-livemark-pin>[\s\S]*?<\/script>\s*/g

/** Removes the pin (e.g. before copying a page into a proposal). */
export function withoutPin(html) {
  return html.replace(PIN_RE, '')
}

/** Adds the pin + capture once, before </body>. boot = { origin, token } lets the pin save the pinned page. */
export function withPin(html, boot) {
  const h = withoutPin(html)
  const cfg = boot ? `window.__LIVEMARK = ${JSON.stringify(boot)};\n` : ''
  // the `;` keeps capture.js's trailing function expression from swallowing pin.js's leading IIFE as a call
  const tag = `<script data-livemark-pin>${cfg}${CAPTURE_JS};\n${PIN_JS};</script>\n`
  return /<\/body>/i.test(h) ? h.replace(/<\/body>(?![\s\S]*<\/body>)/i, () => tag + '</body>') : h + tag
}

const isRelative = (u) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u)

/** index.html as Lavish should serve it: assets from the livemark server (origin), no CSP meta, shim first, pin last. */
export function prepareIndex(html, origin, token) {
  let h = html.replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '')
  h = h.replace(/<(script|link|img|source)\b([^>]*?)\s(src|href)=(["'])([^"']+)\4/gi, (all, tag, mid, attr, q, url) => {
    if (!isRelative(url)) return all
    return `<${tag}${mid} ${attr}=${q}${origin}/${url.replace(/^\.?\//, '')}${q}`
  })
  // no lavish-live-reload "root": a rebuild is what should reload it, and reloading on other files would close what the person had open
  // (a rebuild rewrites index.html itself, which Lavish reloads on anyway)
  if (!/data-livemark-shim/.test(h)) h = h.replace(/<head([^>]*)>/i, (m) => `${m}\n${SHIM}`)
  return withPin(h, { origin, token })
}
