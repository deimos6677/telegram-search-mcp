/**
 * Generates the synthetic demo dataset in examples/demo/ (all people, chats and handles are fictional).
 *
 * Story: "Lumen", a 5-person student team building a study-room booking app for a hackathon,
 * talking across a Discord server, a bilingual Telegram group, a WhatsApp chat and X.
 * Several eval questions hide traps that make an AI answer wrong if it does not read
 * the thread and verify its quotes (superseded numbers, reassigned owners, look-alike opinions).
 *
 *   npx tsx scripts/make-demo-data.ts
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Platform = 'tg' | 'discord' | 'wa' | 'x'

interface Msg {
  p: Platform
  /** channel key */
  ch: string
  /** 'YYYY-MM-DD HH:MM' UTC */
  t: string
  who: string
  text: string
  /** label of the message this replies to */
  reply?: string
  /** label for cross references / eval gold */
  label?: string
}

const OUT = join(process.cwd(), 'examples/demo')

const PEOPLE: Record<string, { id: string, discord: string, nick: string }> = {
  Priya: { id: '501', discord: 'priya.codes', nick: 'Priya' },
  Sam: { id: '502', discord: 'samk', nick: 'Sam' },
  Ana: { id: '503', discord: 'ana_pm', nick: 'Ana' },
  Leo: { id: '504', discord: 'leo.design', nick: 'Leo' },
  Mia: { id: '505', discord: 'miaaa', nick: 'Mia' },
  Wei: { id: '506', discord: 'wei_dev', nick: 'Wei' },
  Jonas: { id: '507', discord: 'jonas_b', nick: 'Jonas' },
}

