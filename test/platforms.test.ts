import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { buildIntelDb, formatTime, ftsSegment, getIntelDbStats, listRecentMessages, queryIntelDb, readMessageContext } from '../src/db.ts'
import { verifyCitations } from '../src/verify.ts'

const FX = 'test/fixtures-platforms'

async function withDb(fn: (dbPath: string) => void | Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'receipts-platforms-'))
  const dbPath = join(directory, 'intel.db')
  try {
    buildIntelDb({
      dbPath,
      exportDir: join(FX, 'telegram'),
      discordDir: join(FX, 'discord'),
      whatsappDir: join(FX, 'whatsapp'),
    })
    await fn(dbPath)
  }
  finally {
    await rm(directory, { recursive: true, force: true })
  }
}

test('tokenizer keeps accented, Cyrillic and CJK text searchable', () => {
  assert.equal(ftsSegment('Café au lait'), 'café au lait')
  assert.equal(ftsSegment('Привет, мир'), 'привет мир')
  assert.equal(ftsSegment('Docker部署PG'), 'docker 部 署 pg')
  assert.equal(ftsSegment('ｆｕｌｌｗｉｄｔｈ ＡＢＣ'), 'fullwidth abc')
})

test('imports Telegram Desktop, Discord and WhatsApp exports into one index', async () => {
  await withDb((dbPath) => {
    const stats = getIntelDbStats(dbPath)
    const bySource = Object.fromEntries(stats.sources.map(s => [s.source, s.count]))
    assert.deepEqual(bySource, { discord: 3, tg: 2, wa: 5 })
    assert.equal(stats.time_zone, 'UTC')

    // Telegram Desktop: rich-text arrays flattened, service + media-only messages skipped, supergroup link
    const tg = queryIntelDb(dbPath, { query: 'linker cc', source: 'tg' })
    assert.equal(tg.hits[0].message_id, '11')
    assert.equal(tg.hits[0].text, 'Does anyone know why cargo build fails with linker cc not found?')
    assert.equal(tg.hits[0].url, 'https://t.me/c/1777000001/11')
    assert.equal(tg.hits[0].sender_name, 'Mia')

    // Discord: replies linked, forwards are not replies, joins skipped, permalink
    const dc = queryIntelDb(dbPath, { query: 'migration timeout', source: 'discord' })
    assert.equal(dc.hits[0].chat_id, 'dc:900000000000000010')
    assert.equal(dc.hits[0].chat_name, 'Hack Club Demo #deploys')
    const ctx = readMessageContext(dbPath, { chat_id: 'dc:900000000000000010', message_id: '1300000000000000001' })!
    const reply = ctx.messages.find(m => m.message_id === '1300000000000000002')!
    assert.equal(reply.role, 'direct_reply')
    assert.equal(reply.url, 'https://discord.com/channels/900000000000000001/900000000000000010/1300000000000000002')
    const fwd = ctx.messages.find(m => m.message_id === '1300000000000000004')!
    assert.equal(fwd.reply_to_id, null)

    // WhatsApp: multi-line messages joined, system/media/deleted skipped, "edited" tag stripped, no url
    const wa = queryIntelDb(dbPath, { query: 'speaker notes', source: 'wa' })
    assert.equal(wa.hits[0].text, 'I do, uploading now\nalso the speaker notes are in the second tab')
    assert.equal(wa.hits[0].chat_name, 'Study Group')
    assert.equal(wa.hits[0].url, '')
    assert.equal(wa.hits[0].date, '2026-12-01 21:43 UTC')
    const edited = queryIntelDb(dbPath, { query: 'deadline Monday', source: 'wa' })
    assert.equal(edited.hits[0].text, 'Thanks! Deadline moved to Monday 10am')

    // iOS format, day-first dates, bidi marks, non-Latin text
    const ru = queryIntelDb(dbPath, { query: 'хлеб' })
    assert.equal(ru.hits[0].sender_name, 'Mãe')
    assert.equal(ru.hits[0].date, '2026-12-13 08:15 UTC')
    assert.equal(queryIntelDb(dbPath, { query: 'cafe' }).hits.length, 2)
  })
})

test('WhatsApp ids are stable across rebuilds', async () => {
  const ids: string[][] = []
  for (let i = 0; i < 2; i++) {
    await withDb((dbPath) => {
      ids.push(queryIntelDb(dbPath, { query: 'slides', source: 'wa' }).hits.map(h => h.message_id))
    })
  }
  assert.equal(ids[0].length, 1)
  assert.deepEqual(ids[0], ids[1])
})

test('time windows are anchored to the newest indexed message', async () => {
  await withDb((dbPath) => {
    // newest message is 2026-12-13; the Discord thread is ~3 weeks older
    assert.equal(queryIntelDb(dbPath, { query: 'staging deploy', days: 7 }).hits.length, 0)
    assert.equal(queryIntelDb(dbPath, { query: 'staging deploy', days: 30 }).hits.length, 1)
    const recent = listRecentMessages(dbPath, { days: 1 })
    assert.ok(recent.length >= 1)
    assert.ok(recent.every(m => m.source === 'wa'))
    const recentDiscord = listRecentMessages(dbPath, { source: 'discord', days: 1 })
    assert.equal(recentDiscord.length, 3)
  })
})

