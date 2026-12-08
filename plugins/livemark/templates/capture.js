/* livemark capture: the page as it looks right now, as one self-contained HTML string — styles inlined (fonts and
   images in them as data URLs), images and canvases as data URLs, form values kept, no scripts, no Lavish/Livemark UI.
   Used by the Alt+click pin (in the page, at the moment of the pin) and by `livemark snapshot` (over the Chrome
   DevTools protocol). Defines window.__livemarkCapture(): Promise<string>. */
window.__livemarkCapture = async function () {
  const MAX_ASSET = 3 * 1024 * 1024
  const cache = new Map()
  const toDataUrl = (url) => {
    if (!url || url.startsWith('data:')) return Promise.resolve(url)
    if (!cache.has(url))
      cache.set(url, (async () => {
        try {
          const r = await fetch(url)
          if (!r.ok) return url
          const b = await r.blob()
          if (b.size > MAX_ASSET) return url
          return await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(url); fr.readAsDataURL(b) })
        } catch { return url }
      })())
    return cache.get(url)
  }
  async function inlineCssUrls(css, base) {
    const refs = [...css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)]
    for (const m of refs) {
      const raw = m[2].trim()
      if (raw.startsWith('data:') || raw.startsWith('#')) continue
      let abs
      try { abs = new URL(raw, base || location.href).href } catch { continue }
      const data = await toDataUrl(abs)
      css = css.split(m[0]).join(`url("${data}")`)
    }
    return css
  }
  // 1. every stylesheet's rules, in document order
  const cssParts = []
  for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets || [])]) {
    const owner = sheet.ownerNode
    if (owner && owner.closest && owner.closest('[data-lavish-ui]')) continue
    let text = ''
    try { text = [...sheet.cssRules].map((r) => r.cssText).join('\n') } catch {
      if (sheet.href) { try { text = await (await fetch(sheet.href)).text() } catch {} }
    }
    if (!text) continue
    if (sheet.media && sheet.media.mediaText && !/^(all)?$/.test(sheet.media.mediaText)) text = `@media ${sheet.media.mediaText} {\n${text}\n}`
    cssParts.push(await inlineCssUrls(text, sheet.href || location.href))
  }
  // 2. the DOM, with live state written into attributes
  const live = [...document.querySelectorAll('*')]
  const clone = document.documentElement.cloneNode(true)
  const copies = [...clone.querySelectorAll('*')]
  const jobs = []
  live.forEach((el, i) => {
    const c = copies[i]
    if (!c) return
    if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox' || el.type === 'radio') el.checked ? c.setAttribute('checked', '') : c.removeAttribute('checked')
      else if (el.type !== 'file' && el.type !== 'password') c.setAttribute('value', el.value)
    } else if (el instanceof HTMLTextAreaElement) c.textContent = el.value
    else if (el instanceof HTMLSelectElement) [...c.options].forEach((o, k) => (el.options[k]?.selected ? o.setAttribute('selected', '') : o.removeAttribute('selected')))
    else if (el instanceof HTMLCanvasElement) {
      try { const img = document.createElement('img'); img.src = el.toDataURL(); img.width = el.width; img.height = el.height; img.style.cssText = el.style.cssText; img.className = el.className; c.replaceWith(img) } catch {}
    } else if (el instanceof HTMLImageElement) {
      const src = el.currentSrc || el.src
      if (src) jobs.push(toDataUrl(src).then((d) => { c.setAttribute('src', d); c.removeAttribute('srcset'); c.removeAttribute('loading') }))
    } else if (el instanceof HTMLDetailsElement && el.open) c.setAttribute('open', '')
    if (el.scrollTop > 0) c.setAttribute('data-livemark-scroll-top', String(el.scrollTop))
    const inline = c.getAttribute && c.getAttribute('style')
    if (inline && /url\(/.test(inline)) jobs.push(inlineCssUrls(inline, location.href).then((s) => c.setAttribute('style', s)))
    if (c.style && c.style.outline && /f4c95d|lavish/i.test(c.getAttribute('style') || '')) { c.style.outline = ''; c.style.outlineOffset = '' }
  })
  await Promise.all(jobs)
  // 3. drop what must not travel: scripts, stylesheet links (now inlined), Lavish/Livemark UI
  clone.querySelectorAll('script,noscript,link[rel~=stylesheet],link[rel=modulepreload],link[rel=preload],style,base,meta[http-equiv],[data-lavish-ui],[data-livemark-ui],iframe[src^="blob:"]').forEach((n) => n.remove())
  clone.querySelectorAll('[data-lavish-uid],[data-lavish-annotated]').forEach((n) => { n.removeAttribute('data-lavish-uid'); n.removeAttribute('data-lavish-annotated') })
  const head = clone.querySelector('head') || clone.insertBefore(document.createElement('head'), clone.firstChild)
  const style = document.createElement('style')
  style.setAttribute('data-livemark-css', '')
  style.textContent = cssParts.join('\n')
  head.appendChild(style)
  if (!head.querySelector('meta[charset]')) head.insertAdjacentHTML('afterbegin', '<meta charset="utf-8">')
  head.insertAdjacentHTML('beforeend', `<meta name="livemark-captured" content="${new Date().toISOString()}"><meta name="livemark-route" content="${(location.hash || '/').replace(/"/g, '&quot;')}"><meta name="livemark-viewport" content="${innerWidth}x${innerHeight}">`)
  return '<!doctype html>\n' + clone.outerHTML
};
