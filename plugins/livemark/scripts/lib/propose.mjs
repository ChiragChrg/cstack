// `livemark propose`: a captured page → .lavish/livemark/<slug>.html, the HTML preview of one change.
// The page's body stays where it was (so the app's `body > #root` CSS still applies) between
// <!-- livemark:after --> markers: that is what the agent edits. An untouched copy sits in
// <template id="livemark-before">, and a small bar (outside <body>, ignored by Lavish) flips Before/After and
// outlines what changed ([data-livemark-changed]).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { ensureDir, readState, takenSlugs, uniqueSlug, upsertItem, writeState } from './core.mjs'
import { withPin, withoutPin } from './inject.mjs'

export const AFTER_START = '<!-- livemark:after (edit the change here) -->'
export const AFTER_END = '<!-- /livemark:after -->'

const BAR = `<script data-livemark-proposal>(() => {
  const meta = JSON.parse(document.getElementById('livemark-meta').textContent)
  const body = document.body
  const marks = () => { let s = null, e = null; for (const n of body.childNodes) if (n.nodeType === 8) { if (/^ livemark:after/.test(n.data)) s = n; else if (/^ \\/livemark:after/.test(n.data)) e = n } return [s, e] }
  let afterFrag = null
  function show(which) {
    const [s, e] = marks()
    if (!s || !e) return
    if (which === 'before' && !afterFrag) {
      const r = document.createRange(); r.setStartAfter(s); r.setEndBefore(e)
      afterFrag = r.extractContents()
      s.after(document.getElementById('livemark-before').content.cloneNode(true))
    } else if (which === 'after' && afterFrag) {
      const r = document.createRange(); r.setStartAfter(s); r.setEndBefore(e); r.deleteContents()
      s.after(afterFrag); afterFrag = null
    }
    for (const b of root.querySelectorAll('[data-v]')) b.setAttribute('aria-pressed', String(b.dataset.v === which))
  }
  const host = document.createElement('div')
  host.setAttribute('data-lavish-ui', ''); host.setAttribute('data-livemark-ui', '')
  host.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483646'
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = '<style>' +
    '.bar{display:flex;gap:8px;align-items:center;background:#16181d;color:#eee;border:1px solid #f4c95d;border-radius:999px;padding:6px 8px 6px 14px;font:12px/1.3 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);max-width:90vw}' +
    '.t{font-weight:600;max-width:34vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.s{color:#999}' +
    'button{font:inherit;border:1px solid #444;background:#23262d;color:#ddd;border-radius:999px;padding:3px 10px;cursor:pointer}' +
    'button[aria-pressed=true]{background:#f4c95d;color:#111;border-color:#f4c95d}' +
    '.notes{position:absolute;bottom:42px;left:0;right:0;background:#16181d;border:1px solid #444;border-radius:10px;padding:8px 12px;font:12px/1.45 system-ui,sans-serif;color:#ddd;max-height:40vh;overflow:auto}' +
    '.notes li{margin:2px 0} .notes code{color:#f4c95d;font:11px ui-monospace,Consolas,monospace}</style>' +
    '<div class="notes" hidden><ol></ol></div><div class="bar"><span class="t"></span><span class="s">Livemark</span>' +
    '<button data-v="before" aria-pressed="false">Before</button><button data-v="after" aria-pressed="true">After</button>' +
    '<button class="c" aria-pressed="false">Show changes</button><button class="n">Notes</button></div>'
  root.querySelector('.t').textContent = meta.title
  const ol = root.querySelector('ol')
  for (const n of meta.notes || []) { const li = document.createElement('li'); li.textContent = n.note || n.text || ''; if (n.text && n.note) { const c = document.createElement('code'); c.textContent = ' on “' + String(n.text).slice(0, 50) + '”'; li.append(c) } ol.append(li) }
  root.querySelectorAll('[data-v]').forEach((b) => (b.onclick = () => show(b.dataset.v)))
  const style = document.createElement('style')
  style.setAttribute('data-livemark-ui', '')
  style.textContent = 'html.livemark-show-changes [data-livemark-changed]{outline:2px dashed #f4c95d !important;outline-offset:2px !important}'
  document.head.append(style)
  root.querySelector('.c').onclick = (e) => e.currentTarget.setAttribute('aria-pressed', String(document.documentElement.classList.toggle('livemark-show-changes')))
  root.querySelector('.n').onclick = () => { const n = root.querySelector('.notes'); n.hidden = !n.hidden }
  document.documentElement.append(host)
  // a captured page may remember scroll positions
  for (const el of document.querySelectorAll('[data-livemark-scroll-top]')) el.scrollTop = Number(el.getAttribute('data-livemark-scroll-top'))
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

/** Builds the proposal page from a captured page's HTML. */
export function proposalHtml(page, meta) {
  const html = withoutPin(page).replace(/<script data-livemark-proposal>[\s\S]*?<\/script>\s*/g, '')
  const m = /<body([^>]*)>([\s\S]*)<\/body>/i.exec(html)
  if (!m) throw new Error('the base page has no <body>')
  const inner = m[2].trim()
  const metaTag = `<script type="application/json" id="livemark-meta">${JSON.stringify(meta).replace(/</g, '\\u003c')}</script>`
  const head = html.slice(0, m.index).replace(/<\/head>/i, () => `${metaTag}\n</head>`)
  const body = `<body${m[1]}>\n${AFTER_START}\n${inner}\n${AFTER_END}\n<template id="livemark-before">\n${inner}\n</template>\n${BAR}\n</body>`
  return withPin(head + body + html.slice(m.index + m[0].length))
}

export async function propose(p, cfg, opt) {
  const title = String(opt.title || '').trim()
  if (!title) throw new Error('--title is required')
  const s = readState(p)
  const slug = opt.slug && opt.slug !== true ? String(opt.slug) : uniqueSlug(title, takenSlugs(p, s))
  const file = join(ensureDir(p.dir), `${slug}.html`)
  if (existsSync(file) && !opt.force) throw new Error(`${slug}.html exists: edit it (a revision), or pass --force to start it over`)
  const { snapshot, isRouteLike, unmangleRoute } = await import('./snapshot.mjs')
  const from = opt.from && opt.from !== true ? String(opt.from) : null
  // --from is a captured page (a file), or a route/URL to snapshot now; a file that is not there is an error
  let base = from && !isRouteLike(from) ? resolveFrom(p, from) : null
  if (from && !isRouteLike(from) && !base) throw new Error(`no page "${from}" (looked in .lavish/livemark-snaps/, .lavish/livemark/, the repo): pass a captured file, or a route like "#/settings"`)
  if (!base) base = await snapshot(p, cfg, from || (opt.route && opt.route !== true ? String(opt.route) : '/'), {})
  const notes = parseNotes(opt.notes)
  const route = opt.route && opt.route !== true ? unmangleRoute(String(opt.route)) : /<meta name="livemark-route" content="([^"]*)"/.exec(readFileSync(base, 'utf8'))?.[1] || '/'
  const meta = { slug, title, route, notes, from: base.replace(p.root, '').replace(/\\/g, '/').replace(/^\//, ''), created: new Date().toISOString() }
  writeFileSync(file, proposalHtml(readFileSync(base, 'utf8'), meta))
  upsertItem(s, { slug, title, route, file: `${slug}.html`, from: meta.from, notes, status: 'pending' })
  writeState(p, s)
  return { slug, file }
}
