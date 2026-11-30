import assert from 'node:assert/strict'
import test from 'node:test'
import { reportSnapshotKey, sanitiseReportSnapshot } from '../src/lib/platform-reliability/report-snapshot-store'

test('cron retries in the same minute use one stable idempotency key', () => {
  assert.equal(reportSnapshotKey('2026-11-30T12:34:10.000Z'), '2026-11-30T12:34')
  assert.equal(reportSnapshotKey('2026-11-30T12:34:59.999Z'), '2026-11-30T12:34')
  assert.notEqual(reportSnapshotKey('2026-11-30T12:35:00.000Z'), '2026-11-30T12:34')
})

test('snapshot redaction strips secret-bearing keys and database credentials', () => {
  const sanitized = sanitiseReportSnapshot({
    generatedAt: '2026-11-30T12:34:00.000Z',
    findings: ['postgresql://private-user:private-password@example.test/app', 'A normal status'],
    credentials: 'private-value',
    nested: { apiKey: 'private-api-key', note: 'safe note' },
  })
  const serialized = JSON.stringify(sanitized)
  assert.doesNotMatch(serialized, /private-user|private-password|private-value|private-api-key/)
  assert.match(serialized, /A normal status/)
  assert.match(serialized, /safe note/)
})

test('invalid generation timestamps are rejected before persistence', () => {
  assert.throws(() => reportSnapshotKey('not-a-date'), /generation time is invalid/i)
})
