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
  for (const x of s.items) for (const v of x.variants || []) delete v.discarded // options are no longer dropped one by one
  numberItems(s)
  numberRequests(s)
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

/**
 * Every request (a pin, an area, a screenshot, a Modify) gets a number (`ref`) once it is sent and has a preview, and
 * keeps it. The request a preview was made from has the preview's own number ("3"); each later one is counted under it
 * ("3.1", "3.2"). An approval, or a message that did not itself become a preview, is about a preview and not a request
 * in it: no number. Sent notes are never removed, so the highest number given is the last one.
 */
function numberRequests(s) {
  const madeFrom = (it, n) => n.slug !== it.slug && (it.notes || []).some((m) => m.id === n.id)
  const last = {}
  for (const n of s.notes) if (n.ref) { const [item, k = 0] = n.ref.split('.').map(Number); last[item] = Math.max(last[item] ?? 0, k) }
  // 0.12.0 called the request a preview was made from "3.1"
  for (const it of s.items) {
    const n = s.notes.find((x) => x.ref === `${it.n}.1`)
    if (n && madeFrom(it, n) && !s.notes.some((x) => x.ref === String(it.n))) n.ref = String(it.n)
  }
  for (const n of s.notes) {
    if (n.ref || n.status === 'queued' || (n.kind === 'action' && n.action !== 'modify')) continue
    const it = s.items.find((x) => (x.notes || []).some((m) => m.id === n.id)) || (n.kind !== 'message' && s.items.find((x) => x.slug === n.slug))
    if (!it) continue
    const first = last[it.n] === undefined && madeFrom(it, n)
    last[it.n] = first ? 0 : (last[it.n] ?? 0) + 1
    n.ref = first ? String(it.n) : `${it.n}.${last[it.n]}`
  }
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

/** `variant`: the option that was approved. Only approving names one; a discard is always the whole preview. */
export function setStatus(s, slug, status, variant = null) {
  if (!STATUSES.includes(status)) throw new Error(`status must be one of ${STATUSES.join(', ')}`)
  const it = s.items.find((x) => x.slug === slug)
  if (!it) throw new Error(`no item "${slug}"`)
  if (variant) {
    if (!(it.variants || []).some((v) => v.id === variant)) throw new Error(`"${slug}" has no variant "${variant}"`)
    if (status !== 'approved' && status !== 'implemented') throw new Error(`"${status}" is for the whole preview: leave out --variant`)
    it.chosen = variant
  }
  it.status = status
  it.updated = new Date().toISOString()
  if (status !== 'pending') {
    it.archived = it.updated
    // what was not sent has nothing left to change; a discard keeps the notes on the preview, for an undo
    s.notes = (s.notes || []).filter((n) => !(n.status === 'queued' && n.slug === slug && (status === 'discarded' ? n.kind === 'action' : n.kind !== 'message')))
  } else delete it.archived
  return it
}

/**
 * The person discards a preview (all of it, options included) or takes that back, without the agent. The agent hears of
 * it with its next notes: `news` is what it does not know yet, so a discard undone before then is never mentioned.
 * Refused from when an approval is sent until the agent has answered it: the source may be changing.
 */
export function discardPreview(s, slug, undo = false) {
  const it = s.items.find((x) => x.slug === slug)
  if (!it) throw Object.assign(new Error(`no preview "${slug}"`), { status: 404 })
  const [from, to] = undo ? ['discarded', 'pending'] : ['pending', 'discarded']
  if (it.status === to) return it
  const approved = s.notes.some((n) => n.kind === 'action' && n.action === 'approve' && n.slug === slug && isOpen(s, n))
  if (it.status !== from || (approved && !undo)) throw Object.assign(new Error('This preview is approved: its change may already be in the source'), { status: 409 })
  setStatus(s, slug, to)
  if (it.news) delete it.news
  else it.news = undo ? 'restored' : 'discarded'
  return it
}
/** Sent, and the agent has not answered since it got it (reply, done and discard all end its turn with a message). */
export const isOpen = (s, n) => n.status === 'sent' || (n.status === 'delivered' && !s.messages.some((m) => m.at > n.delivered))
/** Notes about a discarded preview stay where they are (an undo brings them back) and do not go to the agent. */
export const isShelved = (s, n) => n.kind !== 'message' && !!n.slug && s.items.some((x) => x.slug === n.slug && x.status === 'discarded')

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
