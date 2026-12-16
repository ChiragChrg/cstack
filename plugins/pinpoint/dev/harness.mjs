#!/usr/bin/env node
// The workspace UI with no server: builds templates/workspace.html into a folder that any static server (lavish-axi,
// `npx serve`) can show, with an in-memory fake of Pinpoint's API, a small fake app to point at, real previews
// (made by proposalHtml from that app) and a dock to switch between UI states, simulate the agent and force errors.
// Use it to look for UI bugs in every state without an agent or an app:
//   node plugins/pinpoint/dev/harness.mjs [--out .lavish/pinpoint-ui]   then   npx -y lavish-axi <out>/index.html
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { exportHtml, proposalHtml, variantFile } from '../scripts/lib/propose.mjs'
import { FILE_EXT } from '../scripts/lib/serve.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const TEMPLATES = join(HERE, '..', 'templates')
const outArg = process.argv.indexOf('--out')
const OUT = resolve(outArg > 0 ? process.argv[outArg + 1] : '.lavish/pinpoint-ui')
const PP = join(OUT, 'pp')

// ---- the fake app: hash routes, a table, a form, a dialog, enough to point at ----
const APP = `<!doctype html>
<html><head><meta charset="utf-8"><title>Acme</title><style>
  *{box-sizing:border-box} body{margin:0;font:14px/1.5 system-ui,sans-serif;background:#f6f7fb;color:#1d2433}
  .top{display:flex;align-items:center;gap:18px;padding:12px 24px;background:#fff;border-bottom:1px solid #e4e7ef}
  .top b{font-size:16px} .top a{color:#4a5368;text-decoration:none} .top a.on{color:#4f46e5;font-weight:600}
  main{max-width:880px;margin:24px auto;padding:0 24px} h1{font-size:22px;margin:0 0 4px} p.sub{color:#6b7287;margin:0 0 18px}
  .bar{display:flex;gap:8px;margin-bottom:14px} .btn{border:1px solid #d5d9e4;background:#fff;border-radius:8px;padding:7px 14px;font:inherit;cursor:pointer}
  .btn.pri{background:#4f46e5;border-color:#4f46e5;color:#fff}
  table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e4e7ef;border-radius:10px;overflow:hidden}
  th,td{text-align:left;padding:10px 14px;border-bottom:1px solid #eef0f5} th{font-size:12px;color:#6b7287;text-transform:uppercase}
  .badge{display:inline-block;padding:1px 8px;border-radius:99px;font-size:12px;background:#e8f7ee;color:#167a43} .badge.off{background:#f1f2f6;color:#6b7287}
  .empty{background:#fff;border:1px dashed #cfd4e0;border-radius:10px;padding:36px;text-align:center;color:#6b7287}
  form{background:#fff;border:1px solid #e4e7ef;border-radius:10px;padding:18px;display:grid;gap:12px;max-width:460px}
  label{display:grid;gap:4px;font-size:13px;color:#4a5368} input,select{font:inherit;padding:7px 10px;border:1px solid #d5d9e4;border-radius:8px}
  dialog{border:0;border-radius:12px;padding:20px;box-shadow:0 20px 60px rgba(0,0,0,.25)}
</style></head><body>
<div class="top"><b>Acme</b><a href="#/projects">Projects</a><a href="#/settings">Settings</a><a href="#/empty">Archive</a></div>
<main id="root"></main>
<dialog id="dlg"><h3 style="margin-top:0">New project</h3><label>Name <input value="Website refresh"></label><div class="bar" style="margin:14px 0 0;justify-content:flex-end"><button class="btn" onclick="dlg.close()">Cancel</button><button class="btn pri" onclick="dlg.close()">Create</button></div></dialog>
<script>
const views = {
  '#/projects': '<h1>Projects</h1><p class="sub">Everything your team is working on.</p><div class="bar"><button class="btn pri" onclick="dlg.showModal()">New project</button><button class="btn">Export</button></div><table><tr><th>Name</th><th>Owner</th><th>Status</th></tr><tr><td>Website refresh</td><td>Priya</td><td><span class="badge">Active</span></td></tr><tr><td>Billing v2</td><td>Marco</td><td><span class="badge">Active</span></td></tr><tr><td>Old onboarding</td><td>Sam</td><td><span class="badge off">Paused</span></td></tr></table>',
  '#/settings': '<h1>Settings</h1><p class="sub">Your workspace.</p><form onsubmit="return false"><label>Workspace name <input value="Acme"></label><label>Plan <select><option>Team</option><option>Business</option></select></label><button class="btn pri" style="justify-self:start">Save changes</button></form>',
  '#/empty': '<h1>Archive</h1><p class="sub">Finished projects.</p><div class="empty">No archived projects yet.<br><button class="btn" style="margin-top:12px">Browse templates</button></div>',
}
const go = () => { const h = views[location.hash] ? location.hash : '#/projects'; document.getElementById('root').innerHTML = views[h]; for (const a of document.querySelectorAll('.top a')) a.classList.toggle('on', a.getAttribute('href') === h) }
addEventListener('hashchange', go); go()
</script></body></html>`

