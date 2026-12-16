// `pinpoint propose`: a captured page → .pinpoint/<slug>.html, the HTML preview of one change.
// The page's body stays where it was (so the app's `body > #root` CSS still applies) between
// <!-- pinpoint:after --> markers: that is what the agent edits. The file is kept small and greppable, because the agent
// reads it: big <style> blocks and base64 data URLs move to .pinpoint/res/ (content-hashed, shared by every preview),
// the untouched Before goes to .pinpoint/before/<slug>.html (fetched when the person flips to Before), and every
// opening tag gets a line break after its name (inside the tag, so no text node and no layout change).
// In the workspace's frame the page answers pinpointView('before'|'after') and pinpointChanges(on) (outlines
// [data-pinpoint-changed]); opened on its own it shows a small bar for the same. `pinpoint export` makes one file again.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { ensureDir, readState, takenSlugs, uniqueSlug, updateState, upsertItem } from './core.mjs'

export const AFTER_START = '<!-- pinpoint:after (edit the change here) -->'
export const AFTER_END = '<!-- /pinpoint:after -->'
export const RES = 'res'
export const BEFORE = 'before'
export const PINNED = 'data-pinpoint-pinned'

const SCRIPT = `<script data-pinpoint-proposal>(() => {
  const meta = JSON.parse(document.getElementById('pinpoint-meta').textContent)
  const body = document.body
  const marks = () => { let s = null, e = null; for (const n of body.childNodes) if (n.nodeType === 8) { if (/^ pinpoint:after/.test(n.data)) s = n; else if (/^ \\/pinpoint:after/.test(n.data)) e = n } return [s, e] }
  let afterFrag = null
  let bar = null
  // the Before: inline in an exported page, else its own file next to the preview
  let before = null
  const loadBefore = () => {
    const t = document.getElementById('pinpoint-before')
    if (t) return Promise.resolve(t.content)
    if (!meta.before) return Promise.resolve(null)
    return fetch(meta.before).then((r) => (r.ok ? r.text() : null)).then((h) => {
      if (h == null) return null
      const t = document.createElement('template'); t.innerHTML = h; return t.content
    }).catch(() => null)
  }
  let queue = Promise.resolve()
  window.pinpointView = (which) => (queue = queue.then(async () => {
    const [s, e] = marks()
    if (!s || !e) return
    if (which === 'before' && !afterFrag) {
      const content = await (before ||= loadBefore())
      if (!content) return
      const r = document.createRange(); r.setStartAfter(s); r.setEndBefore(e)
      afterFrag = r.extractContents()
      s.after(content.cloneNode(true))
    } else if (which === 'after' && afterFrag) {
      const r = document.createRange(); r.setStartAfter(s); r.setEndBefore(e); r.deleteContents()
      s.after(afterFrag); afterFrag = null
    }
    if (bar) for (const b of bar.querySelectorAll('[data-v]')) b.setAttribute('aria-pressed', String(b.dataset.v === which))
  }))
  window.pinpointChanges = (on) => document.documentElement.classList.toggle('pinpoint-show-changes', !!on)
  const style = document.createElement('style')
  style.setAttribute('data-pinpoint-ui', '')
  style.textContent = 'html.pinpoint-show-changes [data-pinpoint-changed]{outline:2px dashed #f59e0b !important;outline-offset:2px !important}'
  document.head.append(style)
  for (const el of document.querySelectorAll('[data-pinpoint-scroll-top]')) el.scrollTop = Number(el.getAttribute('data-pinpoint-scroll-top'))
  let framed = true
  try { framed = window.top !== window } catch {}
  if (framed) return // the workspace drives it
  const host = document.createElement('div')
  host.setAttribute('data-pinpoint-ui', '')
  host.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483646'
  bar = host.attachShadow({ mode: 'open' })
  bar.innerHTML = '<style>' +
    '.bar{display:flex;gap:6px;align-items:center;background:#161922;color:#e7e9f0;border:1px solid #363c4d;border-radius:10px;padding:5px 6px 5px 12px;font:12px/1.3 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.5);max-width:90vw}' +
    '.t{font-weight:600;max-width:34vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-right:4px}' +
    'button{font:inherit;border:1px solid #363c4d;background:#1c202b;color:#aab0c2;border-radius:7px;padding:3px 9px;cursor:pointer}' +
    'button[aria-pressed=true]{background:#6366f1;color:#fff;border-color:#6366f1}</style>' +
    '<div class="bar"><span class="t"></span>' +
    '<button data-v="before" aria-pressed="false">Before</button><button data-v="after" aria-pressed="true">After</button>' +
    '<button class="c" aria-pressed="false">Changes</button></div>'
  bar.querySelector('.t').textContent = meta.title
  bar.querySelectorAll('[data-v]').forEach((b) => (b.onclick = () => window.pinpointView(b.dataset.v)))
  bar.querySelector('.c').onclick = (e) => e.currentTarget.setAttribute('aria-pressed', String(window.pinpointChanges(!document.documentElement.classList.contains('pinpoint-show-changes'))))
  document.documentElement.append(host)
})()</script>`