// ---------------------------------------------------------------- scenario messages
const STORY: Msg[] = [
  // Q1 Firebase -> Supabase: the reasons (Discord), a look-alike opinion (TG), the decision (WhatsApp)
  { p: 'tg', ch: 'lumen', t: '2026-11-17 14:10', who: 'Jonas', text: 'Honestly Firebase is totally fine for a booking app, don\'t over-engineer it. Ship first.', label: 'q1-trap' },
  { p: 'discord', ch: 'backend', t: '2026-11-19 16:02', who: 'Priya', text: 'Load test results are in. Firestore did 48k reads in 10 minutes for 200 fake users, that blows the free tier in about two days of real traffic.', label: 'q1-reads' },
  { p: 'discord', ch: 'backend', t: '2026-11-19 16:05', who: 'Priya', text: 'And the overlap check for bookings needs a composite index per room. We would be fighting the database for the one feature that matters.', reply: 'q1-reads', label: 'q1-index' },
  { p: 'discord', ch: 'backend', t: '2026-11-19 16:11', who: 'Sam', text: 'Postgres has exclusion constraints, so double-booking becomes impossible at the DB level instead of in our code. Supabase gives us that plus auth.', reply: 'q1-index', label: 'q1-exclusion' },
  { p: 'discord', ch: 'backend', t: '2026-11-19 16:14', who: 'Priya', text: 'Agreed. I can migrate the schema this weekend if Ana is ok with it.', reply: 'q1-exclusion', label: 'q1-offer' },
  { p: 'wa', ch: 'team', t: '2026-11-19 20:31', who: 'Ana', text: 'Decision: we move from Firebase to Supabase. Priya owns the migration, done by Sunday night. Sam updates the client SDK after.', label: 'q1-decision' },
  { p: 'wa', ch: 'team', t: '2026-11-19 20:33', who: 'Priya', text: 'On it', reply: 'q1-decision' },

  // Q2 rate limit: 60 -> broke load test -> 120 (Discord reply chain)
  { p: 'discord', ch: 'backend', t: '2026-11-22 11:40', who: 'Priya', text: 'Booking API rate limit is set to 60 requests per minute per user, should be plenty.', label: 'q2-60' },
  { p: 'discord', ch: 'backend', t: '2026-11-23 09:12', who: 'Sam', text: '60/min broke the load test, the calendar view fires a burst of requests on every week switch. I bumped it to 120 requests per minute.', reply: 'q2-60', label: 'q2-120' },
  { p: 'discord', ch: 'backend', t: '2026-11-23 09:20', who: 'Priya', text: 'ok 120 it is. Updated .env.example and the README.', reply: 'q2-120', label: 'q2-confirm' },

  // Q3 demo video owner: Leo assigned -> Leo can't -> Mia takes it (WhatsApp)
  { p: 'wa', ch: 'team', t: '2026-11-24 18:02', who: 'Ana', text: 'Leo will cut the demo video, he has the best eye for this.', label: 'q3-leo' },
  { p: 'wa', ch: 'team', t: '2026-11-24 18:40', who: 'Leo', text: 'Sorry, I can\'t this week, two exams on Thursday. Mia said she could take it?', label: 'q3-cant' },
  { p: 'wa', ch: 'team', t: '2026-11-24 18:52', who: 'Mia', text: 'Yes I\'ll do the video. Rough cut by Thursday 8pm, final version Saturday noon.', label: 'q3-mia' },
  { p: 'wa', ch: 'team', t: '2026-11-24 18:53', who: 'Ana', text: 'Perfect, thank you Mia!' },

  // Q4 (Chinese) Vercel env vars not picked up -> VITE_ prefix + redeploy (Telegram)
  { p: 'tg', ch: 'lumen', t: '2026-11-25 13:05', who: 'Wei', text: 'Vercel 部署以后前端读不到 SUPABASE_URL，本地是好的，有人遇到过吗？', label: 'q4-ask' },
  { p: 'tg', ch: 'lumen', t: '2026-11-25 13:09', who: 'Jonas', text: 'Vite 只会把 VITE_ 开头的变量暴露给前端，改成 VITE_SUPABASE_URL 再部署试试', reply: 'q4-ask', label: 'q4-fix' },
  { p: 'tg', ch: 'lumen', t: '2026-11-25 13:31', who: 'Wei', text: '改了前缀就好了。另外 Vercel 改完环境变量要手动 redeploy 一次，不然还是旧的构建。', reply: 'q4-fix', label: 'q4-confirm' },

  // Q5 cross-platform: X post about free tier pausing + Priya's mitigation (WhatsApp)
  { p: 'x', ch: 'campusdevs', t: '2026-11-26 15:00', who: '@campusdevs', text: 'PSA for hackathon teams: free-tier Supabase projects are paused after 7 days without activity. If judging is a week after the deadline, your demo might be asleep.', label: 'q5-psa' },
  { p: 'wa', ch: 'team', t: '2026-11-27 09:15', who: 'Priya', text: 'Saw a post that free Supabase projects pause after a week idle. I set up a GitHub Action that pings the API every 2 days until judging is over.', label: 'q5-fix' },

  // Q6 unanswered: Safari testing was promised, never reported
  { p: 'discord', ch: 'general', t: '2026-11-28 17:44', who: 'Sam', text: 'I will test the booking flow on iOS Safari later this week.', label: 'q6-promise' },

  // Q7 bilingual: dark mode decision (TG Chinese + Discord English)
  { p: 'discord', ch: 'general', t: '2026-11-29 12:00', who: 'Leo', text: 'Dark mode is cut from v1. Contrast on the room map was failing WCAG AA and there is no time to redo the palette.', label: 'q7-cut' },
  { p: 'tg', ch: 'lumen', t: '2026-11-29 12:30', who: 'Wei', text: '暗色模式这版先不做了，Leo 说对比度不达标，等比赛后再加。', label: 'q7-zh' },

  // Q8 superseded deadline: submission time confusion
  { p: 'wa', ch: 'team', t: '2026-11-30 10:00', who: 'Ana', text: 'Reminder: we submit Friday 6pm so we have buffer before the deadline.', label: 'q8-fri' },
  { p: 'wa', ch: 'team', t: '2026-12-02 21:10', who: 'Ana', text: 'Change of plan: Mia\'s final cut moved, we submit Saturday 3pm instead. Still 9 hours of buffer.', label: 'q8-sat' },
]

