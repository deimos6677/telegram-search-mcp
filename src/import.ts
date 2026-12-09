import { existsSync } from 'node:fs'
import { delimiter } from 'node:path'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { DbBuildStats } from './db.ts'
import { buildIntelDb, hasMessages, loadIntelConfig, openWritable, writeIndex } from './db.ts'
import type { FileReport, SeenFiles } from './detect.ts'
import { collectFromPaths } from './detect.ts'
import type { FetchLike } from './sources/discord-live.ts'
import { fetchDiscordUpdates } from './sources/discord-live.ts'

/** Repo root, so default paths work no matter which directory an MCP client starts the server from. */
export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const DEMO_DB = join(REPO_ROOT, 'data', 'demo.db')
export const DEMO_DIR = join(REPO_ROOT, 'examples', 'demo')

export function expandPath(p: string): string {
  const clean = p.trim().replace(/^["']|["']$/g, '')
  const home = clean === '~' || clean.startsWith('~/') || clean.startsWith('~\\') ? join(homedir(), clean.slice(1)) : clean
  return isAbsolute(home) ? home : resolve(home)
}

/** Where your own data goes: TG_INTEL_DB, else <repo>/data/intel.db. Relative TG_INTEL_DB is resolved against the repo. */
export function userDbPath(): string {
  const env = process.env.TG_INTEL_DB?.trim()
  if (!env)
    return join(REPO_ROOT, 'data', 'intel.db')
  return isAbsolute(env) ? env : resolve(REPO_ROOT, env)
}

/** Builds the synthetic demo index if it is missing. */
export function ensureDemoDb(): string {
  if (!existsSync(DEMO_DB)) {
    buildIntelDb({
      dbPath: DEMO_DB,
      exportDir: join(DEMO_DIR, 'telegram'),
      discordDir: join(DEMO_DIR, 'discord'),
      whatsappDir: join(DEMO_DIR, 'whatsapp'),
      xDir: join(DEMO_DIR, 'x'),
    })
  }
  return DEMO_DB
}

export interface ImportReport {
  watching?: string[]
  db: string
  added: number
  already_indexed: number
  files: FileReport[]
  totals: Pick<DbBuildStats, 'tgMessages' | 'discordMessages' | 'waMessages' | 'xMessages' | 'totalMessages'>
  hint?: string
}

function seenTracker(dbPath: string, skipUnchanged: boolean): SeenFiles & { pending: Array<[string, number, number]> } {
  const known = new Map<string, string>()
  if (skipUnchanged && existsSync(dbPath)) {
    const db = openWritable(dbPath)
    try {
      for (const r of db.prepare('SELECT path, size, mtime FROM seen_files').all() as Array<{ path: string, size: number, mtime: number }>)
        known.set(r.path, `${r.size}:${r.mtime}`)
    }
    finally {
      db.close()
    }
  }
  const pending: Array<[string, number, number]> = []
  return {
    pending,
    isSeen: (path, size, mtime) => known.get(path) === `${size}:${mtime}`,
    mark: (path, size, mtime) => {
      pending.push([path, size, mtime])
    },
  }
}

function saveWatchState(dbPath: string, opts: { seen?: Array<[string, number, number]>, watch?: string[], clearSeen?: boolean, synced?: boolean }) {
  const db = openWritable(dbPath)
  try {
    db.exec('BEGIN')
    if (opts.clearSeen)
      db.exec('DELETE FROM seen_files')
    const putSeen = db.prepare('INSERT OR REPLACE INTO seen_files (path, size, mtime) VALUES (?, ?, ?)')
    for (const [p, size, mtime] of opts.seen ?? [])
      putSeen.run(p, size, mtime)
    const putWatch = db.prepare('INSERT OR IGNORE INTO watch_paths (path, added_at) VALUES (?, ?)')
    for (const p of opts.watch ?? [])
      putWatch.run(p, new Date().toISOString())
    if (opts.synced)
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('last_sync', new Date().toISOString())
    db.exec('COMMIT')
  }
  finally {
    db.close()
  }
}

/** Folders watched for new exports: those saved with `import --watch` / `import_exports {watch: true}` plus RECEIPTS_WATCH. */
export function watchedPaths(dbPath: string): string[] {
  const fromEnv = (process.env.RECEIPTS_WATCH ?? '').split(delimiter).map(s => s.trim()).filter(Boolean).map(expandPath)
  const fromDb: string[] = []
  if (existsSync(dbPath)) {
    const db = openWritable(dbPath)
    try {
      fromDb.push(...(db.prepare('SELECT path FROM watch_paths ORDER BY path').all() as Array<{ path: string }>).map(r => r.path))
    }
    finally {
      db.close()
    }
  }
  return [...new Set([...fromDb, ...fromEnv])]
}

/** Detects formats under the given files/folders/zips and merges (or replaces) them into the index. */
export function importExports(dbPath: string, paths: string[], options: { replace?: boolean, watch?: boolean, configPath?: string } = {}): ImportReport {
  const config = loadIntelConfig(options.configPath)
  const ctx = { chats: config.chats, excludedChats: config.excludedChats, names: {} }
  const abs = paths.map(expandPath)
  const seen = seenTracker(dbPath, false)
  const { rows, files } = collectFromPaths(abs, ctx, seen)
  const watching = options.watch ? abs.filter(p => existsSync(p)) : undefined
  if (!rows.length) {
    if (watching?.length)
      saveWatchState(dbPath, { watch: watching, seen: seen.pending })
    const html = files.some(f => f.format === 'telegram-html')
    return {
      db: dbPath,
      ...(watching ? { watching } : {}),
      added: 0,
      already_indexed: 0,
      files,
      totals: { tgMessages: 0, discordMessages: 0, waMessages: 0, xMessages: 0, totalMessages: 0 },
      hint: html
        ? 'Telegram exported HTML. Re-export with Format: JSON (Telegram Desktop -> chat -> ... -> Export chat history).'
        : `No chat exports found${watching?.length ? ' yet; the folder is now watched and new exports will be picked up automatically' : ''}. Supported: Telegram Desktop JSON (result.json), DiscordChatExporter JSON, WhatsApp "Export chat" .txt or .zip, X posts-<handle>.json.`,
    }
  }
  const { added, skipped, stats } = writeIndex(dbPath, rows, options.replace ? 'replace' : 'merge')
  saveWatchState(dbPath, { seen: seen.pending, watch: watching, clearSeen: options.replace, synced: true })
  return {
    db: dbPath,
    ...(watching ? { watching } : {}),
    added,
    already_indexed: skipped,
    files,
    totals: {
      tgMessages: stats.tgMessages,
      discordMessages: stats.discordMessages,
      waMessages: stats.waMessages,
      xMessages: stats.xMessages,
      totalMessages: stats.totalMessages,
    },
  }
}

export interface SyncReport {
  watched: string[]
  new_or_changed_files: number
  added: number
  files: FileReport[]
  at: string
}

/**
 * Re-checks watched folders and imports only files that are new or changed since last time.
 * Cheap when nothing changed (one stat per file), so the MCP server can call it before answering.
 */
export function syncWatched(dbPath: string, options: { configPath?: string } = {}): SyncReport | null {
  const watched = watchedPaths(dbPath)
  if (!watched.length)
    return null
  const config = loadIntelConfig(options.configPath)
  const ctx = { chats: config.chats, excludedChats: config.excludedChats, names: {} }
  const seen = seenTracker(dbPath, true)
  const { rows, files } = collectFromPaths(watched.filter(p => existsSync(p)), ctx, seen)
  let added = 0
  if (rows.length)
    added = writeIndex(dbPath, rows, 'merge').added
  if (rows.length || hasMessages(dbPath) || seen.pending.length)
    saveWatchState(dbPath, { seen: seen.pending, synced: true })
  return { watched, new_or_changed_files: seen.pending.length, added, files: files.filter(f => f.messages > 0 || f.format !== 'unsupported'), at: new Date().toISOString() }
}

export interface DiscordLiveReport {
  channels: Array<{ channel_id: string, name: string, fetched: number }>
  added: number
  at: string
}

/** Discord live sync (beta), enabled by DISCORD_BOT_TOKEN + RECEIPTS_DISCORD_CHANNELS (comma-separated channel ids). */
export async function syncDiscordLive(dbPath: string, options: { fetchImpl?: FetchLike, configPath?: string } = {}): Promise<DiscordLiveReport | null> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim()
  const channelIds = (process.env.RECEIPTS_DISCORD_CHANNELS ?? '').split(',').map(s => s.trim()).filter(Boolean)
  if (!token || !channelIds.length)
    return null
  const config = loadIntelConfig(options.configPath)
  let cursors: Record<string, string> = {}
  if (existsSync(dbPath)) {
    const db = openWritable(dbPath)
    try {
      const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('discord_cursors') as { value?: string } | undefined
      cursors = row?.value ? JSON.parse(row.value) : {}
    }
    finally {
      db.close()
    }
  }
  const result = await fetchDiscordUpdates({
    token,
    channelIds,
    cursors,
    chats: config.chats,
    backfill: Number(process.env.RECEIPTS_DISCORD_BACKFILL ?? 1000),
    fetchImpl: options.fetchImpl,
  })
  const added = result.rows.length ? writeIndex(dbPath, result.rows, 'merge').added : 0
  const db = openWritable(dbPath)
  try {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('discord_cursors', JSON.stringify(result.cursors))
  }
  finally {
    db.close()
  }
  return { channels: result.channels, added, at: new Date().toISOString() }
}