// a page as Pinpoint captures it: the route's markup, no scripts, the pinned element marked
function captured(route, pin) {
  const views = { '#/projects': /'#\/projects': '([^']*)'/, '#/settings': /'#\/settings': '([^']*)'/, '#/empty': /'#\/empty': '([^']*)'/ }
  let inner = views[route].exec(APP)[1]
  if (pin) inner = inner.replace(pin, (m) => m.replace(/^<(\w+)/, '<$1 data-pinpoint-pinned=""'))
  return APP.replace(/<script>[\s\S]*<\/script>/, '').replace('<main id="root"></main>', `<main id="root">${inner}</main>`).replace('</head>', `<meta name="pinpoint-route" content="${route}"></head>`)
}

// ---- the previews: real proposals, with their After changed the way an agent would ----
// adds attributes to the element whose text follows its opening tag (`<tag\n …>Text`), and can change the text
const mark = (h, text, attrs, to = text) => h.replace(new RegExp(`(<\\w+\\n[^>]*)>${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}<`), `$1 data-pinpoint-changed="" ${attrs}>${to}<`)
const PREVIEWS = [
  { slug: 'projects-quieter-export', title: 'Projects: quieter Export button', route: '#/projects', pin: '<button class="btn">Export</button>', change: (h) => mark(h, 'Export', 'style="border-color:transparent;color:#6b7287"') },
  { slug: 'settings-save-right', title: 'Settings: Save on the right', route: '#/settings', pin: '<button class="btn pri" style="justify-self:start">Save changes</button>', change: (h) => h.replace('justify-self:start"', 'justify-self:end"').replace(/(<button\n[^>]*)>Save changes</, '$1 data-pinpoint-changed="">Save changes<') },
  { slug: 'archive-empty-state', title: 'Archive: friendlier empty state', route: '#/empty', variants: [['a', 'Illustration'], ['b', 'Two actions'], ['c', 'Inline tips']], pin: '<div class="empty">',
    change: (h, v) => h.replace('No archived projects yet.', { a: '<div data-pinpoint-changed="" style="font-size:40px">🗂️</div>Nothing archived yet', b: 'Nothing archived yet<div data-pinpoint-changed="" style="margin-top:10px"><button class="btn pri">Archive a project</button></div>', c: 'Nothing archived yet<p data-pinpoint-changed="" style="font-size:12px">Tip: finished projects move here after 30 days.</p>' }[v]) },
  { slug: 'projects-new-button-label', title: 'Projects: "New project" → "Create"', route: '#/projects', pin: '<button class="btn pri" onclick="dlg.showModal()">New project</button>', change: (h) => mark(h, 'New project', '', 'Create') },
  { slug: 'projects-status-colours', title: 'Projects: status colours', route: '#/projects', pin: '<span class="badge off">Paused</span>', change: (h) => mark(h, 'Paused', 'style="background:#fff4e0;color:#a15c00"') },
  { slug: 'settings-plan-select', title: 'Settings: plan as cards', route: '#/settings', variants: [['a', 'Cards'], ['b', 'Radio list']], pin: '<select>', change: (h) => h },
]

