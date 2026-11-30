import assert from 'node:assert/strict'
import test from 'node:test'
import { locationsWithEffectiveAssignments } from '../src/lib/organization/resolve'

test('franchise owners can see additional currently authorized locations only', () => {
  const now = new Date('2026-11-30T12:00:00.000Z')
  const locations = [
    { businessId: 'home-shop', status: 'active' },
    { businessId: 'assigned-shop', status: 'active' },
    { businessId: 'future-shop', status: 'active' },
    { businessId: 'ended-shop', status: 'active' },
    { businessId: 'closed-shop', status: 'closed' },
    { businessId: 'unassigned-shop', status: 'active' },
  ]
  const assignments = [
    { businessId: 'assigned-shop', effectiveFrom: new Date('2026-11-01T00:00:00.000Z'), effectiveTo: null },
    { businessId: 'future-shop', effectiveFrom: new Date('2026-12-01T00:00:00.000Z'), effectiveTo: null },
    { businessId: 'ended-shop', effectiveFrom: new Date('2026-11-01T00:00:00.000Z'), effectiveTo: now },
    { businessId: 'closed-shop', effectiveFrom: new Date('2026-11-01T00:00:00.000Z'), effectiveTo: null },
  ]

  const visible = locationsWithEffectiveAssignments(locations, ['home-shop'], assignments, now)
  assert.deepEqual([...visible].sort(), ['assigned-shop', 'home-shop'])
});
