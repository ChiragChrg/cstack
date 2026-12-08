/* pinpoint capture: a window's page as it looks right now, as one self-contained HTML string: styles inlined (fonts and
   images in them as data URLs), images and canvases as data URLs, form values kept, no scripts.
   pinpointCapture(win) works on any same-origin window: the workspace calls it on the app's frame at pin time, and
   `pinpoint snapshot` evaluates it in a page over the Chrome DevTools protocol. Uses tag names, not instanceof,
   because objects from another frame fail instanceof. */
async function pinpointCapture(win) {
  const doc = win.document
  const MAX_ASSET = 3 * 1024 * 1024
  const cache = new Map()
  const toDataUrl = (url) => {
    if (!url || url.startsWith('data:')) return Promise.resolve(url)
    if (!cache.has(url))
      cache.set(url, (async () => {
        try {
          const r = await win.fetch(url)
          if (!r.ok) return url
          const b = await r.blob()
          if (b.size > MAX_ASSET) return url
          return await new Promise((res) => { const fr = new win.FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(url); fr.readAsDataURL(b) })
        } catch { return url }
      })())
    return cache.get(url)
  }
  async function inlineCssUrls(css, base) {
    for (const m of [...css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)]) {
      const raw = m[2].trim()
      if (raw.startsWith('data:') || raw.startsWith('#')) continue
      let abs
      try { abs = new URL(raw, base || win.location.href).href } catch { continue }
      css = css.split(m[0]).join(`url("${await toDataUrl(abs)}")`)
    }
    return css
  }
  // 1. every stylesheet's rules, in document order
  const cssParts = []
  for (const sheet of [...doc.styleSheets, ...(doc.adoptedStyleSheets || [])]) {
    const owner = sheet.ownerNode
    if (owner && owner.closest && owner.closest('[data-pinpoint-ui]')) continue
    let text = ''
    try { text = [...sheet.cssRules].map((r) => r.cssText).join('\n') } catch {
      if (sheet.href) { try { text = await (await win.fetch(sheet.href)).text() } catch {} }
    }
    if (!text) continue
    if (sheet.media && sheet.media.mediaText && !/^(all)?$/.test(sheet.media.mediaText)) text = `@media ${sheet.media.mediaText} {\n${text}\n}`
    cssParts.push(await inlineCssUrls(text, sheet.href || win.location.href))
  }
  // 2. the DOM, with live state written into attributes
  const live = [...doc.querySelectorAll('*')]
  const clone = doc.documentElement.cloneNode(true)
  const copies = [...clone.querySelectorAll('*')]
  const jobs = []
  live.forEach((el, i) => {
    const c = copies[i]
    if (!c) return
    const tag = el.tagName
    if (tag === 'INPUT') {
      if (el.type === 'checkbox' || el.type === 'radio') el.checked ? c.setAttribute('checked', '') : c.removeAttribute('checked')
      else if (el.type !== 'file' && el.type !== 'password') c.setAttribute('value', el.value)
    } else if (tag === 'TEXTAREA') c.textContent = el.value
    else if (tag === 'SELECT') [...c.options].forEach((o, k) => (el.options[k]?.selected ? o.setAttribute('selected', '') : o.removeAttribute('selected')))
    else if (tag === 'CANVAS') {
      try { const img = doc.createElement('img'); img.src = el.toDataURL(); img.width = el.width; img.height = el.height; img.style.cssText = el.style.cssText; img.className = el.className; c.replaceWith(img) } catch {}
    } else if (tag === 'IMG') {
      const src = el.currentSrc || el.src
      if (src) jobs.push(toDataUrl(src).then((d) => { c.setAttribute('src', d); c.removeAttribute('srcset'); c.removeAttribute('loading') }))
    } else if (tag === 'DETAILS' && el.open) c.setAttribute('open', '')
    if (el.scrollTop > 0) c.setAttribute('data-pinpoint-scroll-top', String(el.scrollTop))
    const inline = c.getAttribute && c.getAttribute('style')
    if (inline && /url\(/.test(inline)) jobs.push(inlineCssUrls(inline, win.location.href).then((s) => c.setAttribute('style', s)))
  })
  await Promise.all(jobs)
  // 3. drop what must not travel: scripts, stylesheet links (now inlined), Pinpoint's own UI
  clone.querySelectorAll('script,noscript,link[rel~=stylesheet],link[rel=modulepreload],link[rel=preload],style,base,meta[http-equiv],[data-pinpoint-ui],iframe[src^="blob:"]').forEach((n) => n.remove())
  const head = clone.querySelector('head') || clone.insertBefore(doc.createElement('head'), clone.firstChild)
  const style = doc.createElement('style')
  style.setAttribute('data-pinpoint-css', '')
  style.textContent = cssParts.join('\n')
  head.appendChild(style)
  if (!head.querySelector('meta[charset]')) head.insertAdjacentHTML('afterbegin', '<meta charset="utf-8">')
  const route = (win.location.hash || win.location.pathname || '/').replace(/"/g, '&quot;')
  head.insertAdjacentHTML('beforeend', `<meta name="pinpoint-captured" content="${new Date().toISOString()}"><meta name="pinpoint-route" content="${route}"><meta name="pinpoint-viewport" content="${win.innerWidth}x${win.innerHeight}">`)
  return '<!doctype html>\n' + clone.outerHTML
}
if (typeof window !== 'undefined') window.pinpointCapture = pinpointCapture
