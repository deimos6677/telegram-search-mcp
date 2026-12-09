import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import type { ImportContext, MessageRow } from './common.ts'

/**
 * Reads an X (Twitter) directory: `posts-<handle>.json` ([{id, at, text}]),
 * optional `following.json` ([{handle, name}]) and `bookmarks.json` ([string]).
 */
export function importX(dir: string, ctx: ImportContext): MessageRow[] {
  if (!dir || !existsSync(dir))
    return []
  const rows: MessageRow[] = []
  const userNames = new Map<string, string>()
  const followingPath = join(dir, 'following.json')
  if (existsSync(followingPath)) {
    for (const user of JSON.parse(readFileSync(followingPath, 'utf8'))) {
      if (user?.handle)
        userNames.set(String(user.handle), String(user.name ?? user.handle))
    }
  }
  const postFiles = readdirSync(dir).filter(name => /^posts-.+\.json$/.test(name)).sort()
  for (const file of postFiles) {
    const handle = file.replace(/^posts-/, '').replace(/\.json$/, '')
    const fullPath = join(dir, file)
    const fallbackTs = Math.floor(statSync(fullPath).mtimeMs / 1000)
    const display = userNames.get(handle)
    const chatId = `x:@${handle}`
    if (ctx.excludedChats.has(chatId))
      continue
    const chatName = ctx.chats[chatId]?.name ?? (display && display !== handle ? `X @${handle} (${display})` : `X @${handle}`)
    for (const post of JSON.parse(readFileSync(fullPath, 'utf8'))) {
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
  }

  const bookmarksPath = join(dir, 'bookmarks.json')
  if (existsSync(bookmarksPath) && !ctx.excludedChats.has('x:bookmarks')) {
    const fallbackTs = Math.floor(statSync(bookmarksPath).mtimeMs / 1000)
    const bookmarks = JSON.parse(readFileSync(bookmarksPath, 'utf8'))
    bookmarks.forEach((entry: unknown, idx: number) => {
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
  }
  return rows
}
