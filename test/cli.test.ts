import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

const run = (...args: string[]) => spawnSync(process.execPath, ['bin/receipts.mjs', ...args], { encoding: 'utf8' })

test('CLI: --help / -h print usage; an unknown flag gives a short error, not a stack trace', () => {
  for (const flag of ['--help', '-h']) {
    const r = run(flag)
    assert.equal(r.status, 0)
    assert.match(r.stdout, /setup .*import .*sync/s)
  }
  const bad = run('query-db', 'x', '--bogus')
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /Unknown option '--bogus'[\s\S]*receipts --help/)
  assert.doesNotMatch(bad.stderr, /at parseArgs|node:internal/)
})
