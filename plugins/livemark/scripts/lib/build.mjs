// Builds the app into .lavish/livemark/app/ with relative asset paths, then makes its index.html work inside Lavish
// (assets from the livemark server, storage shim, the Alt+click pin: see inject.mjs).
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ensureToken } from './core.mjs'
import { prepareIndex } from './inject.mjs'
import { serveOrigin } from './serve.mjs'

const fill = (s, out) => String(s).replaceAll('{out}', out)

export function runBuild(p, cfg, { quiet = false } = {}) {
  const b = cfg.build
  if (!b) throw new Error('config.json has no "build": this app is reviewed through snapshots or screenshots')
  const cwd = resolve(p.root, b.cwd || '.')
  const out = p.app

  if (b.copy) {
    rmSync(out, { recursive: true, force: true })
    cpSync(cwd, out, { recursive: true, filter: (src) => !/[\\/](node_modules|\.git|\.lavish)([\\/]|$)/.test(src) })
  } else {
    const env = { ...process.env }
    for (const [k, v] of Object.entries(b.env || {})) env[k] = fill(v, out)
    const started = Date.now()
    const r = spawnSync(fill(b.cmd, out), { cwd, env, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    const log = (r.stdout || '') + (r.stderr || '')
    if (r.status !== 0) {
      const tail = log.trim().split(/\r?\n/).slice(-25).join('\n')
      throw new Error(`build failed (exit ${r.status}):\n${tail}`)
    }
    if (!quiet) console.log(`built in ${((Date.now() - started) / 1000).toFixed(1)}s`)
  }

  // Angular 17+ writes to <out>/browser/
  if (!existsSync(join(out, 'index.html')) && existsSync(join(out, 'browser', 'index.html'))) {
    for (const f of readdirSync(join(out, 'browser'))) renameSync(join(out, 'browser', f), join(out, f))
  }
  const index = join(out, 'index.html')
  if (!existsSync(index)) throw new Error(`the build produced no index.html in ${out}`)
  writeFileSync(index, prepareIndex(readFileSync(index, 'utf8'), serveOrigin(cfg), ensureToken(p)))

  return index
}