// ---------------------------------------------------------------- filler
const FILLER: Record<Platform, string[]> = {
  discord: [
    'brb, getting coffee', 'lol', 'pushed a fix for the navbar overflow', 'can someone review PR #14?',
    'the CI is flaky again, rerunning', 'nice', 'merged', 'who broke main', 'my bad, reverted',
    'standup in 10?', 'I am rewriting the date picker, the old one hates timezones',
    'reminder to pull before you push', 'added loading skeletons to the room list',
    'anyone have a good icon set? lucide maybe', 'figma link updated in #design',
    'lint is complaining about unused imports, fixing', 'ok that was a typo in the env file',
  ],
  tg: [
    '早', '收到', '哈哈哈', '这个我晚点看', '有人在吗', '刚合并了', '晚上一起过一下 UI？',
    'thanks!', 'ok', '图片太大了压缩一下', '今天先到这', '明天继续', '这个 bug 复现不了',
    'GitHub 又抽风了', '有没有好用的 cron 服务推荐', '我把文档链接放置顶了',
  ],
  wa: [
    'ok', 'Thanks!', 'On my way', 'Running 5 min late', 'Who is bringing the HDMI adapter?',
    'Pizza tonight?', 'Room 2.14 is free after 4', 'Haha', 'Can we meet at the library instead',
    'Good night everyone', 'See you tomorrow', 'Sent the slides',
  ],
  x: [
    'Hot take: most hackathon projects need fewer features and a better demo.',
    'Reminder that your README is the first thing judges open.',
    'Shipping > polishing. Polish the demo path only.',
    'Pro tip: record your demo video the day before, not the hour before.',
  ],
}

const CHANNEL_PEOPLE: Record<string, string[]> = {
  backend: ['Priya', 'Sam', 'Jonas'],
  general: ['Priya', 'Sam', 'Ana', 'Leo', 'Mia'],
  lumen: ['Wei', 'Jonas', 'Mia', 'Priya'],
  team: ['Ana', 'Priya', 'Sam', 'Leo', 'Mia'],
  campusdevs: ['@campusdevs'],
}
const CHANNEL_PLATFORM: Record<string, Platform> = { backend: 'discord', general: 'discord', lumen: 'tg', team: 'wa', campusdevs: 'x' }

