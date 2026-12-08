// `pinpoint propose`: a captured page → .pinpoint/<slug>.html, the HTML preview of one change.
// The page's body stays where it was (so the app's `body > #root` CSS still applies) between
// <!-- pinpoint:after --> markers: that is what the agent edits. An untouched copy sits in
// <template id="pinpoint-before">. In the workspace's frame the page answers pinpointView('before'|'after') and
// pinpointChanges(on) (outlines [data-pinpoint-changed]); opened on its own it shows a small bar for the same.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { ensureDir, readState, takenSlugs, uniqueSlug, upsertItem, writeState } from './core.mjs'

export const AFTER_START = '<!-- pinpoint:after (edit the change here) -->'
export const AFTER_END = '<!-- /pinpoint:after -->'

const SCRIPT = `<script data-pinpoint-proposal>(() => {
  const meta = JSON.parse(document.getElementById('pinpoint-meta').textContent)
  const body = document.body
  const marks = () => { let s = null, e = null; for (const n of body.childNodes) if (n.nodeType === 8) { if (/^ pinpoint:after/.test(n.data)) s = n; else if (/^ \\/pinpoint:after/.test(n.data)) e = n } return [s, e] }
  let afterFrag = null
  let bar = null
  window.pinpointView = (which) => {
    const [s, e] = marks()
    if (!s || !e) return
    if (which === 'before' && !afterFrag) {
      const r = document.createRange(); r.setStartAfter(s); r.setEndBefore(e)
      afterFrag = r.extractContents()
      s.after(document.getElementById('pinpoint-before').content.cloneNode(true))
    } else if (which === 'after' && afterFrag) {
      const r = document.createRange(); r.setStartAfter(s); r.setEndBefore(e); r.deleteContents()
      s.after(afterFrag); afterFrag = null
    }
    if (bar) for (const b of bar.querySelectorAll('[data-v]')) b.setAttribute('aria-pressed', String(b.dataset.v === which))
  }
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

/** Builds the proposal page from a captured page's HTML (a pin's page, a snapshot, or an earlier proposal). */
export function proposalHtml(page, meta) {
  let html = page.replace(/<script data-pinpoint-[a-z]+>[\s\S]*?<\/script>\s*/g, '').replace(/<script type="application\/json" id="pinpoint-meta">[\s\S]*?<\/script>\s*/g, '')
  // an earlier proposal as the base: start from its After
  const after = new RegExp(`${AFTER_START.replace(/[()]/g, '\\$&')}([\\s\\S]*?)${AFTER_END}[\\s\\S]*?<template id="pinpoint-before">[\\s\\S]*?</template>`).exec(html)
  if (after) html = html.replace(after[0], after[1].trim())
  const m = /<body([^>]*)>([\s\S]*)<\/body>/i.exec(html)
  if (!m) throw new Error('the base page has no <body>')
  const inner = m[2].trim()
  const metaTag = `<script type="application/json" id="pinpoint-meta">${JSON.stringify(meta).replace(/</g, '\\u003c')}</script>`
  const head = html.slice(0, m.index).replace(/<\/head>/i, () => `${metaTag}\n</head>`)
  const body = `<body${m[1]}>\n${AFTER_START}\n${inner}\n${AFTER_END}\n<template id="pinpoint-before">\n${inner}\n</template>\n${SCRIPT}\n</body>`
  return head + body + html.slice(m.index + m[0].length)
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
  const from = opt.from && opt.from !== true ? String(opt.from) : null
  // --from is a captured page (a file), or a route/URL to snapshot now; a file that is not there is an error
  let base = from && !isRouteLike(from) ? resolveFrom(p, from) : null
  if (from && !isRouteLike(from) && !base) throw new Error(`no page "${from}" (looked in .pinpoint/snaps/, .pinpoint/, the repo): pass a captured file, or a route like "#/settings"`)
  if (!base) base = await snapshot(p, cfg, from || (opt.route && opt.route !== true ? String(opt.route) : '/'), {})
  const notes = parseNotes(opt.notes)
  const route = opt.route && opt.route !== true ? unmangleRoute(String(opt.route)) : /<meta name="pinpoint-route" content="([^"]*)"/.exec(readFileSync(base, 'utf8'))?.[1] || '/'
  const meta = { slug, title, route, notes, from: base.replace(p.root, '').replace(/\\/g, '/').replace(/^\//, ''), created: new Date().toISOString() }
  const page = readFileSync(base, 'utf8')
  // one file per variant, each a whole proposal from the same Before
  const files = (variants || [{ id: 'a' }]).map((v) => {
    const f = join(p.dir, variantFile(slug, v.id))
    writeFileSync(f, proposalHtml(page, variants ? { ...meta, variant: v } : meta))
    return f
  })
  upsertItem(s, { slug, title, route, file: `${slug}.html`, from: meta.from, notes, status: 'pending', ready: false, // a draft until the agent has made the change (`ready`)
    variants: variants ? variants.map((v) => ({ ...v, file: variantFile(slug, v.id) })) : undefined })
  writeState(p, s)
  return { slug, file, files }
}
