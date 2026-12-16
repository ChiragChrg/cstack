// Runs before the workspace in the harness page: a fake of Pinpoint's API and live events, kept in memory, with
// scenarios for every UI state and a dock to switch them, act as the agent, and make the next request fail.
;(() => {
  window.__PP_HARNESS = true
  window.__LM = { token: 'harness', app: 'Acme', source: 'build', fileExt: window.__PP_FILE_EXT }

  // frames: a page of pp/ that has an inline copy loads as srcdoc (same origin as the workspace, even in a sandbox);
  // the workspace keeps using src/getAttribute('src') and never knows
  const FRAMES = window.__PP_FRAMES || {}
  const srcDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src')
  const getAttr = Element.prototype.getAttribute, removeAttr = Element.prototype.removeAttribute
  const inline = (u) => { const k = String(u).replace(/#.*$/, '').replace(/^pp\//, ''); return String(u).startsWith('pp/') && FRAMES[k] != null ? FRAMES[k] : null }
  Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
    configurable: true,
    get() { return this.__ppSrc ?? srcDesc.get.call(this) },
    set(v) {
      const doc = inline(v)
      if (doc == null) { this.__ppSrc = undefined; removeAttr.call(this, 'srcdoc'); return srcDesc.set.call(this, v) }
      this.__ppSrc = String(v)
      removeAttr.call(this, 'src')
      this.srcdoc = doc
    },
  })
  Element.prototype.getAttribute = function (n) { return this instanceof HTMLIFrameElement && n === 'src' && this.__ppSrc !== undefined ? this.__ppSrc : getAttr.call(this, n) }
  Element.prototype.removeAttribute = function (n) { if (this instanceof HTMLIFrameElement && n === 'src') { this.__ppSrc = undefined; removeAttr.call(this, 'srcdoc') } return removeAttr.call(this, n) }

  // the dock's choices live in the address's hash: storage is off in a sandboxed frame
  const hashGet = (k) => new URLSearchParams(location.hash.slice(1)).get(k)
  const hashSet = (k, v) => { const q = new URLSearchParams(location.hash.slice(1)); q.set(k, v); location.hash = q.toString() }
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString()
  const clone = (x) => JSON.parse(JSON.stringify(x))
  let seq = 100
  const nid = (p) => p + ++seq

  // ---------- scenarios ----------
  const PIN = { kind: 'pin', page: 'app', route: '#/projects', tag: 'button', text: 'Export', selector: 'main > div.bar > button.btn', html: '<button class="btn">Export</button>' }
  // numbered like the server does it: once, never reused
  let itemN = 0
  const item = (slug, title, extra = {}) => ({ n: ++itemN, slug, title, route: '#/projects', file: slug + '.html', from: '.pinpoint/snaps/pin-x.html', notes: [{ note: title }], status: 'pending', ready: true, updated: ago(30), ...extra })
  const VARIANTS = [{ id: 'a', label: 'Illustration', file: 'archive-empty-state.html' }, { id: 'b', label: 'Two actions', file: 'archive-empty-state.b.html' }, { id: 'c', label: 'Inline tips', file: 'archive-empty-state.c.html' }]
  const CAPTURE = { id: 'c1', file: 'cap-demo.html', from: 'url', url: 'https://staging.acme.dev/#/settings', label: 'staging.acme.dev/#/settings · Acme', at: ago(50) }
  const everything = () => ({
    items: [
      // each made from a sent note (propose --ids keeps its id): the conversation links to them
      item('projects-quieter-export', 'Projects: quieter Export button', { notes: [{ id: 'n1', note: 'Make this quieter, it competes with New project' }] }),
      item('settings-save-right', 'Settings: Save on the right', { route: '#/settings', ready: false, notes: [{ id: 'n10', note: 'Also look at this' }] }),
      item('archive-empty-state', 'Archive: friendlier empty state', { route: '#/empty', variants: clone(VARIANTS), notes: [{ id: 'n9', note: 'Use the guide\'s colours everywhere' }, { id: 'n11', note: 'Explain what goes here' }] }),
      item('projects-new-button-label', 'Projects: "New project" → "Create"'),
      item('projects-status-colours', 'Projects: status colours', { notes: [{ note: 'Paused should read as grey, not yellow' }, { note: 'Use the brand green for Active and keep the contrast above 4.5:1 on the white table background' }] }),
      item('settings-plan-select', 'Settings: plan as cards', { chosen: 'b', variants: [{ id: 'a', label: 'Cards', file: 'settings-plan-select.html' }, { id: 'b', label: 'Radio list', file: 'settings-plan-select.b.html' }], status: 'implemented', archived: ago(200), updated: ago(200) }),
      item('projects-old-header', 'Projects: header spacing', { status: 'discarded', archived: ago(2000), updated: ago(2000) }),
    ],
    notes: [
      { id: 'n1', ref: '1.1', status: 'delivered', created: ago(40), sent: ago(40), ...PIN, note: 'Make this quieter, it competes with New project', images: ['.pinpoint/shots/mock-1.svg'] },
      { id: 'n9', ref: '3.1', status: 'delivered', created: ago(25), sent: ago(25), kind: 'message', page: 'app', route: '#/projects', note: 'Here is the brand guide and the error log from staging. Use the guide\'s colours everywhere.', files: [{ path: '.pinpoint/files/n9-1-brand-guide.pdf', name: 'brand-guide.pdf', size: 812, type: 'application/pdf' }, { path: '.pinpoint/files/n9-2-errors.log', name: 'errors.log', size: 154, type: 'text/plain' }] },
      // grouped with n9 into preview #3: each note keeps a number of its own
      { id: 'n11', ref: '3.2', status: 'delivered', created: ago(24), sent: ago(24), ...PIN, route: '#/empty', tag: 'h1', text: 'Archive', note: 'Explain what goes here' },
      { id: 'n12', status: 'delivered', created: ago(22), sent: ago(22), kind: 'message', page: 'archive-empty-state', slug: 'archive-empty-state', note: 'Is the dev server on the new branch?' },
      { id: 'n10', ref: '2.1', status: 'sent', created: ago(3), sent: ago(3), kind: 'message', page: 'projects-quieter-export', slug: 'projects-quieter-export', note: 'Also look at this', files: [{ path: '.pinpoint/files/n10-1-a-very-long-file-name-for-the-quarterly-design-review-final-v3.md', name: 'a-very-long-file-name-for-the-quarterly-design-review-final-v3.md', size: 23, type: 'text/markdown' }], images: ['.pinpoint/shots/ref-2.svg'] },
      { id: 'a1', status: 'queued', created: ago(1), kind: 'action', action: 'modify', slug: 'projects-new-button-label', title: 'Projects: "New project" → "Create"', note: 'Keep the plus icon' },
      { id: 'a2', status: 'sent', created: ago(2), sent: ago(2), kind: 'action', action: 'approve', slug: 'projects-status-colours', title: 'Projects: status colours' },
      { id: 'n20', status: 'queued', created: ago(1), ...PIN, tag: 'table', text: '', note: 'Rows feel cramped, more padding', selector: 'main > table' },
      // pointed on preview #3 while it was open: listed on its card, under Modify
      { id: 'n24', status: 'queued', created: ago(1), kind: 'pin-preview', page: 'archive-empty-state', slug: 'archive-empty-state', variant: 'a', route: '#/empty', tag: 'button', text: 'Browse templates', selector: 'main > div.empty > button', note: 'Make this the primary button' },
      { id: 'n25', status: 'queued', created: ago(1), kind: 'pin-preview', page: 'archive-empty-state', slug: 'archive-empty-state', variant: 'a', route: '#/empty', tag: 'p', text: 'No archived projects yet.', selector: 'main > div.empty > p', note: 'Friendlier wording' },
      { id: 'n21', status: 'queued', created: ago(1), kind: 'area', page: 'app', route: '#/projects', tag: 'div', selector: 'main > div.bar', note: 'Align these with the table edge', elements: [{ tag: 'button', text: 'New project', selector: 'main > div.bar > button.btn.pri' }, { tag: 'button', text: 'Export', selector: 'main > div.bar > button.btn' }] },
      { id: 'n22', status: 'queued', created: ago(1), kind: 'message', page: 'app', route: '#/projects', note: 'And can the whole page use the brand font?', images: ['.pinpoint/shots/mock-1.svg'], files: [{ path: '.pinpoint/files/n9-1-brand-guide.pdf', name: 'brand-guide.pdf', size: 812, type: 'application/pdf' }] },
    ],
    messages: [
      { id: 'm1', from: 'claude', at: ago(35), text: 'Preview ready: Projects: quieter Export button. Approve, Modify or Discard it under Previews.' },
      { id: 'm2', from: 'claude', at: ago(20), text: 'Read the brand guide: the accent is #5b5bd6, the log shows the owners request timing out (not a UI bug).' },
    ],
    captures: [clone(CAPTURE)],
  })
  const LONG = 'A really long message without spaces: https://staging.acme.dev/projects/website-refresh/settings/integrations/slack?tab=notifications&filter=all and more text after it so it wraps across several lines in the panel.'
  const SCENARIOS = {
    'Everything at once': { state: everything },
    'First run (empty)': { state: () => ({ items: [], notes: [], messages: [], captures: [] }) },
    'Queued only (nothing sent yet)': { state: () => ({ ...everything(), notes: everything().notes.filter((n) => n.status === 'queued' && n.kind !== 'action'), messages: [], items: [] }) },
    'Long conversation': { state: () => ({ items: [], captures: [], notes: Array.from({ length: 18 }, (_, i) => ({ id: 'l' + i, status: 'delivered', created: ago(200 - i * 10), sent: ago(200 - i * 10), ...(i % 3 ? PIN : { kind: 'message', page: 'app' }), note: i === 4 ? LONG : 'Note ' + (i + 1) + ': tighten the spacing here' })), messages: Array.from({ length: 18 }, (_, i) => ({ id: 'lm' + i, from: 'claude', at: ago(195 - i * 10), text: i === 6 ? LONG : 'Done, preview ' + (i + 1) + ' is ready.' })) }) },
    'Previews in every state': { state: () => ({ ...everything(), notes: everything().notes.filter((n) => n.kind === 'action') }), panel: 'previews' },
    'No app yet (nothing on the stage)': { state: () => ({ ...everything(), captures: [] }), hasBuild: false, source: 'snapshot' },
    'App failed to load': { state: everything, appIssue: { kind: 'status', detail: 'The app answered 502 Bad Gateway.' } },
    // Connected / Disconnect: the dev server Pinpoint started (stopped on Disconnect), one starting, one already running
    'Dev server (Pinpoint started it)': { state: everything, dev: { startedApp: true } },
    'Dev server starting': { state: everything, dev: { startedApp: true, upIn: 6000 } },
    'Dev server already running': { state: everything, dev: { startedApp: false } },
  }

  // ---------- the fake server ----------
  let S, opts
  const blobs = {} // name → data URL, for files "uploaded" here
  let failNext = false, autoAgent = true
  const streams = new Set()
  class FakeEventSource {
    constructor() { this.h = {}; streams.add(this) }
    addEventListener(t, f) { (this.h[t] ||= []).push(f) }
    emit(t, d) { for (const f of this.h[t] || []) f({ data: JSON.stringify(d) }) }
    close() { streams.delete(this) }
  }
  window.EventSource = FakeEventSource
  const changed = (files = []) => setTimeout(() => { for (const s of streams) s.emit('change', { files }) }, 0)
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const safe = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80)
  const sizeOf = (dataUrl) => Math.floor(((String(dataUrl).split(',')[1] || '').length * 3) / 4)

  async function api(path, method, body) {
    if (failNext && method !== 'GET') { failNext = false; drawDock(); return reply(500, { error: 'simulated failure (harness)' }) }
    if (path === 'state') {
      const dev = opts.dev
      return reply(200, { ...S, captureDefaults: { url: null, port: null }, source: opts.source || 'build', mode: dev ? 'dev' : 'build', appIssue: opts.appIssue || null, devUrl: dev ? 'http://localhost:5173' : null, devUp: dev ? Date.now() >= opts.upAt : null, startedApp: !!dev?.startedApp, hasBuild: opts.hasBuild !== false })
    }
    if (path === 'stop') return reply(200, { at: new Date().toISOString(), stoppedApp: !!opts.dev?.startedApp })
    if (path === 'notes' && method === 'POST') {
      const id = nid('n')
      const images = (body.images || []).slice(0, 4).map((img, i) => { const name = `${id}-${i + 1}-${safe(img.name) || 'shot'}.jpg`; blobs['shots/' + name] = img.dataUrl; return '.pinpoint/shots/' + name })
      const files = (body.files || []).slice(0, 6).map((f, i) => { const name = `${id}-${i + 1}-${safe(f.name) || 'file'}`; blobs['files/' + name] = f.dataUrl; return { path: '.pinpoint/files/' + name, name: f.name, size: sizeOf(f.dataUrl), type: (/^data:([^;,]+)/.exec(f.dataUrl) || [])[1] || '' } })
      const { capture, images: _i, files: _f, ...rest } = body
      const note = { id, status: 'queued', created: new Date().toISOString(), ...rest, ...(capture ? { snapshot: `.pinpoint/snaps/pin-${id}.html` } : {}), ...(images.length ? { images } : {}), ...(files.length ? { files } : {}) }
      const about = (n) => [n.kind, n.slug, n.action === 'modify', n.action === 'modify' && n.variant].join()
      if (note.kind === 'action') S.notes = S.notes.filter((n) => !(n.status === 'queued' && about(n) === about(note)))
      S.notes.push(note); changed(); return reply(200, note)
    }
    const m = /^notes\/(\w+)$/.exec(path)
    if (m) {
      const i = S.notes.findIndex((n) => n.id === m[1] && n.status === 'queued')
      if (i < 0) return reply(404, { error: 'not a queued note' })
      if (method === 'DELETE') S.notes.splice(i, 1)
      else S.notes[i] = { ...S.notes[i], note: String(body.note ?? '') }
      changed(); return reply(200, {})
    }
    const d = /^previews\/([a-z0-9-]+)\/(discard|restore)$/.exec(path)
    if (d) {
      const it = S.items.find((x) => x.slug === d[1])
      if (!it) return reply(404, { error: `no preview "${d[1]}"` })
      const now = new Date().toISOString()
      it.status = d[2] === 'restore' ? 'pending' : 'discarded'; it.updated = now
      if (it.status === 'discarded') { it.archived = now; S.notes = S.notes.filter((n) => !(n.status === 'queued' && n.kind === 'action' && n.slug === it.slug)) } else delete it.archived
      changed(); return reply(200, it)
    }
    if (path === 'send') {
      const off = (n) => n.kind !== 'message' && S.items.some((x) => x.slug === n.slug && x.status === 'discarded')
      const q = S.notes.filter((n) => n.status === 'queued' && (!body?.ids || body.ids.includes(n.id)) && !off(n))
      for (const n of q) {
        n.status = 'sent'; n.sent = new Date().toISOString()
        // numbered as core.mjs numberRequests does it
        const it = n.kind !== 'message' && n.action !== 'approve' && S.items.find((x) => x.slug === n.slug)
        if (it) n.ref = it.n + '.' + (1 + Math.max(0, ...S.notes.filter((x) => x.ref?.split('.')[0] === String(it.n)).map((x) => Number(x.ref.split('.')[1] || 0))))
      }
      changed()
      if (autoAgent && q.length) {
        setTimeout(() => { for (const n of S.notes) if (n.status === 'sent') { n.status = 'delivered'; n.delivered = new Date().toISOString() } changed() }, 900)
        if (q.some((n) => n.kind === 'message' || !n.slug)) setTimeout(() => agentSays(`Got ${q.length} item${q.length === 1 ? '' : 's'}${q.some((n) => n.files?.length) ? ', with files' : ''}. (simulated agent)`), 1800)
        // notes on an open preview, or a Modify: the same preview is edited and comes back ready, as the skill says
        const edited = [...new Set(q.filter((n) => n.slug && (n.kind !== 'action' || n.action === 'modify')).map((n) => n.slug))]
        for (const slug of edited) {
          setTimeout(() => { const it = S.items.find((x) => x.slug === slug); if (it) { it.updated = new Date().toISOString(); agentSays('Updated the preview "' + (it.title || slug) + '" with your notes: same preview, not a new one.') } }, 5000)
        }
      }
      return reply(200, { sent: q.length })
    }
    if (path === 'shots') {
      const id = nid('s')
      const images = (body.images || []).map((img, i) => { const name = `${id}-${i + 1}-${safe(img.name) || 'shot'}.jpg`; blobs['shots/' + name] = img.dataUrl; return '.pinpoint/shots/' + name })
      S.notes.push({ id, status: 'queued', created: new Date().toISOString(), kind: 'shot', note: body.note || '', where: body.where || '', images }); changed(); return reply(200, {})
    }
    if (path === 'capture') {
      const cap = { ...CAPTURE, id: nid('c'), from: body.url ? 'url' : 'port', url: body.url || null, port: body.port || undefined, label: (body.url ? body.url.replace(/^https?:\/\//, '') : 'port ' + body.port) + ' · Acme', at: new Date().toISOString() }
      S.captures.unshift(cap); changed(); return reply(200, cap)
    }
    return reply(404, { error: 'not in the harness: ' + path })
  }
  const realFetch = window.fetch.bind(window)
  window.fetch = async (url, init = {}) => {
    const m = /pp\/api\/(.+)$/.exec(String(url))
    if (!m) return realFetch(url, init)
    let body = null
    try { body = init.body ? JSON.parse(init.body) : null } catch {}
    return api(m[1], (init.method || 'GET').toUpperCase(), body)
  }
  // pictures and files made here have no file behind them: point their links and thumbnails at the data
  new MutationObserver(() => {
    for (const el of document.querySelectorAll('img[src*="pp/shots/"], a[href*="pp/shots/"], a[href*="pp/files/"]')) {
      const attr = el.tagName === 'IMG' ? 'src' : 'href'
      const key = decodeURIComponent(el.getAttribute(attr).split('pp/')[1] || '')
      if (blobs[key]) el.setAttribute(attr, blobs[key])
    }
  }).observe(document.documentElement, { subtree: true, childList: true })

  // ---------- the agent ----------
  function agentSays(text) { S.messages.push({ id: nid('m'), from: 'claude', at: new Date().toISOString(), text }); changed() }
  function agentPreview() {
    const free = ['projects-quieter-export', 'settings-save-right', 'projects-new-button-label', 'projects-status-colours'].find((s) => !S.items.some((x) => x.slug === s && x.status === 'pending'))
    if (!free) return agentSays('(harness: every sample preview is already open)')
    S.items = S.items.filter((x) => x.slug !== free)
    // made from the latest sent note that has no preview yet, as `propose --ids` would
    const from = S.notes.filter((n) => n.status !== 'queued' && n.kind !== 'action' && !n.slug && !S.items.some((x) => (x.notes || []).some((m) => m.id === n.id))).pop()
    S.items.push(item(free, free.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase()), { updated: new Date().toISOString(), notes: from ? [{ id: from.id, note: from.note }] : [] }))
    agentSays('Preview ready: ' + free + '. Approve, Modify or Discard it under Previews.')
  }
  function agentDraft() {
    S.items = S.items.filter((x) => x.slug !== 'settings-save-right')
    S.items.push(item('settings-save-right', 'Settings: Save on the right', { route: '#/settings', ready: false, updated: new Date().toISOString() }))
    changed(); setTimeout(() => { const it = S.items.find((x) => x.slug === 'settings-save-right'); if (it) { it.ready = true; changed() } }, 4000)
  }

  // ---------- the dock ----------
  let dock
  function load(name) {
    const sc = SCENARIOS[name]
    itemN = 0; S = sc.state(); opts = { hasBuild: sc.hasBuild, source: sc.source, appIssue: sc.appIssue, dev: sc.dev, upAt: Date.now() + (sc.dev?.upIn || 0) }
    window.__LM.source = opts.source || 'build'
    hashSet('scenario', name)
    changed()
    if (sc.panel) setTimeout(() => document.querySelector(`.ptab[data-p="${sc.panel}"]`)?.click(), 50)
  }
  function setWidth(px) { document.documentElement.style.setProperty('--pp-panel', px + 'px'); hashSet('w', px) }
  function drawDock() {
    if (!dock) return
    dock.querySelector('[data-k=fail]').setAttribute('aria-pressed', String(failNext))
    dock.querySelector('[data-k=auto]').setAttribute('aria-pressed', String(autoAgent))
  }
  function buildDock() {
    const st = document.createElement('style')
    st.textContent = `.main{grid-template-columns:minmax(0,1fr) var(--pp-panel,360px)!important}
      .pp-dock{position:fixed;left:12px;bottom:12px;z-index:2147483000;width:250px;background:#1a1530;border:1px solid #6d5bd0;border-radius:12px;padding:10px;color:#e8e4ff;font:12px/1.4 system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.5)}
      .pp-dock.min{width:auto} .pp-dock.min .pp-b{display:none}
      .pp-dock h4{margin:0;display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;user-select:none} .pp-dock h4 i{font-style:normal;color:#a99cf0;margin-left:auto}
      .pp-dock label{display:block;color:#b8b0e8;margin:8px 0 3px} .pp-dock select,.pp-dock input[type=range]{width:100%}
      .pp-dock select{background:#0f0c1f;color:#e8e4ff;border:1px solid #4b3f8f;border-radius:6px;padding:4px}
      .pp-row{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px} .pp-row button{flex:1 1 auto;background:#2a2250;color:#e8e4ff;border:1px solid #4b3f8f;border-radius:6px;padding:4px 6px;font:inherit;cursor:pointer}
      .pp-row button:hover{background:#352b66} .pp-row button[aria-pressed=true]{background:#6d5bd0;border-color:#8b7bf0}
      .pp-note{color:#8f86c4;margin-top:8px;font-size:11px}`
    document.head.append(st)
    dock = document.createElement('div')
    dock.className = 'pp-dock'
    dock.innerHTML = `<h4><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2"/><path d="M6.453 15h11.094"/><path d="M8.5 2h7"/></svg> Pinpoint harness <i>hide</i></h4><div class="pp-b">
      <label>Scenario</label><select>${Object.keys(SCENARIOS).map((k) => `<option>${k}</option>`).join('')}</select>
      <label>Panel width <span data-k="w"></span></label><input type="range" min="260" max="520" step="10">
      <label>Act as the agent</label><div class="pp-row"><button data-a="reply">Reply</button><button data-a="preview">Preview ready</button><button data-a="draft">Preview drafting</button><button data-a="seen">Mark seen</button></div>
      <label>Server</label><div class="pp-row"><button data-k="auto" title="After Send: mark seen and reply">Auto agent</button><button data-k="fail" title="The next write answers 500">Fail next request</button><button data-a="reset">Reset</button></div>
      <div class="pp-note">Fake server in this page: nothing is saved or sent anywhere. Connect always brings in the Settings page.</div></div>`
    document.body.append(dock)
    const sel = dock.querySelector('select'), range = dock.querySelector('input')
    sel.value = SCENARIOS[hashGet('scenario')] ? hashGet('scenario') : Object.keys(SCENARIOS)[0]
    range.value = hashGet('w') || 360
    const showW = () => { dock.querySelector('[data-k=w]').textContent = range.value + 'px'; setWidth(range.value) }
    showW()
    // a new scenario starts from a fresh page, as the workspace would open in that state
    sel.onchange = () => { hashSet('scenario', sel.value); location.reload() }
    range.oninput = showW
    dock.querySelector('h4').onclick = () => { dock.classList.toggle('min'); dock.querySelector('h4 i').textContent = dock.classList.contains('min') ? 'show' : 'hide' }
    dock.onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return
      const a = b.dataset.a, k = b.dataset.k
      if (a === 'reply') agentSays('Done: tightened the row padding to 12px and kept the header as it was. (simulated agent)')
      if (a === 'preview') agentPreview()
      if (a === 'draft') agentDraft()
      if (a === 'seen') { for (const n of S.notes) if (n.status === 'sent') n.status = 'delivered'; changed() }
      if (a === 'reset') { hashSet('scenario', sel.value); location.reload() }
      if (k === 'fail') failNext = !failNext
      if (k === 'auto') autoAgent = !autoAgent
      drawDock()
    }
    drawDock()
  }
  load(SCENARIOS[hashGet('scenario')] ? hashGet('scenario') : Object.keys(SCENARIOS)[0])
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildDock)
  else buildDock()
})()
