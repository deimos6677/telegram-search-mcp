import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { DbBuildStats } from './db.ts'
import { buildIntelDb, loadIntelConfig, writeIndex } from './db.ts'
import type { FileReport } from './detect.ts'
import { collectFromPaths } from './detect.ts'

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
  db: string
  added: number
  already_indexed: number
  files: FileReport[]
  totals: Pick<DbBuildStats, 'tgMessages' | 'discordMessages' | 'waMessages' | 'xMessages' | 'totalMessages'>
  hint?: string
}

/** Detects formats under the given files/folders/zips and merges (or replaces) them into the index. */
export function importExports(dbPath: string, paths: string[], options: { replace?: boolean, configPath?: string } = {}): ImportReport {
  const config = loadIntelConfig(options.configPath)
  const ctx = { chats: config.chats, excludedChats: config.excludedChats, names: {} }
  const { rows, files } = collectFromPaths(paths.map(expandPath), ctx)
  if (!rows.length) {
    const html = files.some(f => f.format === 'telegram-html')
    return {
      db: dbPath,
      added: 0,
      already_indexed: 0,
      files,
      totals: { tgMessages: 0, discordMessages: 0, waMessages: 0, xMessages: 0, totalMessages: 0 },
      hint: html
        ? 'Telegram exported HTML. Re-export with Format: JSON (Telegram Desktop -> chat -> ... -> Export chat history).'
        : 'No chat exports found. Supported: Telegram Desktop JSON (result.json), DiscordChatExporter JSON, WhatsApp "Export chat" .txt or .zip, X posts-<handle>.json. Nothing was changed.',
    }
  }
  const { added, skipped, stats } = writeIndex(dbPath, rows, options.replace ? 'replace' : 'merge')
  return {
    db: dbPath,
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
