#!/usr/bin/env node
// Livemark CLI: the scripted parts of the /livemark skill. Zero dependencies, Node 22+.
// Run from anywhere inside the app's repo; everything is written to <repo>/.lavish/livemark/.
import { copyFileSync, existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDir, ensureIgnored, paths, readConfig, readState, repoRoot, setStatus, takenSlugs, uniqueSlug, upsertItem, writeConfig, writeState } from './lib/core.mjs'
import { detect } from './lib/detect.mjs'
import { runBuild } from './lib/build.mjs'
import { isServing, portFor, servePort, startServer } from './lib/serve.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const TEMPLATES = join(HERE, '..', 'templates')

const USAGE = `livemark <command> [options]   (run inside the app's repo; --repo <dir> to point elsewhere)

  init [--force]                     detect the app, write .lavish/livemark/config.json + review.html, keep .lavish/ out of git
  build                              build the app into .lavish/livemark/app/ (the interactive preview)
  serve                              serve app/ with CORS on 127.0.0.1:<config serve.port, one per repo>; keep it running
  snapshot <#route|url|current> [--live] [--out f]
                                     save one page as a self-contained HTML file in .lavish/livemark-snaps/
                                     (--live: the running app / a window on config.snapshot.cdpPort; current = as it is)
  propose --title <t> [--from <file|route>] [--slug s] [--notes <json|text>] [--route r]
                                     make <slug>.html: the page as it is (Before) + an editable copy (After)
  slug <title>                       print the free slug for a title
  state list [--all]                 pending items (all with --all)
  state set <slug> <status>          pending | approved | implemented | discarded (non-pending = archived)
  state note <slug> <text>           add a note to an item
  extract <poll-output-file> <id>    save images from a Lavish poll into app/shots/, print the text without the data
  review                             refresh review.html from the plugin's template
  where                              print the paths`

function args(argv) {
  const pos = []
  const opt = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) opt[k] = true
      else {
        opt[k] = v
        i++
      }
    } else pos.push(a)
  }
  return { pos, opt }
}

function copyReview(p) {
  ensureDir(p.dir)
  copyFileSync(join(TEMPLATES, 'review.html'), p.review)
  if (!existsSync(p.state)) writeState(p, { items: [] })
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  const { pos, opt } = args(rest)
  if (!cmd || cmd === 'help' || opt.help) return console.log(USAGE)
  const p = paths(repoRoot(opt.repo || process.cwd()))
  const rel = (f) => relative(p.root, f).replace(/\\/g, '/')

  switch (cmd) {
    case 'where':
      return console.log(JSON.stringify({ ...p, plugin: join(HERE, '..') }, null, 2))

    case 'init': {
      let cfg = readConfig(p)
      const fresh = !cfg || opt.force
      if (fresh) {
        cfg = detect(p.root)
        writeConfig(p, cfg)
      } else if (!cfg.serve?.port) {
        cfg.serve = { ...cfg.serve, port: portFor(p.root) }
        writeConfig(p, cfg)
      }
      copyReview(p)
      const st = readState(p)
      if (st.app !== cfg.name) { st.app = cfg.name; writeState(p, st) }
      const ign = ensureIgnored(p.root)
      console.log(`${fresh ? 'wrote' : 'kept'} ${rel(p.config)}  (git: ${ign})`)
      console.log(JSON.stringify(cfg, null, 2))
      return
    }

    case 'build': {
      const cfg = need(p)
      const index = runBuild(p, cfg)
      console.log(`preview: ${rel(index)}`)
      const st = await isServing(cfg, p.app)
      if (st !== 'mine') console.log(st === 'other' ? `port ${servePort(cfg)} is used by something else: set another serve.port in .lavish/livemark/config.json, build again, then serve` : `assets server is not running: start "livemark serve" (in the background) before opening the preview`)
      return
    }

    case 'serve': {
      const cfg = need(p)
      const port = servePort(cfg)
      const st = await isServing(cfg, p.app)
      if (st === 'mine') return console.log(`already serving ${rel(p.app)} on http://127.0.0.1:${port}`)
      if (st === 'other') throw new Error(`port ${port} is used by something else: set another serve.port in .lavish/livemark/config.json, then build and serve again`)
      ensureDir(p.app)
      await startServer(p.app, port, { tokenFile: p.token, snapsDir: p.snaps })
      console.log(`serving ${rel(p.app)} on http://127.0.0.1:${port} (CORS on; stop with Ctrl+C)`)
      return // keeps running
    }

    case 'snapshot': {
      const cfg = need(p)
      const { snapshot } = await import('./lib/snapshot.mjs')
      const target = pos[0] || '/'
      const out = await snapshot(p, cfg, target, { out: opt.out, wait: Number(opt.wait || 1200), width: Number(opt.width || 1440), height: Number(opt.height || 900), live: !!opt.live })
      console.log(`snapshot: ${rel(out)}`)
      return
    }

    case 'slug': {
      const s = readState(p)
      return console.log(uniqueSlug(pos.join(' ') || opt.title || 'change', takenSlugs(p, s)))
    }

    case 'propose': {
      const { propose } = await import('./lib/propose.mjs')
      const cfg = readConfig(p) || {}
      const r = await propose(p, cfg, opt)
      console.log(`proposal: ${rel(r.file)}  (slug ${r.slug}, edit between the livemark:after markers)`)
      return
    }

    case 'state': {
      const s = readState(p)
      const [sub, slug, ...more] = pos
      if (sub === 'list' || !sub) {
        const items = opt.all ? s.items : s.items.filter((x) => x.status === 'pending')
        for (const x of items) console.log(`${x.status.padEnd(11)} ${x.slug}  ${x.title || ''}`)
        if (!items.length) console.log('(none)')
        return
      }
      if (sub === 'set') {
        const it = setStatus(s, slug, more[0])
        writeState(p, s)
        return console.log(`${it.slug}: ${it.status}`)
      }
      if (sub === 'note') {
        const it = s.items.find((x) => x.slug === slug)
        if (!it) throw new Error(`no item "${slug}"`)
        upsertItem(s, { slug, notes: [...(it.notes || []), { text: more.join(' '), at: new Date().toISOString() }] })
        writeState(p, s)
        return console.log(`${slug}: note added`)
      }
      throw new Error(`unknown: state ${sub}`)
    }

    case 'extract': {
      const { extract } = await import('./lib/extract.mjs')
      const r = extract(p, pos[0], pos[1] || 'shot')
      console.log(r.text)
      console.log('\nSAVED:')
      for (const f of r.saved) console.log('  ' + f)
      return
    }

    case 'review':
      copyReview(p)
      return console.log(`refreshed ${rel(p.review)}`)

    default:
      console.log(USAGE)
      process.exitCode = 2
  }
}

function need(p) {
  const cfg = readConfig(p)
  if (!cfg) throw new Error('no .lavish/livemark/config.json here: run "livemark init" first')
  return cfg
}

main().catch((e) => {
  console.error('livemark: ' + (e?.message || e))
  process.exitCode = 1
})
