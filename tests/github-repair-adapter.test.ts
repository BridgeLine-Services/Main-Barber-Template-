/**
 * The concrete repair adapter, exercised without a token, a network or a database.
 *
 * What these assertions protect: an approved repair can only ever produce an isolated branch and
 * a pull request, never a merge or a deploy; a change outside the allow-list is refused before any
 * write; a test run that is missing or inconclusive is a failure, not a pass; and an unconfigured
 * deployment says so instead of pretending.
 */

import {
  createGitHubRepairAdapter,
  isAllowedRepairPath,
  isDependencyBump,
  parseProposedChange,
  readGitHubRepairConfig,
  type RepairExecutionStore,
} from '../src/lib/platform-reliability/github-repair-adapter'
import { executePolicyBoundRepair } from '../src/lib/platform-reliability/repair-executor'
import type { RepairIntent } from '../src/lib/platform-reliability/repair-policy'

let passed = 0
let failed = 0
function ok(condition: boolean, message: string) {
  if (condition) passed++
  else { failed++; console.error(`FAIL ${message}`) }
}

const DEPENDENCY_INTENT: RepairIntent = {
  key: 'dependency-upgrade',
  component: 'Dependencies',
  description: 'Upgrade a patch-level dependency that the advisory names.',
}

interface Call { url: string; method: string; body?: unknown }

function fakeGitHub(options: {
  branchOk?: boolean
  contentsOk?: boolean
  pullOk?: boolean
  runConclusion?: string | null
  workflowsPresent?: boolean
} = {}) {
  const calls: Call[] = []
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined })
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

    if (url.endsWith('/contents/.github/workflows')) {
      return options.workflowsPresent === false ? json({}, 404) : json([{ name: 'ci.yml' }, { name: 'codeql.yml' }])
    }
    if (url.includes('/git/ref/heads/')) return json({ object: { sha: 'a'.repeat(40) } })
    if (url.endsWith('/git/refs')) return options.branchOk === false ? json({}, 500) : json({ ref: 'refs/heads/repair/x' }, 201)
    if (url.includes('/contents/') && method === 'GET') return json({}, 404)
    if (url.includes('/contents/') && method === 'PUT') {
      return options.contentsOk === false ? json({}, 500) : json({ content: { sha: 'new-sha' } }, 201)
    }
    if (url.endsWith('/pulls') && method === 'POST') {
      return options.pullOk === false ? json({}, 500) : json({ html_url: 'https://github.com/example/pull/1' }, 201)
    }
    if (url.includes('/actions/runs')) {
      const conclusion = options.runConclusion === undefined ? 'success' : options.runConclusion
      return json({ workflow_runs: conclusion === null ? [] : [{ status: 'completed', conclusion }] })
    }
    if (method === 'DELETE') return new Response(null, { status: 204 })
    return json({})
  }) as unknown as typeof fetch
  return { fetchImpl, calls }
}

function store(): RepairExecutionStore & { results: unknown[] } {
  const results: unknown[] = []
  return {
    results,
    async saveProposal() { return true },
    async saveResult(_request, result, details) { results.push({ result, details }) },
  }
}

function adapterWith(fake: ReturnType<typeof fakeGitHub>, extra: Record<string, unknown> = {}) {
  return createGitHubRepairAdapter(
    {
      token: 'test-token',
      repository: 'owner/repo',
      fetchImpl: fake.fetchImpl,
      sleepImpl: async () => {},
      testPollAttempts: 2,
      now: () => new Date('2026-12-03T10:00:00Z'),
      ...extra,
    },
    store(),
  )
}

const CHANGE = JSON.stringify({ files: [{ path: 'docs/RELIABILITY-PROGRAM.md', content: '# Updated\n' }] })

