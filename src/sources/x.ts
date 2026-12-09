import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import type { ImportContext, MessageRow } from './common.ts'

/** following.json: [{handle, name}] -> handle => display name */
export function parseXFollowing(content: string): Map<string, string> {
  const names = new Map<string, string>()
  for (const user of JSON.parse(content)) {
    if (user?.handle)
      names.set(String(user.handle).replace(/^@/, ''), String(user.name ?? user.handle))
  }
  return names
}

/** posts-<handle>.json: [{id, at, text}] */
export function importXPosts(content: string, handle: string, userNames: Map<string, string>, fallbackTs: number, ctx: ImportContext): MessageRow[] {
  const display = userNames.get(handle)
  const chatId = `x:@${handle}`
  if (ctx.excludedChats.has(chatId))
    return []
  const chatName = ctx.chats[chatId]?.name ?? (display && display !== handle ? `X @${handle} (${display})` : `X @${handle}`)
  const rows: MessageRow[] = []
  for (const post of JSON.parse(content)) {
    const body = String(post?.text ?? '').trim()
    const rawId = String(post?.id ?? '').trim()
    if (!body || !rawId)
      continue
    const msgId = rawId.split('/').pop() || rawId
    const parsedTs = post.at ? Math.floor(Date.parse(post.at) / 1000) : Number.NaN
    rows.push({
      source: 'x',
      chatId,
      chatName,
      msgId,
      senderId: `@${handle}`,
      senderName: display ? `${display} (@${handle})` : `@${handle}`,
      timestamp: Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : fallbackTs,
      replyToId: null,
      text: body,
      url: rawId.startsWith('http') ? rawId : `https://x.com${rawId}`,
    })
  }
  return rows
}

/** bookmarks.json: [string] */
export function importXBookmarks(content: string, fallbackTs: number, ctx: ImportContext): MessageRow[] {
  if (ctx.excludedChats.has('x:bookmarks'))
    return []
  const rows: MessageRow[] = []
  JSON.parse(content).forEach((entry: unknown, idx: number) => {
    const body = String(entry ?? '').trim()
    if (!body)
      return
    rows.push({
      source: 'x',
      chatId: 'x:bookmarks',
      chatName: ctx.chats['x:bookmarks']?.name ?? 'X Bookmarks',
      msgId: `bm-${idx + 1}`,
      senderId: '@bookmark',
      senderName: 'X bookmark',
      timestamp: fallbackTs,
      replyToId: null,
      text: body,
      url: 'https://x.com/i/bookmarks',
    })
  })
  return rows
}

/**
 * Reads an X (Twitter) directory: `posts-<handle>.json` ([{id, at, text}]),
 * optional `following.json` ([{handle, name}]) and `bookmarks.json` ([string]).
 */
export function importX(dir: string, ctx: ImportContext): MessageRow[] {
  if (!dir || !existsSync(dir))
    return []
  const rows: MessageRow[] = []
  const followingPath = join(dir, 'following.json')
  const userNames = existsSync(followingPath) ? parseXFollowing(readFileSync(followingPath, 'utf8')) : new Map<string, string>()
  for (const file of readdirSync(dir).filter(name => /^posts-.+\.json$/.test(name)).sort()) {
    const fullPath = join(dir, file)
    const handle = file.replace(/^posts-/, '').replace(/\.json$/, '')
    rows.push(...importXPosts(readFileSync(fullPath, 'utf8'), handle, userNames, Math.floor(statSync(fullPath).mtimeMs / 1000), ctx))
  }
  const bookmarksPath = join(dir, 'bookmarks.json')
  if (existsSync(bookmarksPath))
    rows.push(...importXBookmarks(readFileSync(bookmarksPath, 'utf8'), Math.floor(statSync(bookmarksPath).mtimeMs / 1000), ctx))
  return rows
}
