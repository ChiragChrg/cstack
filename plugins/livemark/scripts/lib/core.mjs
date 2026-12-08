// Paths, the per-repo state file, slugs and the git-ignore check. Everything Livemark keeps for a repo lives in
// <repo>/.lavish/livemark/ (flat: proposals are <slug>.html there; only app/ is a folder).
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

export function repoRoot(from = process.cwd()) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: from, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return resolve(from)
  }
}

export function paths(root) {
  const dir = join(root, '.lavish', 'livemark')
  return {
    root,
    dir,
    config: join(dir, 'config.json'),
    state: join(dir, 'state.js'),
    review: join(dir, 'review.html'),
    app: join(dir, 'app'),
    token: join(dir, '.token'),
    // captured pages live beside livemark/, not in it or in app/: Lavish reloads an open page when a file in its
    // folder changes, and a pin must not reset the app the person is using
    snaps: join(root, '.lavish', 'livemark-snaps'),
    shots: join(root, '.lavish', 'livemark-snaps', 'shots'),
  }
}

export function ensureDir(d) {
  mkdirSync(d, { recursive: true })
  return d
}

// the token the pin sends with a captured page, so only Livemark's own preview can write snapshots
export function ensureToken(p) {
  ensureDir(p.dir)
  if (existsSync(p.token)) return readFileSync(p.token, 'utf8').trim()
  const t = randomBytes(16).toString('hex')
  writeFileSync(p.token, t)
  return t
}

// ---- config ----
export function readConfig(p) {
  if (!existsSync(p.config)) return null
  return JSON.parse(readFileSync(p.config, 'utf8'))
}
export function writeConfig(p, cfg) {
  ensureDir(p.dir)
  writeFileSync(p.config, JSON.stringify(cfg, null, 2) + '\n')
}

// ---- state (a script, not JSON: review.html loads it with a <script> tag, which works inside Lavish's sandbox) ----
const PREFIX = 'window.LIVEMARK = '
export const STATUSES = ['pending', 'approved', 'implemented', 'discarded']

export function readState(p) {
  if (!existsSync(p.state)) return { items: [] }
  const raw = readFileSync(p.state, 'utf8').trim()
  const json = raw.startsWith(PREFIX) ? raw.slice(PREFIX.length).replace(/;\s*$/, '') : raw
  const s = JSON.parse(json)
  if (!Array.isArray(s.items)) s.items = []
  return s
}
export function writeState(p, s) {
  ensureDir(p.dir)
  writeFileSync(p.state, PREFIX + JSON.stringify(s, null, 2) + ';\n')
}

export function upsertItem(s, item) {
  const now = new Date().toISOString()
  const i = s.items.findIndex((x) => x.slug === item.slug)
  if (i === -1) {
    const created = { status: 'pending', notes: [], created: now, ...item, updated: now }
    s.items.push(created)
    return created
  }
  s.items[i] = { ...s.items[i], ...item, updated: now }
  return s.items[i]
}

export function setStatus(s, slug, status) {
  if (!STATUSES.includes(status)) throw new Error(`status must be one of ${STATUSES.join(', ')}`)
  const it = s.items.find((x) => x.slug === slug)
  if (!it) throw new Error(`no item "${slug}"`)
  it.status = status
  it.updated = new Date().toISOString()
  if (status !== 'pending') it.archived = it.updated
  else delete it.archived
  return it
}

// ---- slugs: area-change, lowercase, hyphens; -2, -3 on a clash with a file or an item ----
const RESERVED = new Set(['review', 'state', 'config', 'app'])
export function slugify(text) {
  const s = String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .filter(Boolean)
    .slice(0, 6)
    .join('-')
  return s || 'change'
}
export function uniqueSlug(base, taken) {
  let slug = slugify(base)
  if (RESERVED.has(slug)) slug += '-change'
  if (!taken.has(slug)) return slug
  for (let n = 2; ; n++) if (!taken.has(`${slug}-${n}`)) return `${slug}-${n}`
}
export function takenSlugs(p, s) {
  const taken = new Set(s.items.map((x) => x.slug))
  if (existsSync(p.dir)) for (const f of readdirSync(p.dir)) if (f.endsWith('.html')) taken.add(f.slice(0, -5))
  return taken
}

// ---- keep .lavish/ out of git without touching the repo's own files ----
export function ensureIgnored(root) {
  let isRepo = true
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' })
  } catch {
    isRepo = false
  }
  if (!isRepo) return 'not a git repo'
  try {
    execFileSync('git', ['check-ignore', '-q', '.lavish/livemark/x'], { cwd: root, stdio: 'ignore' })
    return 'already ignored'
  } catch {}
  const gitDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim()
  const exclude = join(resolve(root, gitDir), 'info', 'exclude')
  ensureDir(join(resolve(root, gitDir), 'info'))
  const cur = existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''
  appendFileSync(exclude, (cur && !cur.endsWith('\n') ? '\n' : '') + '# livemark / lavish review files\n.lavish/\n')
  return 'added .lavish/ to .git/info/exclude'
}