// deterministic PRNG (mulberry32)
let seed = 20261208
function rand(): number {
  seed |= 0
  seed = (seed + 0x6D2B79F5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = <T>(arr: T[]): T => arr[Math.floor(rand() * arr.length)]

const START = Date.UTC(2026, 10, 15, 0, 0) // Nov 15
const END = Date.UTC(2026, 11, 4, 0, 0) // Dec 4
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')

const filler: Msg[] = []
for (const [ch, count] of [['backend', 45], ['general', 40], ['lumen', 55], ['team', 45], ['campusdevs', 12]] as const) {
  const p = CHANNEL_PLATFORM[ch]
  for (let i = 0; i < count; i++) {
    const day = START + Math.floor(rand() * ((END - START) / 86400000)) * 86400000
    const minute = (9 + Math.floor(rand() * 14)) * 60 + Math.floor(rand() * 60)
    filler.push({ p, ch, t: fmt(day + minute * 60000), who: pick(CHANNEL_PEOPLE[ch]), text: pick(FILLER[p]) })
  }
}

const all = [...STORY, ...filler].sort((a, b) => a.t.localeCompare(b.t))
const unix = (t: string) => Math.floor(Date.parse(`${t.replace(' ', 'T')}:00Z`) / 1000)

rmSync(OUT, { recursive: true, force: true })
for (const dir of ['telegram', 'discord', 'whatsapp', 'x'])
  mkdirSync(join(OUT, dir), { recursive: true })

const ids = new Map<string, { chat_id: string, message_id: string }>()

// ---------------------------------------------------------------- Telegram Desktop result.json
{
  const chatId = 1888000042
  let next = 3001
  const labelToId = new Map<string, number>()
  const messages = all.filter(m => m.p === 'tg').map((m) => {
    const id = next++
    if (m.label)
      labelToId.set(m.label, id)
    if (m.label)
      ids.set(m.label, { chat_id: String(chatId), message_id: String(id) })
    return {
      id,
      type: 'message',
      date: `${m.t.replace(' ', 'T')}:00`,
      date_unixtime: String(unix(m.t)),
      from: m.who,
      from_id: `user${PEOPLE[m.who].id}`,
      ...(m.reply ? { reply_to_message_id: labelToId.get(m.reply) } : {}),
      text: m.text,
      text_entities: [{ type: 'plain', text: m.text }],
    }
  })
  writeFileSync(join(OUT, 'telegram/result.json'), `${JSON.stringify({ name: 'Lumen · 开发群', type: 'private_supergroup', id: chatId, messages }, null, 1)}\n`)
}

// ---------------------------------------------------------------- Discord (DiscordChatExporter JSON)
{
  const guild = { id: '1100000000000000042', name: 'Lumen Hack', iconUrl: '' }
  const channelIds: Record<string, string> = { backend: '1100000000000000101', general: '1100000000000000102' }
  const snowflake = (ms: number, n: number) => ((BigInt(ms - 1420070400000) << 22n) + BigInt(n)).toString()
  for (const ch of ['backend', 'general']) {
    const labelToId = new Map<string, string>()
    let n = 0
    const messages = all.filter(m => m.p === 'discord' && m.ch === ch).map((m) => {
      const ms = unix(m.t) * 1000
      const id = snowflake(ms, n++)
      if (m.label) {
        labelToId.set(m.label, id)
        ids.set(m.label, { chat_id: `dc:${channelIds[ch]}`, message_id: id })
      }
      const person = PEOPLE[m.who]
      return {
        id,
        type: m.reply ? 'Reply' : 'Default',
        timestamp: new Date(ms).toISOString().replace('.000Z', '+00:00'),
        timestampEdited: null,
        isPinned: false,
        content: m.text,
        author: { id: `9000${person.id}`, name: person.discord, discriminator: '0000', nickname: person.nick, isBot: false },
        attachments: [],
        embeds: [],
        reactions: [],
        mentions: [],
        ...(m.reply ? { reference: { type: 'Default', messageId: labelToId.get(m.reply), channelId: channelIds[ch], guildId: guild.id } } : {}),
      }
    })
    writeFileSync(join(OUT, `discord/lumen-hack-${ch}.json`), `${JSON.stringify({
      guild,
      channel: { id: channelIds[ch], type: 'GuildTextChat', categoryId: '1100000000000000100', category: 'Text Channels', name: ch, topic: null },
      dateRange: { after: null, before: null },
      exportedAt: '2026-12-04T08:00:00+00:00',
      messages,
      messageCount: messages.length,
    }, null, 1)}\n`)
  }
}

// ---------------------------------------------------------------- WhatsApp (Android, English UI)
{
  const lines = ['11/15/26, 9:00 AM - Messages and calls are end-to-end encrypted. Only people in this chat can read or listen to them.']
  for (const m of all.filter(x => x.p === 'wa')) {
    const d = new Date(unix(m.t) * 1000)
    const h = d.getUTCHours()
    const time = `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')}\u202F${h < 12 ? 'AM' : 'PM'}`
    const date = `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${String(d.getUTCFullYear()).slice(2)}`
    lines.push(`${date}, ${time} - ${m.who}: ${m.text}`)
    if (m.label)
      ids.set(m.label, { chat_id: 'wa:lumen-team', message_id: '' })
  }
  writeFileSync(join(OUT, 'whatsapp/WhatsApp Chat with Lumen Team.txt'), `${lines.join('\n')}\n`)
}

// ---------------------------------------------------------------- X
{
  const posts = all.filter(m => m.p === 'x').map((m, i) => {
    const id = `/campusdevs/status/19${String(unix(m.t))}${i}`
    if (m.label)
      ids.set(m.label, { chat_id: 'x:@campusdevs', message_id: id.split('/').pop()! })
    return { id, at: new Date(unix(m.t) * 1000).toISOString(), text: m.text }
  })
  writeFileSync(join(OUT, 'x/posts-campusdevs.json'), `${JSON.stringify(posts, null, 1)}\n`)
  writeFileSync(join(OUT, 'x/following.json'), `${JSON.stringify([{ handle: 'campusdevs', name: 'Campus Devs' }], null, 1)}\n`)
}

writeFileSync(join(OUT, 'labels.json'), `${JSON.stringify(Object.fromEntries(ids), null, 1)}\n`)
console.log(`wrote ${all.length} messages (${STORY.length} story + ${filler.length} filler) to ${OUT}`)
