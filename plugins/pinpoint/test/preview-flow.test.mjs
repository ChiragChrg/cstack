// The life of a preview as the person drives it: numbered requests, changes per option, sending one thing at a time,
// and discarding (and undoing it) without the agent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { paths, readState, setStatus, updateState, writeState } from '../scripts/lib/core.mjs'
import { propose } from '../scripts/lib/propose.mjs'
import { startServer } from '../scripts/lib/serve.mjs'

const CLI = fileURLToPath(new URL('../scripts/pinpoint.mjs', import.meta.url))
const PAGE = '<!doctype html><html><head></head><body><div id="root"><button>Go</button></div></body></html>'
const OPTIONS = [{ id: 'a', label: 'One', file: 's.html' }, { id: 'b', label: 'Two', file: 's.b.html' }, { id: 'c', label: 'Three', file: 's.c.html' }]

function repo(state) {
  const root = mkdtempSync(join(tmpdir(), 'pinpoint-'))
  execFileSync('git', ['init', '-q'], { cwd: root })
  const p = paths(root)
  mkdirSync(p.snaps, { recursive: true })
  writeFileSync(p.config, JSON.stringify({ name: 'demo', source: 'build' }))
  if (state) writeState(p, { items: [], notes: [], messages: [], ...state })
  const run = (...a) => execFileSync(process.execPath, [CLI, ...a], { cwd: root, encoding: 'utf8', stdio: 'pipe' })
  return { p, run }
}
async function workspace(state) {
  const r = repo(state)
  const server = await startServer(r.p, { name: 'demo', source: 'build', build: {} }, { port: 0 })
  const base = `http://127.0.0.1:${server.address().port}`
  const token = /"token":"([^"]+)"/.exec(await (await fetch(base + '/__pinpoint/')).text())[1]
  const post = async (path, body = {}) => {
    const res = await fetch(`${base}/__pinpoint/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pinpoint': token, origin: base }, body: JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }
  return { ...r, server, post }
}
const refs = (p) => Object.fromEntries(readState(p).notes.map((n) => [n.id, n.ref]))

test('the request a preview was made from has its number, later ones are counted under it, and no two share one', async () => {
  const { p } = repo({ notes: [
    { id: 'n1', status: 'delivered', kind: 'pin', note: 'friendlier' },
    { id: 'n2', status: 'delivered', kind: 'pin', note: 'explain it' },
    { id: 'n3', status: 'delivered', kind: 'pin', note: 'something else' },
  ] })
  writeFileSync(join(p.snaps, 'page.html'), PAGE)
  assert.deepEqual(refs(p), { n1: undefined, n2: undefined, n3: undefined }) // no preview yet
  const a = await propose(p, {}, { title: 'Empty state', ids: 'n1,n2', from: 'page.html' })
  updateState(p, (s) => {
    s.notes.push(
      { id: 'n4', status: 'sent', kind: 'action', action: 'modify', slug: a.slug, note: 'quieter' },
      { id: 'n5', status: 'sent', kind: 'message', slug: a.slug, note: 'is the server up?' },
      { id: 'n6', status: 'queued', kind: 'pin-preview', slug: a.slug, note: 'this too' },
      { id: 'n7', status: 'sent', kind: 'action', action: 'approve', slug: a.slug })
  })
  // a message and an approval are about the preview, not requests in it; a queued note can still be removed
  assert.deepEqual(refs(p), { n1: '1', n2: '1.1', n3: undefined, n4: '1.2', n5: undefined, n6: undefined, n7: undefined })
  // a message that becomes a preview is a request in that one, not in the preview it was sent from
  await propose(p, {}, { title: 'From a message', ids: 'n5', from: 'page.html' })
  assert.equal(refs(p).n5, '2')
  // another preview made from an earlier note does not rename that note
  await propose(p, {}, { title: 'Again', ids: 'n3,n1', from: 'page.html' })
  updateState(p, (s) => { s.notes.find((n) => n.id === 'n6').status = 'sent' })
  assert.deepEqual(refs(p), { n1: '1', n2: '1.1', n3: '3', n4: '1.2', n5: '2', n6: '1.3', n7: undefined })
})

test('a request numbered #1.1 by 0.12.0 becomes #1 when the preview was made from it, and nothing else is renamed', () => {
  const { p } = repo({
    items: [{ slug: 'a', title: 'A', n: 1, status: 'pending', notes: [{ id: 'n1' }] }, { slug: 'b', title: 'B', n: 2, status: 'pending' }],
    notes: [
      { id: 'n1', status: 'delivered', kind: 'pin', ref: '1.1' },
      { id: 'n2', status: 'delivered', kind: 'action', action: 'modify', slug: 'a', ref: '1.2' },
      { id: 'n3', status: 'delivered', kind: 'action', action: 'modify', slug: 'b', ref: '2.1' },
      { id: 'n4', status: 'sent', kind: 'action', action: 'modify', slug: 'a' },
    ],
  })
  assert.deepEqual(refs(p), { n1: '1', n2: '1.2', n3: '2.1', n4: '1.3' })
})

test('a note saved while propose is at work is not lost', async () => {
  const { p } = repo({})
  writeFileSync(join(p.snaps, 'page.html'), PAGE)
  const making = propose(p, {}, { title: 'Slow one', from: 'page.html' })
  updateState(p, (s) => { s.notes.push({ id: 'n1', status: 'queued', kind: 'pin', note: 'meanwhile' }) })
  await making
  const s = readState(p)
  assert.deepEqual([s.notes.map((n) => n.id), s.items.map((x) => x.slug)], [['n1'], ['slow-one']])
})

test('changes wait per option, one can be sent without the rest, and an approval replaces only an approval', async () => {
  const { p, server, post } = await workspace({ items: [{ slug: 's', title: 'S', status: 'pending', variants: OPTIONS }] })
  const act = async (action, variant, note) => (await post('notes', { kind: 'action', action, slug: 's', variant, note })).body
  try {
    await act('modify', 'b', 'first try')
    const b = await act('modify', 'b', 'quieter')
    await act('modify', 'c', 'shorter')
    await act('approve', 'a')
    await act('approve', 'c')
    const waiting = () => readState(p).notes.filter((n) => n.status === 'queued').map((n) => [n.action, n.variant, n.note])
    assert.deepEqual(waiting(), [['modify', 'b', 'quieter'], ['modify', 'c', 'shorter'], ['approve', 'c', undefined]])
    assert.equal((await post('send', { ids: [b.id] })).body.sent, 1)
    assert.deepEqual(waiting(), [['modify', 'c', 'shorter'], ['approve', 'c', undefined]])
    assert.equal((await post('send')).body.sent, 2)
  } finally { server.close() }
})

test('discard takes the whole preview at once, undo brings it back, and the agent hears about it with the next notes', async () => {
  const { p, run, server, post } = await workspace({
    items: [{ slug: 's', title: 'S', status: 'pending', variants: OPTIONS }, { slug: 't', title: 'T', status: 'pending' }],
    notes: [{ id: 'n1', status: 'queued', kind: 'pin-preview', slug: 's', variant: 'b', note: 'on the preview' }, { id: 'n2', status: 'sent', kind: 'action', action: 'modify', slug: 's', variant: 'c', note: 'sent already' }],
  })
  const status = () => readState(p).items.map((x) => x.status)
  try {
    assert.equal((await post('previews/s/discard')).status, 200)
    assert.equal((await post('previews/s/discard')).status, 200) // twice is once
    assert.deepEqual(status(), ['discarded', 'pending'])
    // nothing about it goes to the agent, and alone it does not end the wait
    assert.equal((await post('send')).body.sent, 0)
    assert.match(run('wait', '--timeout', '0'), /nothing sent yet/)
    // undone before the agent heard: as if it never happened, its notes included
    await post('previews/s/restore')
    assert.deepEqual(status(), ['pending', 'pending'])
    assert.equal((await post('send')).body.sent, 1)
    const back = run('wait', '--timeout', '0')
    assert.match(back, /on the preview/)
    assert.match(back, /sent already/)
    assert.doesNotMatch(back, /discarded/i)
    // told once, with the next notes
    await post('previews/s/discard')
    await post('notes', { kind: 'pin', note: 'next', tag: 'p' })
    await post('send')
    assert.match(run('wait', '--timeout', '0'), /DISCARDED by the person: preview "s"/)
    await post('previews/s/restore')
    await post('notes', { kind: 'pin', note: 'and next', tag: 'p' })
    await post('send')
    assert.match(run('wait', '--timeout', '0'), /RESTORED by the person: preview "s"/)
    assert.equal((await post('previews/nope/discard')).status, 404)
  } finally { server.close() }
})

test('a preview whose approval was sent can no longer be discarded; one still waiting to be sent can', async () => {
  const { p, run, server, post } = await workspace({ items: [{ slug: 's', title: 'S', status: 'pending' }, { slug: 'done', title: 'D', status: 'implemented' }] })
  try {
    await post('notes', { kind: 'action', action: 'approve', slug: 's' })
    assert.equal((await post('previews/s/discard')).status, 200)
    assert.deepEqual(readState(p).notes, []) // the approval went with it
    await post('previews/s/restore')
    await post('notes', { kind: 'action', action: 'approve', slug: 's' })
    await post('send')
    assert.equal((await post('previews/s/discard')).status, 409)
    run('wait', '--timeout', '0')
    assert.equal((await post('previews/s/discard')).status, 409) // the agent is at it
    assert.equal((await post('previews/done/discard')).status, 409)
    assert.equal((await post('previews/done/restore')).status, 409)
    // the agent answered and left it open (it could not be done): the person can drop it
    run('reply', 'That needs a library we do not have')
    assert.equal((await post('previews/s/discard')).status, 200)
  } finally { server.close() }
})

test('the agent sees the numbers the person sees, and the one file each change is for', () => {
  const at = { status: 'sent', slug: 's', note: 'quieter' }
  const { p, run } = repo({ items: [{ slug: 's', title: 'S', status: 'pending', variants: OPTIONS }], notes: [
    { ...at, id: 'n1', kind: 'action', action: 'modify', variant: 'b' },
    { ...at, id: 'n2', kind: 'pin-preview', variant: 'a', tag: 'p' },
    { ...at, id: 'n3', kind: 'area', variant: 'c', tag: 'p' },
    { ...at, id: 'n4', kind: 'action', action: 'approve', variant: 'b' },
    { id: 'n5', status: 'sent', kind: 'pin', tag: 'p', note: 'new' },
  ] })
  const out = run('wait', '--timeout', '0')
  assert.match(out, /MODIFY preview "s", variant b.*\(id n1, #1\.1\)\n    edit: \.pinpoint\/s\.b\.html\n/)
  assert.match(out, /\(id n2, #1\.2\)\n    edit: \.pinpoint\/s\.html\n/)
  assert.match(out, /\(id n3, #1\.3\)\n    edit: \.pinpoint\/s\.c\.html\n/)
  assert.equal(out.match(/edit:/g).length, 3) // not for an approval or a note on the app
  writeFileSync(join(p.snaps, 'page.html'), PAGE)
  assert.match(run('propose', '--title', 'New', '--ids', 'n5', '--from', 'page.html'), /preview #2: \.pinpoint\/new\.html  \(slug new, requests #2 \(n5\)\)/)
  assert.match(run('state', 'list'), /pending\s+#1  s  S/)
})

test('once a preview is being built, its unsent changes are gone; messages and other previews keep theirs', () => {
  const { p, run } = repo({ items: [{ slug: 's', title: 'S', status: 'pending', variants: OPTIONS }, { slug: 't', title: 'T', status: 'pending' }], notes: [
    { id: 'n1', status: 'queued', kind: 'pin-preview', slug: 's', variant: 'a', note: 'for an option not chosen' },
    { id: 'n2', status: 'queued', kind: 'message', slug: 's', note: 'a question' },
    { id: 'n3', status: 'queued', kind: 'pin-preview', slug: 't', note: 'another preview' },
    { id: 'n4', status: 'queued', kind: 'pin', note: 'on the app' },
  ] })
  run('state', 'set', 's', 'approved', '--variant', 'b')
  assert.deepEqual(readState(p).notes.map((n) => n.id), ['n2', 'n3', 'n4'])
})

test('options: approving names one, only a whole preview is discarded, and a change says which option it is for', () => {
  const { p, run } = repo({ items: [{ slug: 's', title: 'S', status: 'pending', variants: [{ ...OPTIONS[0], discarded: true }, OPTIONS[1]] }, { slug: 't', title: 'T', status: 'pending' }] })
  assert.equal(readState(p).items[0].variants[0].discarded, undefined) // dropped by an older version: can be picked again
  assert.throws(() => run('discard', 's', 'Dropped B', '--variant', 'b'), /whole preview/)
  assert.throws(() => run('state', 'set', 's', 'discarded', '--variant', 'b'), /whole preview/)
  assert.throws(() => run('state', 'note', 's', 'quieter'), /--variant a, b or all/)
  run('state', 'note', 's', 'quieter', '--variant', 'b')
  run('state', 'note', 's', 'both', '--variant', 'all')
  run('state', 'note', 't', 'no options here')
  assert.deepEqual(readState(p).items[0].notes.map((n) => [n.note, n.variant]), [['quieter', 'b'], ['both', undefined]])
  assert.throws(() => updateState(p, (s) => setStatus(s, 's', 'approved', 'z')), /no variant "z"/)
  run('state', 'set', 's', 'approved', '--variant', 'b')
  assert.deepEqual([readState(p).items[0].status, readState(p).items[0].chosen], ['approved', 'b'])
})