const FILES = {
  'shots/mock-1.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#eef0ff"/><rect x="20" y="20" width="180" height="22" rx="4" fill="#4f46e5"/><rect x="20" y="60" width="280" height="12" rx="3" fill="#c9cdf8"/><rect x="20" y="82" width="240" height="12" rx="3" fill="#c9cdf8"/><text x="20" y="180" font-family="sans-serif" font-size="14" fill="#4f46e5">mock-up</text></svg>`,
  'shots/ref-2.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#fff6e6"/><circle cx="160" cy="90" r="40" fill="#f5a524"/><text x="20" y="180" font-family="sans-serif" font-size="14" fill="#a15c00">reference</text></svg>`,
  'files/n9-1-brand-guide.pdf': '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 120]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj 4 0 obj<</Length 44>>stream\nBT /F1 18 Tf 20 60 Td (Acme brand guide) Tj ET\nendstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF',
  'files/n9-2-errors.log': '2026-12-09T10:12:03Z ERROR projects: failed to load owners (timeout after 5000ms)\n2026-12-09T10:12:09Z WARN  retrying owners request (1/3)\n',
  'files/n10-1-a-very-long-file-name-for-the-quarterly-design-review-final-v3.md': '# Review\n\n- tighter table rows\n',
}

// Lavish shows the page in a sandboxed frame with no origin of its own: the workspace could not reach into a frame
// loaded from a URL, nor fetch. So every page a frame shows is also inlined (one file, Before and styles included)
// and loaded as srcdoc, which shares the workspace's origin.
const FRAMES = {}
// clear what this script writes, not the folder itself (a server may be serving from it)
rmSync(PP, { recursive: true, force: true })
rmSync(join(OUT, 'index.html'), { force: true })
const write = (rel, data) => { const f = join(PP, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, data) }
write('app/index.html', APP)
write('capture.js', readFileSync(join(TEMPLATES, 'capture.js')))
write('snaps/cap-demo.html', captured('#/settings'))
for (const [rel, data] of Object.entries(FILES)) write(rel, data)
for (const pv of PREVIEWS) {
  const page = captured(pv.route, pv.pin)
  for (const [id, label] of pv.variants || [['a']]) {
    const { html, before, res } = proposalHtml(page, { slug: pv.slug, title: pv.title, route: pv.route, notes: [], ...(pv.variants ? { variant: { id, label } } : {}) })
    write(`p/${variantFile(pv.slug, id)}`, pv.change(html, id))
    FRAMES[`p/${variantFile(pv.slug, id)}`] = () => exportHtml({ dir: join(PP, 'p') }, pv.change(html, id))
    write(`p/before/${pv.slug}.html`, before)
    for (const [name, data] of res) write(`p/res/${name}`, data)
  }
}

FRAMES['app/index.html'] = () => APP
FRAMES['snaps/cap-demo.html'] = () => captured('#/settings')
const frames = Object.fromEntries(Object.entries(FRAMES).map(([k, f]) => [k, f()]))

// ---- the workspace, pointed at pp/ and at the fake API ----
let ws = readFileSync(join(TEMPLATES, 'workspace.html'), 'utf8')
const swap = (a, b) => { if (!ws.includes(a)) throw new Error(`harness: workspace.html no longer has ${JSON.stringify(a)}: update dev/harness.mjs`); ws = ws.split(a).join(b) }
swap("S.hasBuild ? '/' : null", "S.hasBuild ? 'pp/app/index.html#/projects' : null")
swap('if (framed) {', 'if (framed && !window.__PP_HARNESS) {')
swap('away = frame.contentWindow.location.origin !== location.origin', 'away = !window.__PP_HARNESS && frame.contentWindow.location.origin !== location.origin')
swap('<html lang="en">', '<html lang="en" data-lavish-annotate="off">')
swap('/__pinpoint/', 'pp/')
swap('<script src="pp/capture.js"></script>', `<script>\nwindow.__PP_FILE_EXT = ${JSON.stringify([...FILE_EXT])}\nwindow.__PP_FRAMES = ${JSON.stringify(frames).replace(/</g, '\\u003c')}\n${readFileSync(join(HERE, 'harness-client.js'), 'utf8')}\n</script>\n<script src="pp/capture.js"></script>`)
writeFileSync(join(OUT, 'index.html'), ws)
console.log(`harness: ${join(OUT, 'index.html')}  (open it with: npx -y lavish-axi "${join(OUT, 'index.html')}")`)
