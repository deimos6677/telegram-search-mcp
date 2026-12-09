/**
 * Discord live sync (beta): pulls new messages with a bot token through Discord's official REST API.
 *
 * - The bot must be invited to the server by an admin, with the "Message Content" privileged intent enabled
 *   and permission to read message history in the channels you list. (User tokens are not supported:
 *   automating a personal account breaks Discord's Terms of Service.)
 * - The token is read from DISCORD_BOT_TOKEN only; it is never written to the index or any file.
 * - Incremental: the newest synced message id per channel is kept in the index; the first sync backfills
 *   up to RECEIPTS_DISCORD_BACKFILL messages (default 1000) per channel.
 */
import type { ChatMeta, MessageRow } from './common.ts'
import { resolveSenderName } from './common.ts'

const API = 'https://discord.com/api/v10'
// DEFAULT, REPLY, CHAT_INPUT_COMMAND, THREAD_STARTER_MESSAGE, CONTEXT_MENU_COMMAND: user-visible content
const CONTENT_TYPES = new Set([0, 19, 20, 21, 23])

interface ApiMessage {
  id: string
  type: number
  timestamp: string
  content: string
  author: { id: string, username: string, global_name?: string | null }
  member?: { nick?: string | null }
  message_reference?: { type?: number, message_id?: string, channel_id?: string }
  message_snapshots?: Array<{ message: { content?: string } }>
  embeds?: Array<{ title?: string, description?: string, fields?: Array<{ name?: string, value?: string }> }>
}

export type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ status: number, headers: { get: (k: string) => string | null }, json: () => Promise<unknown> }>

async function api<T>(path: string, token: string, fetchImpl: FetchLike): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetchImpl(`${API}${path}`, { headers: { 'Authorization': `Bot ${token}`, 'User-Agent': 'Receipts (local MCP chat index, 0.3)' } })
    if (res.status === 429) {
      const body = await res.json() as { retry_after?: number }
      await new Promise(r => setTimeout(r, Math.ceil((body.retry_after ?? 1) * 1000)))
      continue
    }
    if (res.status === 401)
      throw new Error('Discord rejected the bot token (401). Check DISCORD_BOT_TOKEN.')
    if (res.status === 403)
      throw new Error(`Discord denied access to ${path} (403): the bot needs View Channel + Read Message History there.`)
    if (res.status >= 400)
      throw new Error(`Discord API ${path} failed with HTTP ${res.status}`)
    return await res.json() as T
  }
  throw new Error(`Discord API ${path}: still rate limited after 5 attempts`)
}

function toRow(m: ApiMessage, chatId: string, chatName: string, channelId: string, guildId: string, names: Record<string, string>): MessageRow | null {
  if (!CONTENT_TYPES.has(m.type))
    return null
  const embeds = (m.embeds ?? [])
    .map(e => [e.title, e.description, ...(e.fields ?? []).map(f => [f.name, f.value].filter(Boolean).join(': '))].filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n\n')
  const forwarded = m.message_reference?.type === 1 ? (m.message_snapshots?.[0]?.message.content ?? '').trim() : ''
  const content = (m.content ?? '').trim()
  const text = forwarded ? `${content ? `${content}\n` : ''}[forwarded] ${forwarded}` : (content || embeds)
  if (!text)
    return null
  const ref = m.message_reference
  const isReply = ref?.message_id && ref.type !== 1 && (!ref.channel_id || ref.channel_id === channelId)
  return {
    source: 'discord',
    chatId,
    chatName,
    msgId: m.id,
    senderId: m.author.id,
    senderName: resolveSenderName(m.author.id, m.member?.nick || m.author.global_name || m.author.username, names),
    timestamp: Math.floor(Date.parse(m.timestamp) / 1000),
    replyToId: isReply ? String(ref!.message_id) : null,
    text,
    url: `https://discord.com/channels/${guildId}/${channelId}/${m.id}`,
  }
}

const snowflakeGt = (a: string, b: string) => BigInt(a) > BigInt(b)

export interface DiscordSyncResult {
  rows: MessageRow[]
  cursors: Record<string, string>
  channels: Array<{ channel_id: string, name: string, fetched: number }>
}

/**
 * Fetches messages newer than `cursors[channelId]` for each channel.
 * Pure function of the API (fetch is injectable for tests); writing rows and cursors is the caller's job.
 */
export async function fetchDiscordUpdates(options: {
  token: string
  channelIds: string[]
  cursors: Record<string, string>
  chats?: Record<string, ChatMeta>
  names?: Record<string, string>
  backfill?: number
  fetchImpl?: FetchLike
}): Promise<DiscordSyncResult> {
  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike)
  const backfill = options.backfill ?? 1000
  const rows: MessageRow[] = []
  const cursors: Record<string, string> = { ...options.cursors }
  const channels: DiscordSyncResult['channels'] = []
  for (const channelId of options.channelIds) {
    const channel = await api<{ id: string, name?: string, guild_id?: string }>(`/channels/${channelId}`, options.token, fetchImpl)
    const guild = channel.guild_id ? await api<{ name: string }>(`/guilds/${channel.guild_id}`, options.token, fetchImpl) : null
    const chatId = `dc:${channelId}`
    const chatName = options.chats?.[chatId]?.name ?? `${guild?.name ?? 'Direct Messages'} #${channel.name ?? channelId}`
    const guildId = channel.guild_id ?? '@me'
    const batch: ApiMessage[] = []
    const after = cursors[channelId]
    if (after) {
      // forward paging: everything newer than the cursor
      let cursor = after
      for (;;) {
        const page = await api<ApiMessage[]>(`/channels/${channelId}/messages?limit=100&after=${cursor}`, options.token, fetchImpl)
        if (!page.length)
          break
        batch.push(...page)
        cursor = page.reduce((max, m) => (snowflakeGt(m.id, max) ? m.id : max), cursor)
        if (page.length < 100)
          break
      }
    }
    else {
      // first sync: backfill the most recent messages, newest first
      let before: string | undefined
      while (batch.length < backfill) {
        const page = await api<ApiMessage[]>(`/channels/${channelId}/messages?limit=${Math.min(100, backfill - batch.length)}${before ? `&before=${before}` : ''}`, options.token, fetchImpl)
        if (!page.length)
          break
        batch.push(...page)
        before = page.reduce((min, m) => (snowflakeGt(min, m.id) ? m.id : min), page[0].id)
        if (page.length < 100)
          break
      }
    }
    for (const m of batch) {
      const row = toRow(m, chatId, chatName, channelId, guildId, options.names ?? {})
      if (row)
        rows.push(row)
      if (!cursors[channelId] || snowflakeGt(m.id, cursors[channelId]))
        cursors[channelId] = m.id
    }
    channels.push({ channel_id: channelId, name: chatName, fetched: batch.length })
  }
  return { rows, cursors, channels }
}