async function main() {
  // ─── Allow-list ───────────────────────────────────────────────────────────
  ok(isAllowedRepairPath('docs/RELIABILITY-PROGRAM.md'), 'documentation is repairable')
  ok(isAllowedRepairPath('package-lock.json'), 'the dependency manifest is repairable')
  ok(!isAllowedRepairPath('src/lib/booking.ts'), 'application source is not repairable by an automatic change')
  ok(!isAllowedRepairPath('../../etc/passwd'), 'path traversal is refused')
  ok(!isAllowedRepairPath('/etc/passwd'), 'absolute paths are refused')
  ok(!isAllowedRepairPath('prisma/migrations/x/migration.sql'), 'migrations are not repairable automatically')

  ok('error' in parseProposedChange('not json'), 'a change that is not the recorded format is refused')
  ok('error' in parseProposedChange(JSON.stringify({ files: [] })), 'a change naming no files is refused')
  const parsed = parseProposedChange(CHANGE)
  ok(!('error' in parsed) && parsed.files.length === 1, 'a clean change parses')

  // ─── Configuration ────────────────────────────────────────────────────────
  ok(!readGitHubRepairConfig({}).ok, 'an unconfigured deployment reports itself unconfigured')
  ok(readGitHubRepairConfig({ RELIABILITY_GITHUB_TOKEN: 't', RELIABILITY_GITHUB_REPO: 'o/r' }).ok, 'a configured deployment reads its config')

  // ─── A successful approved repair ─────────────────────────────────────────
  const fake = fakeGitHub()
  const adapter = adapterWith(fake)
  const result = await executePolicyBoundRepair(
    {
      intent: DEPENDENCY_INTENT,
      requestedBy: 'owner-1',
      approvedBy: 'owner-2',
      proposedChange: CHANGE,
      requiredTests: ['npm run typecheck'],
    },
    adapter,
  )
  ok(result.state === 'succeeded', `an approved repair with passing checks succeeds (got ${result.state}: ${result.message})`)
  ok(result.testsPassed === true, 'the recorded result says the tests passed')
  const openedPull = fake.calls.some((c) => c.url.endsWith('/pulls') && c.method === 'POST')
  ok(openedPull, 'a pull request is opened')
  const merged = fake.calls.some((c) => c.url.includes('/merge'))
  ok(!merged, 'nothing is merged')
  const wroteToMain = fake.calls.some((c) => c.method === 'PUT' && JSON.stringify(c.body ?? {}).includes('"branch":"main"'))
  ok(!wroteToMain, 'nothing is written to the default branch')

  // ─── A change outside the allow-list ──────────────────────────────────────
  const blockedFake = fakeGitHub()
  const blocked = await executePolicyBoundRepair(
    {
      intent: DEPENDENCY_INTENT,
      requestedBy: 'owner-1',
      approvedBy: 'owner-2',
      proposedChange: JSON.stringify({ files: [{ path: 'src/lib/booking.ts', content: 'x' }] }),
      requiredTests: ['npm run typecheck'],
    },
    adapterWith(blockedFake),
  )
  ok(blocked.state === 'failed', 'a change touching application source does not succeed')
  ok(!blockedFake.calls.some((c) => c.method === 'PUT'), 'nothing is written when the change is refused')

  // ─── Failing or missing checks ────────────────────────────────────────────
  const failing = await executePolicyBoundRepair(
    { intent: DEPENDENCY_INTENT, requestedBy: 'owner-1', approvedBy: 'owner-2', proposedChange: CHANGE, requiredTests: ['npm run typecheck'] },
    adapterWith(fakeGitHub({ runConclusion: 'failure' })),
  )
  ok(failing.state === 'rolled-back', `a failing check rolls the change back (got ${failing.state})`)
  ok(failing.testsPassed === false, 'the failure is recorded as a test failure')

  const missing = await executePolicyBoundRepair(
    { intent: DEPENDENCY_INTENT, requestedBy: 'owner-1', approvedBy: 'owner-2', proposedChange: CHANGE, requiredTests: ['npm run typecheck'] },
    adapterWith(fakeGitHub({ runConclusion: null })),
  )
  ok(missing.state !== 'succeeded', 'a check that never ran is never treated as a pass')

  // ─── No CI workflow means no isolation ────────────────────────────────────
  const noCi = await executePolicyBoundRepair(
    { intent: DEPENDENCY_INTENT, requestedBy: 'owner-1', approvedBy: 'owner-2', proposedChange: CHANGE, requiredTests: ['npm run typecheck'] },
    adapterWith(fakeGitHub({ workflowsPresent: false })),
  )
  ok(noCi.state === 'refused', `without a CI workflow the executor refuses to start (got ${noCi.state})`)

  // ─── Specialist work never reaches the adapter ────────────────────────────
  const specialistFake = fakeGitHub()
  const specialist = await executePolicyBoundRepair(
    {
      intent: { ...DEPENDENCY_INTENT, key: 'tenant-isolation-incident', involvesTenantIsolation: true },
      requestedBy: 'owner-1',
      approvedBy: 'owner-2',
      proposedChange: CHANGE,
      requiredTests: ['npm run test:ci'],
    },
    adapterWith(specialistFake),
  )
  ok(specialist.state === 'refused', 'a tenant-isolation incident is refused')
  ok(!specialistFake.calls.some((c) => c.method === 'PUT' || c.url.endsWith('/pulls')), 'a specialist incident creates no branch and no pull request')

  // ─── Dependency bumps go through the isolated runner ─────────────────────
  const bumpChange = JSON.stringify({
    files: [{ path: 'package.json', content: '' }, { path: 'package-lock.json', content: '' }],
    packageName: 'prisma',
    fromVersion: '6.19.3',
    toVersion: '6.19.4',
  })
  const bumpFake = fakeGitHub()
  const bump = await executePolicyBoundRepair(
    { intent: DEPENDENCY_INTENT, requestedBy: 'owner-1', approvedBy: 'owner-2', proposedChange: bumpChange, requiredTests: ['npm run test:ci'] },
    adapterWith(bumpFake),
  )
  ok(bump.state === 'succeeded', `an approved dependency bump succeeds on the isolated runner (got ${bump.state}: ${bump.message})`)
  const dispatch = bumpFake.calls.find((c) => c.url.includes('/actions/workflows/repair-dependency-bump.yml/dispatches'))
  ok(Boolean(dispatch), 'the isolated workflow is dispatched')
  const dispatchBody = dispatch?.body as {
    ref?: string
    inputs?: { package?: string; version?: string; branch?: string; baseBranch?: string; baseSha?: string }
  } | undefined
  ok(dispatchBody?.inputs?.package === 'prisma', 'the approved package is passed through')
  ok(dispatchBody?.inputs?.version === '6.19.4', 'the approved version is passed through')
  ok(Boolean(dispatchBody?.inputs?.branch?.startsWith('repair/')), 'the run targets the repair branch, not main')
  ok(
    dispatchBody?.ref === 'main' &&
      dispatchBody.inputs?.baseBranch === 'main' &&
      dispatchBody.inputs.baseSha === 'a'.repeat(40),
    'the trusted workflow is dispatched from main with the exact branch base commit',
  )
  const bumpPull = bumpFake.calls.find((c) => c.url.endsWith('/pulls') && c.method === 'POST')
  const bumpPullBody = bumpPull?.body as { head?: string; base?: string; body?: string } | undefined
  const firstBumpRunCheck = bumpFake.calls.findIndex((c) => c.url.includes('/actions/runs'))
  const bumpPullIndex = bumpFake.calls.findIndex((c) => c.url.endsWith('/pulls') && c.method === 'POST')
  ok(Boolean(bumpPull), 'a passing dependency workflow opens a pull request')
  ok(firstBumpRunCheck >= 0 && firstBumpRunCheck < bumpPullIndex, 'the pull request is opened only after the isolated workflow succeeds')
  ok(bumpPullBody?.head === dispatchBody?.inputs?.branch && bumpPullBody?.base === 'main', 'the dependency pull request targets main from its isolated branch')
  ok(bumpPullBody?.body?.includes('test:ci checks before this pull request was opened'), 'the pull request records the completed dependency test evidence')
  const wroteManifest = bumpFake.calls.some((c) => c.method === 'PUT' && c.url.includes('/contents/package.json'))
  ok(!wroteManifest, 'the web process never writes a lockfile it cannot resolve')

  const bumpFailedFake = fakeGitHub({ runConclusion: 'failure' })
  const bumpFailed = await executePolicyBoundRepair(
    { intent: DEPENDENCY_INTENT, requestedBy: 'owner-1', approvedBy: 'owner-2', proposedChange: bumpChange, requiredTests: ['npm run test:ci'] },
    adapterWith(bumpFailedFake),
  )
  ok(bumpFailed.state === 'failed', `a failing isolated run is recorded as failed (got ${bumpFailed.state})`)
  ok(!bumpFailedFake.calls.some((c) => c.url.endsWith('/pulls')), 'no pull request is opened for a failed run')
  ok(
    bumpFailedFake.calls.some((c) => c.method === 'DELETE' && c.url.includes('/git/refs/heads/repair/')),
    'a failed isolated run deletes its branch rather than leaving it behind',
  )

  ok(isDependencyBump({ files: [], packageName: 'prisma', toVersion: '6.19.4' }), 'a dependency bump is recognised')
  ok(!isDependencyBump({ packageName: 'prisma', toVersion: '6.19.4' }), 'a dependency proposal without a files array is safely refused')
  ok(!isDependencyBump({ files: [null], packageName: 'prisma', toVersion: '6.19.4' }), 'a dependency proposal with a malformed file entry is refused')
  ok(!isDependencyBump({ files: [], packageName: 'prisma; whoami', toVersion: '6.19.4' }), 'a package name that is not a name is refused')
  ok(!isDependencyBump({ files: [], packageName: 'prisma', toVersion: 'latest' }), 'a floating version is refused')
  ok(!isDependencyBump({ files: [{ path: 'src/lib/booking.ts', content: '' }], packageName: 'prisma', toVersion: '6.19.4' }), 'a bump claiming to touch source is refused')

  console.log(`\nGitHub repair adapter: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => { console.error(error); process.exit(1) })
