import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { queryIntelDb, readMessageContext } from '../src/db.ts'
import { syncDiscordLive } from '../src/import.ts'
import type { FetchLike } from '../src/sources/discord-live.ts'

// Fake Discord REST API (v10 shapes). Messages are returned newest-first, like the real API.
function fakeDiscord(state: { messages: Array<Record<string, unknown>>, rateLimitOnce?: boolean, token?: string }) {
  const calls: string[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push(url.replace('https://discord.com/api/v10', ''))
    const reply = (status: number, body: unknown) => ({ status, headers: { get: () => null }, json: async () => body })
    if (init?.headers?.Authorization !== `Bot ${state.token ?? 'good'}`)
      return reply(401, { message: '401: Unauthorized' })
    if (state.rateLimitOnce) {
      state.rateLimitOnce = false
      return reply(429, { retry_after: 0.01 })
    }
    const u = new URL(url)
    if (u.pathname.endsWith('/channels/555'))
      return reply(200, { id: '555', name: 'deploys', guild_id: '42' })
    if (u.pathname.endsWith('/guilds/42'))
      return reply(200, { id: '42', name: 'Lumen Hack' })
    if (u.pathname.endsWith('/channels/555/messages')) {
      const limit = Number(u.searchParams.get('limit') ?? 50)
      const after = u.searchParams.get('after')
      const before = u.searchParams.get('before')
      let list = [...state.messages].sort((a, b) => (BigInt(String(b.id)) > BigInt(String(a.id)) ? 1 : -1))
      if (after)
        list = list.filter(m => BigInt(String(m.id)) > BigInt(after)).slice(-limit)
      else if (before)
        list = list.filter(m => BigInt(String(m.id)) < BigInt(before)).slice(0, limit)
      else
        list = list.slice(0, limit)
      return reply(200, list)
    }
    return reply(404, {})
  }
  return { fetchImpl, calls }
}

const msg = (id: number, content: string, extra: Record<string, unknown> = {}) => ({
  id: String(1000 + id),
  type: 0,
  timestamp: new Date(Date.UTC(2026, 11, 1, 10, id)).toISOString(),
  content,
  author: { id: '7', username: 'priya.codes', global_name: 'Priya' },
  ...extra,
})

test('Discord live sync: backfill, then only new messages; replies, forwards, system messages', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'receipts-dclive-'))
  const db = join(dir, 'intel.db')
  const env = { ...process.env }
  process.env.DISCORD_BOT_TOKEN = 'good'
  process.env.RECEIPTS_DISCORD_CHANNELS = '555'
  try {
    const state = {
      rateLimitOnce: true,
      messages: [
        msg(1, 'Staging migration times out after 300s'),
        msg(2, 'Raised the timeout to 900s, root cause is a missing index', { type: 19, message_reference: { type: 0, message_id: '1001', channel_id: '555' }, author: { id: '8', username: 'samk', global_name: 'Sam' } }),
        msg(3, '', { type: 7 }), // member join (system)
        msg(4, '', { message_reference: { type: 1, message_id: '9', channel_id: '777' }, message_snapshots: [{ message: { content: 'Maintenance window moved to Sunday' } }] }),
      ],
    }
    const api = fakeDiscord(state)
    const first = (await syncDiscordLive(db, { fetchImpl: api.fetchImpl }))!
    assert.equal(first.added, 3)
    assert.equal(first.channels[0].name, 'Lumen Hack #deploys')

    const hit = queryIntelDb(db, { query: 'root cause index' }).hits[0]
    assert.equal(hit.url, 'https://discord.com/channels/42/555/1002')
    assert.equal(hit.sender_name, 'Sam')
    const ctx = readMessageContext(db, { chat_id: 'dc:555', message_id: '1001' })!
    assert.equal(ctx.messages.find(m => m.message_id === '1002')!.role, 'direct_reply')
    assert.equal(queryIntelDb(db, { query: 'maintenance window' }).hits[0].text, '[forwarded] Maintenance window moved to Sunday')
    assert.equal(queryIntelDb(db, { query: 'maintenance window' }).hits[0].reply_to_id, null)

    // a new message arrives; the next sync asks only for messages after the cursor
    state.messages.push(msg(5, 'Rate limit bumped to 120 requests per minute'))
    api.calls.length = 0
    const second = (await syncDiscordLive(db, { fetchImpl: api.fetchImpl }))!
    assert.equal(second.added, 1)
    assert.ok(api.calls.some(c => c.includes('after=1004')), `expected an after= request, got ${api.calls.join(' ')}`)
    assert.equal((await syncDiscordLive(db, { fetchImpl: api.fetchImpl }))!.added, 0)
  }
  finally {
    process.env = env
    await rm(dir, { recursive: true, force: true })
  }
})

test('Discord live sync: clear error for a bad token, and off when not configured', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'receipts-dclive-bad-'))
  const env = { ...process.env }
  try {
    delete process.env.DISCORD_BOT_TOKEN
    assert.equal(await syncDiscordLive(join(dir, 'x.db')), null)
    process.env.DISCORD_BOT_TOKEN = 'wrong'
    process.env.RECEIPTS_DISCORD_CHANNELS = '555'
    await assert.rejects(syncDiscordLive(join(dir, 'x.db'), { fetchImpl: fakeDiscord({ messages: [] }).fetchImpl }), /401/)
  }
  finally {
    process.env = env
    await rm(dir, { recursive: true, force: true })
  }
})