function resolveFrom(p, from) {
  const tries = isAbsolute(from) ? [from] : [join(p.snaps, from), join(p.dir, from), join(p.root, from), resolve(from)]
  return tries.find((f) => existsSync(f) && /\.html?$/i.test(f)) || null
}

export function parseNotes(raw) {
  if (!raw || raw === true) return []
  try {
    const v = JSON.parse(raw)
    return (Array.isArray(v) ? v : [v]).map((n) => (typeof n === 'string' ? { note: n } : n))
  } catch {
    return [{ note: String(raw) }]
  }
}

// ---- keeping the preview file small: what the agent reads must be short lines, no inlined CSS or base64 ----
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/x-icon': 'ico', 'image/avif': 'avif',
  'font/woff2': 'woff2', 'font/woff': 'woff', 'font/ttf': 'ttf', 'font/otf': 'otf', 'application/font-woff2': 'woff2', 'application/font-woff': 'woff', 'application/x-font-woff': 'woff', 'application/x-font-ttf': 'ttf', 'application/octet-stream': 'bin' }
const MIME = Object.fromEntries(Object.entries(EXT).reverse().map(([m, e]) => [e, m]))
const hash = (x) => createHash('sha256').update(x).digest('hex').slice(0, 16)
const MIN_STYLE = 1024 // a <style> smaller than this stays inline
const BIG_DATA = /data:([a-z0-9.+\/-]+)((?:;[a-z0-9=.-]+)*);base64,([A-Za-z0-9+\/=]{1024,})/gi

/** Moves base64 data URLs of 1 KB or more to files in `res` (a Map name → Buffer), leaving `<prefix><name>`. */
function pullData(text, res, prefix) {
  return text.replace(BIG_DATA, (_m, mime, _params, b64) => {
    const name = `${hash(b64)}.${EXT[mime.toLowerCase()] || 'bin'}`
    res.set(name, Buffer.from(b64, 'base64'))
    return prefix + name
  })
}

/** Big <style> blocks become <link>s to res/<hash>.css (their own data URLs moved out next to them); big data URLs
 *  in the markup become res/<hash>.<ext>. Order is kept: each style is replaced where it stood. */
export function externalize(html, res) {
  html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (m, attrs, css) => {
    if (css.length < MIN_STYLE) return m
    const text = pullData(css, res, '')
    const name = `${hash(text)}.css`
    res.set(name, text)
    const media = /\bmedia="([^"]*)"/i.exec(attrs)?.[1]
    return `<link rel="stylesheet" href="${RES}/${name}"${media ? ` media="${media}"` : ''} data-pinpoint-res>`
  })
  return pullData(html, res, `${RES}/`)
}

const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript'])
/** A line break after the name of every opening tag (`<div\n class="x">`): inside the tag, so it is never text and
 *  never changes layout, not even in <pre> or between inline-block elements. Raw-text elements are left alone.
 *  Idempotent. */
