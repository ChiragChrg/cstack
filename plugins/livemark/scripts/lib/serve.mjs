// A tiny static server for .lavish/livemark/app/ that sends CORS headers.
// Why: Lavish shows the page in a sandboxed frame with no origin and its server sends no CORS headers, so the
// browser refuses the app's JS modules from it. index.html (served by Lavish, so it can be annotated) loads its
// scripts and styles from here instead; module chunks, CSS url()s and fonts then resolve here too.
import { createServer } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'

export const DEFAULT_PORT = 47390

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
}

export function servePort(cfg) {
  return Number(cfg?.serve?.port) || DEFAULT_PORT
}
export function serveOrigin(cfg) {
  return `http://127.0.0.1:${servePort(cfg)}`
}

export async function isServing(cfg) {
  try {
    const r = await fetch(serveOrigin(cfg) + '/__livemark', { signal: AbortSignal.timeout(800) })
    return r.ok
  } catch {
    return false
  }
}

export function startServer(root, port) {
  const base = normalize(root + sep)
  const server = createServer((req, res) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'no-store' }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'GET, HEAD', 'Access-Control-Allow-Headers': '*' })
      return res.end()
    }
    const url = new URL(req.url, 'http://x')
    if (url.pathname === '/__livemark') {
      res.writeHead(200, { ...cors, 'Content-Type': 'text/plain' })
      return res.end('livemark')
    }
    let file = normalize(join(root, decodeURIComponent(url.pathname)))
    if (!file.startsWith(base) && file + sep !== base) {
      res.writeHead(403, cors)
      return res.end()
    }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html')
    if (!existsSync(file)) {
      res.writeHead(404, cors)
      return res.end('not found')
    }
    res.writeHead(200, { ...cors, 'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream' })
    if (req.method === 'HEAD') return res.end()
    createReadStream(file).pipe(res)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}
