/* livemark pin: Alt+click any element (buttons and inputs too, which Lavish's own annotate mode leaves to the app)
   to say what should change. Queued into the Lavish conversation with the element's selector, text, route and an
   HTML excerpt, so the agent can find it in the source. Lives in a shadow root marked data-lavish-ui. */
(() => {
  if (window.__livemarkPin) return
  window.__livemarkPin = true
  let host, root, box, target

  function cssPath(el) {
    if (!(el instanceof Element)) return ''
    const parts = []
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      const tid = e.getAttribute('data-testid') || e.getAttribute('data-test')
      if (e.id && !/\d{3,}|:/.test(e.id)) { parts.unshift('#' + CSS.escape(e.id)); break }
      if (tid) { parts.unshift(`[data-testid="${tid}"]`); break }
      let s = e.tagName.toLowerCase()
      const cls = [...e.classList].filter((c) => !/^(css|sc|jsx|_)-?[a-z0-9]{5,}$/i.test(c)).slice(0, 2)
      if (cls.length) s += '.' + cls.map((c) => CSS.escape(c)).join('.')
      const sib = e.parentElement ? [...e.parentElement.children].filter((x) => x.tagName === e.tagName) : []
      if (sib.length > 1) s += `:nth-of-type(${sib.indexOf(e) + 1})`
      parts.unshift(s)
      if (parts.length >= 6) break
    }
    return parts.join(' > ')
  }
  function excerpt(el) {
    const c = el.cloneNode(true)
    for (const x of c.querySelectorAll('svg')) x.innerHTML = ''
    return c.outerHTML.replace(/\s+/g, ' ').slice(0, 300)
  }
  function label(el) {
    const t = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ')
    return t.slice(0, 160)
  }
  function ensure() {
    if (host) return
    host = document.createElement('div')
    host.setAttribute('data-lavish-ui', '')
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647'
    root = host.attachShadow({ mode: 'open' })
    root.innerHTML = `<style>
      .ring{position:fixed;border:2px solid #f4c95d;border-radius:4px;box-shadow:0 0 0 9999px rgba(0,0,0,.08);pointer-events:none}
      .box{position:fixed;width:320px;background:#16181d;color:#eee;border:1px solid #f4c95d;border-radius:8px;padding:10px;font:13px/1.4 system-ui,sans-serif;pointer-events:auto;box-shadow:0 8px 30px rgba(0,0,0,.4)}
      .box b{font-weight:600} .box code{font:11px ui-monospace,Consolas,monospace;color:#f4c95d;word-break:break-all}
      textarea{width:100%;box-sizing:border-box;margin:8px 0;min-height:64px;background:#0d0f12;color:#eee;border:1px solid #444;border-radius:6px;padding:6px;font:inherit;resize:vertical}
      .row{display:flex;gap:8px;justify-content:flex-end;align-items:center} .hint{flex:1;color:#999;font-size:11px}
      button{font:inherit;border-radius:6px;padding:4px 10px;border:1px solid #555;background:#23262d;color:#eee;cursor:pointer}
      button.pri{background:#f4c95d;color:#111;border-color:#f4c95d}
      .toast{position:fixed;left:12px;bottom:12px;background:#16181d;color:#eee;border:1px solid #444;border-radius:6px;padding:6px 10px;font:12px system-ui,sans-serif}
    </style><div class="ring" hidden></div><div class="box" hidden></div><div class="toast">Livemark: <b>Alt+click</b> any element (buttons too) to pin a change</div>`
    document.documentElement.appendChild(host)
    box = root.querySelector('.box')
    setTimeout(() => root.querySelector('.toast')?.remove(), 6000)
  }
  function close() {
    if (!root) return
    box.hidden = true
    root.querySelector('.ring').hidden = true
    target = null
  }
  function open(el) {
    ensure()
    target = el
    const r = el.getBoundingClientRect()
    const ring = root.querySelector('.ring')
    Object.assign(ring.style, { left: r.left - 3 + 'px', top: r.top - 3 + 'px', width: r.width + 6 + 'px', height: r.height + 6 + 'px' })
    ring.hidden = false
    const name = el.tagName.toLowerCase()
    const what = label(el)
    box.innerHTML = `<b>Pin &lt;${name}&gt;</b> <code></code><textarea placeholder="What should change here?"></textarea>
      <div class="row"><span class="hint">Enter to queue · Shift+Enter new line</span><button class="x">Cancel</button><button class="pri q">Queue</button></div>`
    box.querySelector('code').textContent = what ? `“${what.slice(0, 60)}”` : ''
    const left = Math.min(Math.max(8, r.left), innerWidth - 336)
    const top = r.bottom + 8 + 190 < innerHeight ? r.bottom + 8 : Math.max(8, r.top - 198)
    Object.assign(box.style, { left: left + 'px', top: top + 'px' })
    box.hidden = false
    const ta = box.querySelector('textarea')
    ta.focus()
    const queue = async () => {
      const note = ta.value.trim()
      if (!note) return ta.focus()
      const page = decodeURIComponent(location.pathname.split('/').pop() || 'index.html')
      const data = {
        livemark: true, page, selector: cssPath(el), tag: name, text: what, route: location.hash || '/',
        html: excerpt(el), rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        viewport: { w: innerWidth, h: innerHeight }, note,
      }
      // the built app: save the page exactly as it is now (dialogs open, text typed) as the proposal's base
      const boot = window.__LIVEMARK
      if (boot?.origin && boot?.token && window.__livemarkCapture) {
        const q = box.querySelector('.q')
        q.disabled = true
        q.textContent = 'Saving page…'
        const stamp = new Date().toISOString().replace(/\D/g, '').slice(2, 14)
        el.setAttribute('data-livemark-pinned', stamp)
        try {
          box.hidden = true
          root.querySelector('.ring').hidden = true
          const html = await window.__livemarkCapture()
          const res = await fetch(`${boot.origin}/__livemark/snapshot?name=pin-${stamp}&token=${encodeURIComponent(boot.token)}`, { method: 'POST', body: html })
          if (res.ok) {
            data.snapshot = (await res.json()).file
            data.pinned = `[data-livemark-pinned="${stamp}"]`
          }
        } catch (err) {
          console.warn('livemark: could not save the page', err)
        } finally {
          el.removeAttribute('data-livemark-pinned')
        }
      }
      if (window.lavish?.queuePrompt) {
        window.lavish.queuePrompt(`Livemark pin on <${name}> ${what ? `"${what.slice(0, 80)}"` : ''} at ${data.route}: ${note}`, { tag: 'livemark-pin', text: note, element: el, data })
      } else console.warn('livemark: open this page through Lavish to queue notes', data)
      close()
    }
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); queue() }
      if (e.key === 'Escape') close()
      e.stopPropagation()
    })
    box.querySelector('.q').onclick = queue
    box.querySelector('.x').onclick = close
  }
  // capture phase, before the app and before Lavish: Alt+click pins instead of acting
  const swallow = (e) => {
    if (!e.altKey || e.button !== 0) return
    if (host && e.composedPath().includes(host)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    // open on pointerup, not click: a disabled button gets pointer events but never a click
    if (e.type !== 'pointerup') return
    const hit = e.target instanceof Element ? e.target : e.target.parentElement
    // a click on a button's icon or label means the button
    open(hit.closest('button,a[href],input,select,textarea,summary,[role=button],[role=tab],[role=menuitem],[role=option],[role=switch],[role=checkbox]') || hit)
  }
  for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) window.addEventListener(t, swallow, true)
  addEventListener('keydown', (e) => { if (e.key === 'Escape') close() }, true)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ensure)
  else ensure()
})()