export function breakTags(html) {
  const lower = html.toLowerCase()
  const tagRe = /<!--[\s\S]*?-->|<([a-zA-Z][\w:.-]*)(?=[\s/>])/g
  const restOfTag = /(?:[^>"']|"[^"]*"|'[^']*')*>/y
  let out = ''
  let from = 0
  for (let m; (m = tagRe.exec(html)); ) {
    if (!m[1]) continue // a comment
    const end = m.index + m[0].length
    if (html[end] !== '\n') { out += html.slice(from, end) + '\n'; from = end }
    restOfTag.lastIndex = end
    if (!restOfTag.exec(html)) break
    tagRe.lastIndex = restOfTag.lastIndex
    const name = m[1].toLowerCase()
    if (RAW_TEXT.has(name)) {
      const close = lower.indexOf('</' + name, tagRe.lastIndex)
      tagRe.lastIndex = close < 0 ? html.length : close
    }
  }
  return out + html.slice(from)
}

/** Builds the proposal page from a captured page's HTML (a pin's page, a snapshot, or an earlier proposal).
 *  Returns the page, its Before (the body as it was: written to before/<slug>.html) and the files for res/. */
export function proposalHtml(page, meta) {
  const res = new Map()
  let html = page.replace(/<script data-pinpoint-[a-z]+>[\s\S]*?<\/script>\s*/g, '').replace(/<script type="application\/json" id="pinpoint-meta">[\s\S]*?<\/script>\s*/g, '')
  // an earlier proposal as the base: start from its After (an exported or older one also carries an inline Before)
  const after = new RegExp(`${AFTER_START.replace(/[()]/g, '\\$&')}([\\s\\S]*?)${AFTER_END}(?:\\s*<template id="pinpoint-before">[\\s\\S]*?</template>)?`).exec(html)
  if (after) html = html.replace(after[0], () => after[1].trim())
  html = externalize(html, res)
  const m = /<body([^>]*)>([\s\S]*)<\/body>/i.exec(html)
  if (!m) throw new Error('the base page has no <body>')
  const inner = breakTags(m[2].trim())
  const metaTag = `<script type="application/json" id="pinpoint-meta">${JSON.stringify({ ...meta, before: `${BEFORE}/${meta.slug}.html` }).replace(/</g, '\\u003c')}</script>`
  const head = html.slice(0, m.index).replace(/<\/head>/i, () => `${metaTag}\n</head>`)
  const body = `<body${m[1]}>\n${AFTER_START}\n${inner}\n${AFTER_END}\n${SCRIPT}\n</body>`
  return { html: head + body + html.slice(m.index + m[0].length), before: inner, res }
}

/** Where to edit, for the agent: the After's line range and the lines of the pinned elements (1-based). */
export function editMap(html) {
  const lines = html.split('\n')
  const start = lines.findIndex((l) => l.includes(AFTER_START)) + 1
  const end = lines.findIndex((l) => l.includes(AFTER_END)) + 1
  const pinned = []
  for (let i = start; i < end - 1; i++) if (lines[i].includes(PINNED)) pinned.push(i + 1)
  return { after: [start + 1, end - 1], pinned }
}

/** The lines around each match inside the After (the pinned elements, or a text to find), numbered like Read. */
export function excerpt(html, { find, context = 8, max = 5 } = {}) {
  const lines = html.split('\n')
  const { after: [a, b] } = editMap(html)
  const needle = find && find !== true ? String(find) : PINNED
  const hits = []
  for (let n = a; n <= b && hits.length < max; n++) if (lines[n - 1].includes(needle)) hits.push(n)
  if (!hits.length) return `no "${needle}" between lines ${a} and ${b}`
  const out = []
  let shown = 0
  for (const h of hits) {
    const from = Math.max(a, h - context, shown + 1)
    const to = Math.min(b, h + context)
    if (from > to) continue
    if (out.length) out.push('…')
    for (let n = from; n <= to; n++) {
      const l = lines[n - 1]
      out.push(`${String(n).padStart(6)}\t${l.length > 400 ? l.slice(0, 400) + ' …(line cut)' : l}`)
    }
    shown = to
  }
  return out.join('\n')
}

/** One self-contained file again (to share or open from disk): res/ inlined, the Before back in a <template>. */
export function exportHtml(p, html) {
  const res = (name) => { const f = join(p.dir, RES, name); return existsSync(f) ? f : null }
  const dataUrl = (name) => { const f = res(name); return f ? `data:${MIME[name.split('.').pop()] || 'application/octet-stream'};base64,${readFileSync(f).toString('base64')}` : name }
  // the Before first, so its pictures are inlined with the rest
  const meta = /<script type="application\/json" id="pinpoint-meta">([\s\S]*?)<\/script>/.exec(html)
  const beforeRel = meta && JSON.parse(meta[1]).before
  const beforeFile = beforeRel && join(p.dir, beforeRel)
  if (beforeFile && existsSync(beforeFile) && !html.includes('<template id="pinpoint-before">'))
    html = html.replace(AFTER_END, () => `${AFTER_END}\n<template id="pinpoint-before">\n${readFileSync(beforeFile, 'utf8')}\n</template>`)
  html = html.replace(/<link rel="stylesheet" href="res\/([0-9a-f]{16}\.css)"( media="[^"]*")? data-pinpoint-res>/g, (m, name, media) => {
    const f = res(name)
    if (!f) return m
    const css = readFileSync(f, 'utf8').replace(/\b[0-9a-f]{16}\.[a-z0-9]+\b/g, (n) => (res(n) ? dataUrl(n) : n))
    return `<style${media || ''}>${css}</style>`
  })
  html = html.replace(/\bres\/([0-9a-f]{16}\.[a-z0-9]+)\b/g, (m, name) => (res(name) ? dataUrl(name) : m))
  return html
}

/** --ids "n1,n2": those notes from state, with what a preview needs to remember of them (not their status). */
export function notesById(s, ids) {
  return String(ids).split(/[\s,]+/).filter(Boolean).map((id) => {
    const n = s.notes.find((x) => x.id === id)
    if (!n) throw new Error(`no note "${id}" (the ids are in wait's output: "(id …)")`)
    const { status, delivered, created, ...keep } = n
    return keep
  })
}

/** Variants of one preview: ids a, b, c, d; A is <slug>.html, the others <slug>.<id>.html. */
export const VARIANT_IDS = ['a', 'b', 'c', 'd']
export const variantFile = (slug, id) => (id === 'a' ? `${slug}.html` : `${slug}.${id}.html`)

/** --variants <n> --labels "One|Two|Three" (or a JSON array): n is 2 to 4, one label each, written for this note. */
export function parseVariants(n, labels) {
  if (n === undefined || n === true || n === false) return null
  const count = Number(n)
  if (!Number.isInteger(count) || count < 2 || count > VARIANT_IDS.length) throw new Error('--variants is 2 to 4')
  let list = []
  if (labels && labels !== true) {
    try { const v = JSON.parse(labels); if (Array.isArray(v)) list = v } catch { list = String(labels).split(String(labels).includes('|') ? '|' : ',') }
  }
  list = list.map((x) => String(x).trim().slice(0, 40)).filter(Boolean)
  if (list.length !== count) throw new Error(`--labels needs ${count} names, one per variant, saying how each differs`)
  return list.map((label, i) => ({ id: VARIANT_IDS[i], label }))
}

export async function propose(p, cfg, opt) {
  const title = String(opt.title || '').trim()
  if (!title) throw new Error('--title is required')
  const s = readState(p)
  const slug = opt.slug && opt.slug !== true ? String(opt.slug) : uniqueSlug(title, takenSlugs(p, s))
  const variants = parseVariants(opt.variants, opt.labels)
  const file = join(ensureDir(p.dir), `${slug}.html`)
  if (existsSync(file) && !opt.force) throw new Error(`${slug}.html exists: edit it (a revision), or pass --force to start it over`)
  const { snapshot, isRouteLike, unmangleRoute } = await import('./snapshot.mjs')
  // --ids: the notes as the person sent them (from state), so nothing is retyped; their captured page is the base
  const notes = opt.ids && opt.ids !== true ? notesById(s, opt.ids) : parseNotes(opt.notes)
  const from = opt.from && opt.from !== true ? String(opt.from) : notes.find((n) => n.snapshot)?.snapshot || null
  // --from is a captured page (a file), or a route/URL to snapshot now; a file that is not there is an error
  let base = from && !isRouteLike(from) ? resolveFrom(p, from) : null
  if (from && !isRouteLike(from) && !base) throw new Error(`no page "${from}" (looked in .pinpoint/snaps/, .pinpoint/, the repo): pass a captured file, or a route like "#/settings"`)
  if (!base) base = await snapshot(p, cfg, from || (opt.route && opt.route !== true ? String(opt.route) : '/'), {})
  const route = opt.route && opt.route !== true ? unmangleRoute(String(opt.route)) : notes.find((n) => n.route)?.route || /<meta name="pinpoint-route" content="([^"]*)"/.exec(readFileSync(base, 'utf8'))?.[1] || '/'
  const meta = { slug, title, route, notes, from: base.replace(p.root, '').replace(/\\/g, '/').replace(/^\//, ''), created: new Date().toISOString() }
  const page = readFileSync(base, 'utf8')
  // one file per variant, each a whole proposal from the same Before; one Before file and one res/ for all of them
  let built = null
  const files = (variants || [{ id: 'a' }]).map((v) => {
    const f = join(p.dir, variantFile(slug, v.id))
    built = proposalHtml(page, variants ? { ...meta, variant: v } : meta)
    writeFileSync(f, built.html)
    return f
  })
  writeFileSync(join(ensureDir(join(p.dir, BEFORE)), `${slug}.html`), built.before)
  if (built.res.size) {
    const dir = ensureDir(join(p.dir, RES))
    for (const [name, data] of built.res) if (!existsSync(join(dir, name))) writeFileSync(join(dir, name), data)
  }
  // a fresh read: notes may have come in while the page was captured and written
  updateState(p, (now) => upsertItem(now, { slug, title, route, file: `${slug}.html`, from: meta.from, notes, status: 'pending', ready: false, // a draft until the agent has made the change (`ready`)
    variants: variants ? variants.map((v) => ({ ...v, file: variantFile(slug, v.id) })) : undefined }))
  return { slug, file, files, map: editMap(built.html) }
}
