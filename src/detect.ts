/**
 * Point Receipts at files, folders or .zip archives; it figures out what each file is.
 * Used by `receipts import` and the `import_exports` MCP tool.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'

import type { ImportContext, MessageRow } from './sources/common.ts'
import { importDiscordExport, isDiscordExport } from './sources/discord.ts'
import { importTelegramDesktop, importTelegramJsonl } from './sources/telegram.ts'
import { looksLikeWhatsApp, parseWhatsAppText, whatsappChatName } from './sources/whatsapp.ts'
import { importXBookmarks, importXPosts, parseXFollowing } from './sources/x.ts'

export type DetectedFormat =
  | 'telegram-json' | 'telegram-jsonl' | 'discord' | 'whatsapp'
  | 'x-posts' | 'x-following' | 'x-bookmarks'
  | 'telegram-html' | 'unsupported'

export interface FileReport {
  file: string
  format: DetectedFormat
  messages: number
  note?: string
}

interface InputFile {
  /** display path, e.g. "Downloads/WhatsApp Chat - Family.zip/_chat.txt" */
  name: string
  /** name used for chat naming (zip name for WhatsApp archives) */
  hint: string
  content: string
  mtime: number
}

const MAX_FILES = 20000
const MAX_TEXT_BYTES = 512 * 1024 * 1024
const MAX_ZIP_BYTES = 1900 * 1024 * 1024
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '__MACOSX'])
const TEXT_EXT = new Set(['.json', '.jsonl', '.txt', '.html', '.htm'])

/** Minimal zip reader (store + deflate, no zip64): enough for chat exports. */
export function readZip(buf: Buffer): Array<{ name: string, data: Buffer }> {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054B50) {
      eocd = i
      break
    }
  }
  if (eocd < 0)
    throw new Error('not a zip file (or zip64, which is not supported)')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out: Array<{ name: string, data: Buffer }> = []
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014B50)
      throw new Error('corrupt zip central directory')
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    p += 46 + nameLen + extraLen + commentLen
    if (name.endsWith('/'))
      continue
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + lNameLen + lExtraLen
    const raw = buf.subarray(start, start + compSize)
    if (method === 0)
      out.push({ name, data: Buffer.from(raw) })
    else if (method === 8)
      out.push({ name, data: inflateRawSync(raw) })
  }
  return out
}

/** Lets incremental sync skip files that have not changed since the last import (same path, size and mtime). */
export interface SeenFiles {
  isSeen: (path: string, size: number, mtime: number) => boolean
  mark: (path: string, size: number, mtime: number) => void
}

function gather(path: string, files: InputFile[], notes: FileReport[], seen?: SeenFiles) {
  if (files.length >= MAX_FILES)
    return
  let st
  try {
    st = statSync(path)
  }
  catch {
    return
  }
  if (st.isDirectory()) {
    for (const entry of readdirSync(path).sort()) {
      if (entry.startsWith('.') || SKIP_DIRS.has(entry))
        continue
      gather(join(path, entry), files, notes, seen)
    }
    return
  }
  const ext = extname(path).toLowerCase()
  const mtime = Math.floor(st.mtimeMs / 1000)
  if (ext !== '.zip' && !TEXT_EXT.has(ext))
    return
  if (seen) {
    if (seen.isSeen(path, st.size, mtime))
      return
    seen.mark(path, st.size, mtime)
  }
  if ((ext === '.zip' && st.size > MAX_ZIP_BYTES) || (TEXT_EXT.has(ext) && st.size > MAX_TEXT_BYTES)) {
    notes.push({ file: path, format: 'unsupported', messages: 0, note: `skipped: ${Math.round(st.size / 1048576)} MB is too large (export without media)` })
    return
  }
  if (ext === '.zip') {
    try {
      for (const entry of readZip(readFileSync(path))) {
        const eext = extname(entry.name).toLowerCase()
        if (!TEXT_EXT.has(eext) || basename(entry.name).startsWith('.') || entry.name.startsWith('__MACOSX'))
          continue
        // WhatsApp iOS archives contain "_chat.txt": the chat name lives in the zip's file name
        const hint = basename(entry.name) === '_chat.txt' ? basename(path) : entry.name
        files.push({ name: `${path}/${entry.name}`, hint, content: entry.data.toString('utf8'), mtime })
      }
    }
    catch (error) {
      notes.push({ file: path, format: 'unsupported', messages: 0, note: `could not read zip: ${(error as Error).message}` })
    }
    return
  }
  if (TEXT_EXT.has(ext))
    files.push({ name: path, hint: path, content: readFileSync(path, 'utf8'), mtime })
}

