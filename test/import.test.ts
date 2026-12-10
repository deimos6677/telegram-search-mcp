import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { crc32, deflateRawSync } from 'node:zlib'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

import { queryIntelDb, readMessageContext } from '../src/db.ts'
import { readZip } from '../src/detect.ts'
import { importExports } from '../src/import.ts'

const FX = 'test/fixtures-platforms'

/** Tiny zip writer (deflate) so tests need no extra dependency. */
function makeZip(entries: Array<{ name: string, data: string }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const raw = Buffer.from(e.data, 'utf8')
    const comp = deflateRawSync(raw)
    const name = Buffer.from(e.name, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034B50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc32(raw), 14)
    local.writeUInt32LE(comp.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014B50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc32(raw), 16)
    central.writeUInt32LE(comp.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, comp)
    centrals.push(central, name)
    offset += local.length + name.length + comp.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054B50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

test('zip reader round-trips deflated entries', () => {
  const zip = makeZip([{ name: 'a/_chat.txt', data: 'héllo 你好' }, { name: 'b.json', data: '{}' }])
  assert.deepEqual(readZip(zip).map(e => [e.name, e.data.toString('utf8')]), [['a/_chat.txt', 'héllo 你好'], ['b.json', '{}']])
})

test('import auto-detects every format in a messy Downloads folder and merges incrementally', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'receipts-import-'))
  const downloads = join(dir, 'Downloads')
  const db = join(dir, 'intel.db')
  try {
    await mkdir(join(downloads, 'Telegram Desktop', 'ChatExport_2026-12-01'), { recursive: true })
    await cp(join(FX, 'telegram', 'result.json'), join(downloads, 'Telegram Desktop', 'ChatExport_2026-12-01', 'result.json'))
    await cp(join(FX, 'discord', 'general.json'), join(downloads, 'Hack Club Demo - deploys [900000000000000010].json'))
    // iOS WhatsApp share sheet: a zip named after the chat, containing _chat.txt (+ media we ignore)
    const family = await readFile(join(FX, 'whatsapp', 'WhatsApp Chat - Family.txt'), 'utf8')
    await writeFile(join(downloads, 'WhatsApp Chat - Family.zip'), makeZip([
      { name: '_chat.txt', data: family },
      { name: '00000003-PHOTO-2026-12-13.jpg', data: 'not really a jpeg' },
    ]))
    // noise that must not break anything
    await writeFile(join(downloads, 'package.json'), '{"name":"something-else"}')
    await writeFile(join(downloads, 'notes.txt'), 'shopping list: milk, eggs')
    await writeFile(join(downloads, 'messages.html'), '<html><div class="message default clearfix">hi</div></html>')

    const first = importExports(db, [downloads])
    const byFormat = Object.fromEntries(first.files.filter(f => f.messages).map(f => [f.format, f.messages]))
    assert.deepEqual(byFormat, { 'telegram-json': 2, 'discord': 3, 'whatsapp': 2 })
    assert.equal(first.added, 7)
    assert.ok(first.files.some(f => f.format === 'telegram-html' && /JSON/.test(f.note ?? '')))
    assert.ok(!first.files.some(f => f.file.endsWith('notes.txt')), 'plain text files are skipped quietly')

    const wa = queryIntelDb(db, { query: 'хлеб' })
    assert.equal(wa.hits[0].chat_name, 'Family')
    assert.equal(wa.hits[0].chat_id, 'wa:family')

    // re-import + a new file: duplicates skipped, new messages added, context still chronological
    await cp(join(FX, 'whatsapp', 'WhatsApp Chat with Study Group.txt'), join(downloads, 'WhatsApp Chat with Study Group.txt'))
    const second = importExports(db, [downloads])
    assert.equal(second.added, 3)
    assert.equal(second.already_indexed, 7)
    assert.equal(second.totals.totalMessages, 10)
    const hit = queryIntelDb(db, { query: 'speaker notes' }).hits[0]
    const ctx = readMessageContext(db, { chat_id: hit.chat_id, message_id: hit.message_id })!
    const times = ctx.messages.map(m => m.timestamp)
    assert.deepEqual(times, [...times].sort((a, b) => a - b))
    assert.equal(ctx.messages.length, 3)
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('import of an HTML-only Telegram export explains how to fix it and changes nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'receipts-html-'))
  try {
    await writeFile(join(dir, 'messages.html'), '<html><body><div class="message default clearfix" id="message1">hi</div></body></html>')
    const report = importExports(join(dir, 'intel.db'), [dir])
    assert.equal(report.added, 0)
    assert.match(report.hint ?? '', /Format: JSON/)
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('MCP server starts with zero config in demo mode, then imports the user\'s exports', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'receipts-zero-'))
  const userDb = join(dir, 'mine.db')
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined))
  delete env.TG_INTEL_WIKI_DIR
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(process.cwd(), 'bin/receipts.mjs'), 'mcp'],
    env: { ...env, TG_INTEL_DB: userDb },
    cwd: tmpdir(), // clients start servers from arbitrary directories
  })
  const client = new Client({ name: 'receipts-zero-config-test', version: '0.3.0' })
  try {
    await client.connect(transport)
    const text = async (name: string, args: Record<string, unknown> = {}) =>
      ((await client.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0].text

    const stats = JSON.parse(await text('db_stats'))
    assert.match(stats.index, /DEMO MODE/)
    const demo = JSON.parse(await text('search_messages', { query: 'rate limit' }))
    assert.ok(demo.hits.length > 0)

    const report = JSON.parse(await text('import_exports', { paths: [join(process.cwd(), FX)] }))
    assert.equal(report.added, 10)
    const after = JSON.parse(await text('db_stats'))
    assert.match(after.index, /user data/)
    assert.equal(JSON.parse(await text('search_messages', { query: 'rate limit' })).hits.length, 0)
    assert.equal(JSON.parse(await text('search_messages', { query: 'linker' })).hits[0].source, 'tg')
  }
  finally {
    await client.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('watched folders: new and re-exported files are picked up, unchanged files are not re-read', async () => {
  const { syncWatched } = await import('../src/import.ts')
  const dir = await mkdtemp(join(tmpdir(), 'receipts-watch-'))
  const inbox = join(dir, 'Drive', 'WhatsApp exports')
  const db = join(dir, 'intel.db')
  try {
    await mkdir(inbox, { recursive: true })
    const first = importExports(db, [inbox], { watch: true })
    assert.deepEqual(first.watching, [inbox])
    assert.match(first.hint ?? '', /watched/)

    // the phone drops an export into the synced folder
    const chat = await readFile(join(FX, 'whatsapp', 'WhatsApp Chat with Study Group.txt'), 'utf8')
    await writeFile(join(inbox, 'WhatsApp Chat with Study Group.txt'), chat)
    const s1 = syncWatched(db)!
    assert.equal(s1.added, 3)
    assert.equal(syncWatched(db)!.new_or_changed_files, 0, 'unchanged file is skipped')

    // a week later: re-exported (full history + 1 new message), saved as "(1)" next to the old one
    await writeFile(join(inbox, 'WhatsApp Chat with Study Group (1).txt'), `${chat}12/2/26, 8:00 AM - Leo: Slides are final, sending tonight\n`)
    const s2 = syncWatched(db)!
    assert.equal(s2.new_or_changed_files, 1)
    assert.equal(s2.added, 1, 'only the new message is added; the rest are duplicates of the same chat')
    assert.equal(queryIntelDb(db, { query: 'slides final' }).hits[0].chat_name, 'Study Group')
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('MCP: watching a folder makes a newly dropped export searchable on the next question', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'receipts-mcp-watch-'))
  const inbox = join(dir, 'inbox')
  await mkdir(inbox)
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined))
  delete env.TG_INTEL_WIKI_DIR
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(process.cwd(), 'bin/receipts.mjs'), 'mcp'],
    env: { ...env, TG_INTEL_DB: join(dir, 'mine.db'), RECEIPTS_SYNC_SECONDS: '0' },
  })
  const client = new Client({ name: 'receipts-watch-test', version: '0.3.0' })
  try {
    await client.connect(transport)
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      JSON.parse(((await client.callTool({ name, arguments: args })).content as Array<{ text: string }>)[0].text)

    const imported = await call('import_exports', { paths: [inbox], watch: true })
    assert.deepEqual(imported.watching, [inbox])
    assert.match((await call('db_stats')).index, /DEMO MODE/, 'still demo until real messages arrive')

    await cp(join(FX, 'discord', 'general.json'), join(inbox, 'deploys.json'))
    const hits = await call('search_messages', { query: 'migration timeout' })
    assert.equal(hits.hits[0].chat_id, 'dc:900000000000000010')
    const stats = await call('db_stats')
    assert.match(stats.index, /user data/)
    assert.deepEqual(stats.sync.watched_folders, [inbox])
  }
  finally {
    await client.close()
    await rm(dir, { recursive: true, force: true })
  }
})