test('TG_INTEL_TZ changes the display timezone and labels it', () => {
  const prev = process.env.TG_INTEL_TZ
  try {
    process.env.TG_INTEL_TZ = 'America/Los_Angeles'
    assert.equal(formatTime(1795168860), '2026-11-20 02:01 America/Los_Angeles')
    process.env.TG_INTEL_TZ = 'Not/AZone'
    assert.equal(formatTime(1795168860), '2026-11-20 10:01 UTC')
  }
  finally {
    if (prev === undefined)
      delete process.env.TG_INTEL_TZ
    else
      process.env.TG_INTEL_TZ = prev
  }
})

test('verify_citations: verified, fuzzy-safe normalization and ellipsis', async () => {
  await withDb((dbPath) => {
    const r = verifyCitations(dbPath, [
      { chat_id: 'dc:900000000000000010', message_id: '1300000000000000002', quote: 'Root cause is the missing index on events.user_id', sender: 'Sam' },
      { chat_id: 'dc:900000000000000010', message_id: '1300000000000000002', quote: '“bumped the timeout to 900s … missing index”' },
      { chat_id: '1777000001', message_id: '12', quote: 'Install build-essential first', sender: '@jonas' },
    ])
    assert.equal(r.all_verified, true, JSON.stringify(r.results, null, 2))
    assert.equal(r.counts.verified, 3)
    assert.equal(r.results[0].actual?.url, 'https://discord.com/channels/900000000000000001/900000000000000010/1300000000000000002')
  })
})

test('verify_citations: catches invented, misattributed and misplaced quotes', async () => {
  await withDb((dbPath) => {
    const r = verifyCitations(dbPath, [
      // invented: the reply never says the timeout was the root cause
      { chat_id: 'dc:900000000000000010', message_id: '1300000000000000002', quote: 'the timeout was the root cause' },
      // real words, wrong person
      { chat_id: 'dc:900000000000000010', message_id: '1300000000000000002', quote: 'Bumped the timeout to 900s', sender: 'Priya' },
      // real words, wrong message id -> found_in points to the right one
      { chat_id: 'dc:900000000000000010', message_id: '1300000000000000001', quote: 'missing index on events.user_id' },
      // message does not exist
      { chat_id: 'dc:900000000000000010', message_id: '42', quote: 'Bumped the timeout to 900s' },
      // too short to prove anything
      { chat_id: '1777000001', message_id: '12', quote: 'first' },
      // ellipsis segments out of order
      { chat_id: 'dc:900000000000000010', message_id: '1300000000000000002', quote: 'missing index ... bumped the timeout' },
    ])
    assert.equal(r.all_verified, false)
    assert.deepEqual(r.results.map(x => x.status), [
      'not_in_message',
      'wrong_sender',
      'not_in_message',
      'message_not_found',
      'too_short',
      'not_in_message',
    ])
    assert.match(r.results[0].actual!.text, /Bumped the timeout to 900s/)
    assert.equal(r.results[2].found_in?.[0].message_id, '1300000000000000002')
    assert.equal(r.results[3].found_in?.[0].message_id, '1300000000000000002')
    assert.match(r.results[1].note, /written by Sam/)

    // quote starting mid-word still finds its real message
    const partial = verifyCitations(dbPath, [{ chat_id: 'dc:900000000000000010', message_id: '1300000000000000001', quote: 'umped the timeout to 900s and it went' }])
    assert.equal(partial.results[0].found_in?.[0].message_id, '1300000000000000002')
  })
})

test('verify_citations: CJK quotes need 3+ characters and match exactly', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'receipts-cjk-'))
  const dbPath = join(directory, 'intel.db')
  try {
    buildIntelDb({ dbPath, exportDir: 'test/fixtures' })
    const r = verifyCitations(dbPath, [
      { chat_id: 'g1', message_id: '1', quote: 'PostgreSQL 启动失败' },
      { chat_id: 'g1', message_id: '1', quote: '失败' },
      { chat_id: 'g1', message_id: '1', quote: 'PostgreSQL 启动成功' },
    ])
    assert.deepEqual(r.results.map(x => x.status), ['verified', 'too_short', 'not_in_message'])
  }
  finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('real-world edge cases: Discord threads/bots/forwards, WhatsApp system lines', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'receipts-edge-'))
  const dbPath = join(directory, 'intel.db')
  try {
    buildIntelDb({ dbPath, discordDir: 'test/fixtures-edge', whatsappDir: 'test/fixtures-edge' })
    const all = (source: 'discord' | 'wa') => listRecentMessages(dbPath, { source, days: 365, limit: 100 })

    const dc = all('discord')
    assert.deepEqual(dc.map(m => m.message_id).sort(), ['3', '4', '5'], 'pinned / recipient-add system messages skipped; numeric kinds kept')
    assert.equal(dc[0].chat_name, 'Direct Messages #help › postgres won\'t start')
    assert.match(dc.find(m => m.message_id === '4')!.text, /expired TLS certificate[\s\S]*Owner: Priya/)
    assert.equal(dc.find(m => m.message_id === '5')!.text, '[forwarded] Maintenance window moved to Sunday 02:00 UTC')
    assert.match(dc[0].url, /^https:\/\/discord\.com\/channels\/@me\/777\//)

    const wa = all('wa').map(m => m.text).sort()
    assert.deepEqual(wa, ['Real message with colon: still counts as a message', 'The venue is Kamp Abant, see you there'])
  }
  finally {
    await rm(directory, { recursive: true, force: true })
  }
})