function detect(f: InputFile): { format: DetectedFormat, data?: unknown, note?: string } {
  const ext = extname(f.name).toLowerCase()
  const base = basename(f.name)
  const text = f.content.replace(/^\uFEFF/, '')
  if (ext === '.jsonl')
    return text.includes('"chatId"') ? { format: 'telegram-jsonl' } : { format: 'unsupported', note: 'JSONL without chatId fields' }
  if (ext === '.html' || ext === '.htm') {
    if (/class="message default|tgme_|Exported Data/i.test(text.slice(0, 20000)))
      return { format: 'telegram-html', note: 'Telegram HTML export is not supported: in Telegram Desktop choose "Export chat history" -> Format: JSON' }
    return { format: 'unsupported' }
  }
  if (ext === '.txt')
    return looksLikeWhatsApp(text) ? { format: 'whatsapp' } : { format: 'unsupported', note: 'not a WhatsApp chat export' }
  // .json
  if (/^posts-.+\.json$/.test(base))
    return { format: 'x-posts' }
  if (base === 'following.json')
    return { format: 'x-following' }
  if (base === 'bookmarks.json')
    return { format: 'x-bookmarks' }
  let data: Record<string, unknown>
  try {
    data = JSON.parse(text)
  }
  catch {
    return { format: 'unsupported', note: 'invalid JSON' }
  }
  if (isDiscordExport(data))
    return { format: 'discord' }
  if (Array.isArray(data?.messages) || Array.isArray((data?.chats as { list?: unknown })?.list))
    return { format: 'telegram-json' }
  return { format: 'unsupported', note: 'JSON file is not a Telegram, Discord or X export' }
}

export function collectFromPaths(paths: string[], ctx: ImportContext, seen?: SeenFiles): { rows: MessageRow[], files: FileReport[] } {
  const inputs: InputFile[] = []
  const files: FileReport[] = []
  for (const p of paths) {
    if (!existsSync(p)) {
      files.push({ file: p, format: 'unsupported', messages: 0, note: 'path not found' })
      continue
    }
    gather(p, inputs, files, seen)
  }

  const detected = inputs.map(f => ({ f, ...detect(f) }))
  const userNames = new Map<string, string>()
  for (const d of detected.filter(d => d.format === 'x-following')) {
    for (const [k, v] of parseXFollowing(d.f.content))
      userNames.set(k, v)
    files.push({ file: d.f.name, format: d.format, messages: 0, note: `${userNames.size} display names` })
  }

  const rows: MessageRow[] = []
  for (const d of detected) {
    if (d.format === 'x-following')
      continue
    let got: MessageRow[] = []
    try {
      switch (d.format) {
        case 'telegram-json': got = importTelegramDesktop(d.f.content, ctx); break
        case 'telegram-jsonl': got = importTelegramJsonl(d.f.content, ctx); break
        case 'discord': got = importDiscordExport(d.f.content, ctx); break
        case 'whatsapp': got = parseWhatsAppText(d.f.content, whatsappChatName(d.f.hint), ctx); break
        case 'x-posts': got = importXPosts(d.f.content, basename(d.f.name).replace(/^posts-/, '').replace(/\.json$/, ''), userNames, d.f.mtime, ctx); break
        case 'x-bookmarks': got = importXBookmarks(d.f.content, d.f.mtime, ctx); break
      }
    }
    catch (error) {
      files.push({ file: d.f.name, format: d.format, messages: 0, note: `failed to parse: ${(error as Error).message}` })
      continue
    }
    rows.push(...got)
    // Only report unsupported files that look like they were meant as exports (keeps folder scans quiet)
    if (d.format !== 'unsupported' || d.note?.startsWith('JSON file') || d.note === 'invalid JSON')
      files.push({ file: d.f.name, format: d.format, messages: got.length, ...(d.note ? { note: d.note } : {}) })
  }
  return { rows, files }
}
