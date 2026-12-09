// Paths, the per-repo state, slugs and the .gitignore entry. Everything Pinpoint keeps for a repo lives in
// <repo>/.pinpoint/: config.json, state.json, one <slug>.html per proposal (flat), app/ (the build), snaps/ (pages
// captured at pin time), shots/ (uploaded screenshots).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const DIR_NAME = '.pinpoint'

export function repoRoot(from = process.cwd()) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: from, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return resolve(from)
  }
}

/** A repo set up before the rename keeps its notes and previews: .livemark/ moves to .pinpoint/, and so does its .gitignore line. */
export function moveLegacyDir(root) {
  const old = join(root, '.livemark'), dir = join(root, DIR_NAME)
  if (!existsSync(old) || existsSync(dir)) return false
  renameSync(old, dir)
  const gi = join(root, '.gitignore')
  if (existsSync(gi)) {
    const cur = readFileSync(gi, 'utf8')
    const next = cur.replace(/^# Livemark review files(?=\r?$)/m, '# Pinpoint review files').replace(/^\.livemark\/?(?=\r?$)/m, `${DIR_NAME}/`)
    if (next !== cur) writeFileSync(gi, next)
  }
  return true
}

export function paths(root) {
  const dir = join(root, DIR_NAME)
  return {
    root,
    dir,
    config: join(dir, 'config.json'),
    state: join(dir, 'state.json'),
    app: join(dir, 'app'),
    snaps: join(dir, 'snaps'),
    shots: join(dir, 'shots'),
    files: join(dir, 'files'),
  }
}

export function ensureDir(d) {
  mkdirSync(d, { recursive: true })
  return d
}

/** Write via a temp file + rename, so a reader (the server, `wait`) never sees half a file. */
export function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

// ---- config ----
export function readConfig(p) {
  if (!existsSync(p.config)) return null
  return JSON.parse(readFileSync(p.config, 'utf8'))
}
export function writeConfig(p, cfg) {
  ensureDir(p.dir)
  writeAtomic(p.config, JSON.stringify(cfg, null, 2) + '\n')
}

// ---- state: { app, items: proposals, notes: pins and requests, messages: Claude's replies } ----
export const STATUSES = ['pending', 'approved', 'implemented', 'discarded']
export const NOTE_STATUSES = ['queued', 'sent', 'delivered']

export function readState(p) {
  let s = {}
  if (existsSync(p.state)) {
    try { s = JSON.parse(readFileSync(p.state, 'utf8')) } catch { s = {} }
  }
  for (const k of ['items', 'notes', 'messages', 'captures']) if (!Array.isArray(s[k])) s[k] = []
  numberItems(s)
  return s
}
export function writeState(p, s) {
  ensureDir(p.dir)
  writeAtomic(p.state, JSON.stringify(s, null, 2) + '\n')
}
/** Read, change, write in one step (keeps the window for a lost update as small as it can be without a lock). */
// Unchanged state is not written: every write tells the workspace to redraw, and `wait` checks twice a second.
export function updateState(p, fn) {
  const s = readState(p)
  const before = JSON.stringify(s)
  const out = fn(s)
  if (JSON.stringify(s) !== before) writeState(p, s)
  return out
}

/**
 * Every preview gets a number (#n in the workspace) when it is made, and no number is ever given twice:
 * `s.seq` remembers the last one, so a preview removed from the state does not free its number.
 * Previews from before numbering are numbered in the order they are listed.
 */
function numberItems(s) {
  s.seq = Math.max(Number(s.seq) || 0, ...s.items.map((x) => Number(x.n) || 0))
  for (const x of s.items) if (!x.n) x.n = ++s.seq
}

export function upsertItem(s, item) {
  const now = new Date().toISOString()
  const i = s.items.findIndex((x) => x.slug === item.slug)
  if (i === -1) {
    numberItems(s)
    const created = { status: 'pending', notes: [], created: now, ...item, n: ++s.seq, updated: now }
    s.items.push(created)
    return created
  }
  s.items[i] = { ...s.items[i], ...item, n: s.items[i].n, updated: now }
  return s.items[i]
}

export function setStatus(s, slug, status) {
  if (!STATUSES.includes(status)) throw new Error(`status must be one of ${STATUSES.join(', ')}`)
  const it = s.items.find((x) => x.slug === slug)
  if (!it) throw new Error(`no item "${slug}"`)
  it.status = status
  it.updated = new Date().toISOString()
  if (status !== 'pending') {
    it.archived = it.updated
    // a queued answer to an archived preview has nothing left to answer
    s.notes = (s.notes || []).filter((n) => !(n.status === 'queued' && n.kind === 'action' && n.slug === slug))
  } else delete it.archived
  return it
}

/** A preview with variants: approving names the one chosen; discarding one leaves the rest (the last one discards the preview). */
export function setVariantStatus(s, slug, id, status) {
  const it = s.items.find((x) => x.slug === slug)
  if (!it) throw new Error(`no item "${slug}"`)
  const v = (it.variants || []).find((x) => x.id === id)
  if (!v) throw new Error(`"${slug}" has no variant "${id}"`)
  if (status === 'approved' || status === 'implemented') {
    it.chosen = id
    return setStatus(s, slug, status)
  }
  if (status !== 'discarded') throw new Error('a variant is approved, implemented or discarded')
  v.discarded = true
  it.updated = new Date().toISOString()
  return it.variants.every((x) => x.discarded) ? setStatus(s, slug, 'discarded') : it
}

export function addMessage(s, text, from = 'claude') {
  const m = { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), from, text: String(text), at: new Date().toISOString() }
  s.messages.push(m)
  if (s.messages.length > 200) s.messages.splice(0, s.messages.length - 200)
  return m
}

// ---- slugs: area-change, lowercase, hyphens; -2, -3 on a clash with a file or an item ----
const RESERVED = new Set(['state', 'config', 'app', 'snaps', 'shots', 'files', 'index'])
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

// ---- keep .pinpoint/ out of git: one line in the repo's .gitignore ----
export function ensureIgnored(root) {
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' })
  } catch {
    return 'not a git repo'
  }
  try {
    execFileSync('git', ['check-ignore', '-q', `${DIR_NAME}/x`], { cwd: root, stdio: 'ignore' })
    return 'already ignored'
  } catch {}
  const file = join(root, '.gitignore')
  const cur = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const eol = cur.includes('\r\n') ? '\r\n' : '\n'
  const sep = !cur ? '' : cur.endsWith(eol + eol) ? '' : cur.endsWith('\n') ? eol : eol + eol
  writeFileSync(file, cur + sep + `# Pinpoint review files${eol}${DIR_NAME}/${eol}`)
  return `added ${DIR_NAME}/ to .gitignore`
}
