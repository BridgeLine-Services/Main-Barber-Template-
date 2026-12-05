/**
 * The concrete repair execution adapter.
 *
 * Part 3.2 of the completion directive. The policy layer in `repair-executor.ts` already decides
 * whether a repair may run at all; this file is what actually does the work, and it does it the
 * only way that is safe from inside a web request: it never runs a shell command, never runs
 * owner-supplied code, and never writes to the default branch. It creates a branch, commits the
 * exact allow-listed change that was approved, opens a pull request, and reads the test result
 * from the CI run that the pull request triggers. Merging and deploying stay outside this code.
 *
 * Every dependency that touches the network or the database is injected, so the whole adapter can
 * be tested without a token, without GitHub, and without a database.
 */

import type {
  RepairExecutionAdapter,
  RepairExecutionRequest,
  RepairExecutionResult,
} from './repair-executor'
import type { RepairIntent, RepairVerdict } from './repair-policy'

export interface RepairFileChange {
  path: string
  /** Full file contents. The adapter writes files whole; it never applies a partial patch. */
  content: string
}

/** Where the outcome of an attempt is written. The caller owns durability, not this module. */
export interface RepairExecutionStore {
  saveProposal(request: RepairExecutionRequest, verdict: RepairVerdict): Promise<boolean>
  saveResult(request: RepairExecutionRequest, result: RepairExecutionResult, details: RepairAttemptDetails): Promise<void>
}

export interface RepairAttemptDetails {
  branch: string | null
  pullRequestUrl: string | null
  affectedFiles: string[]
  testsExecuted: string[]
  failureReason: string | null
  startedAt: string
  completedAt: string
}

export interface GitHubRepairAdapterConfig {
  token: string
  /** "owner/repo" */
  repository: string
  baseBranch?: string
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch
  /** Injected for tests; defaults to a real timer. */
  sleepImpl?: (ms: number) => Promise<void>
  /** How long to wait for the pull request's CI run before treating the repair as failed. */
  testPollAttempts?: number
  testPollIntervalMs?: number
  /** Verified-backup check. Injected because only the caller knows what a verified backup is. */
  verifyBackup?: (intent: RepairIntent) => Promise<boolean>
  now?: () => Date
}

/**
 * Files a repair may touch. Anything else is refused before a branch is created.
 *
 * The list is deliberately narrow: documentation, the dependency manifests, and the CI
 * configuration. Application source is not repairable this way, because a generated source edit
 * that passes tests is not the same thing as a reviewed change to how the product behaves.
 */
const ALLOWED_PATH_PREFIXES = ['docs/', 'config/', '.github/', 'README']
const ALLOWED_EXACT_PATHS = ['package.json', 'package-lock.json', 'tsconfig.strict.json']

export function isAllowedRepairPath(path: string): boolean {
  const normalised = path.replace(/\\/g, '/').trim()
  if (!normalised || normalised.startsWith('/') || normalised.includes('..')) return false
  if (ALLOWED_EXACT_PATHS.includes(normalised)) return true
  return ALLOWED_PATH_PREFIXES.some((prefix) => normalised.startsWith(prefix))
}

/**
 * A dependency bump is not a file edit: the lockfile has to be resolved by npm, which this process
 * must never run. Such a change is described by package and version, and the isolated workflow
 * does the install and the testing on the branch.
 */
export interface DependencyBumpChange {
  packageName: string
  toVersion: string
  /** Files the bump is expected to touch, recorded for the audit trail. */
  files: RepairFileChange[]
}

export function isDependencyBump(change: unknown): change is DependencyBumpChange {
  if (!change || typeof change !== 'object') return false
  const candidate = change as Partial<DependencyBumpChange>
  return typeof candidate.packageName === 'string'
    && typeof candidate.toVersion === 'string'
    && /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(candidate.packageName)
    && /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(candidate.toVersion)
    && Array.isArray(candidate.files)
    && candidate.files.every((file) =>
      file !== null &&
      typeof file === 'object' &&
      typeof file.path === 'string' &&
      isAllowedRepairPath(file.path))
}

/** Parse the approved change. Anything that is not a clean list of whole files is refused. */
export function parseProposedChange(proposedChange: string): { files: RepairFileChange[] } | { error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(proposedChange)
  } catch {
    return { error: 'The approved change is not in the recorded file format, so nothing was executed.' }
  }
  const files = (parsed as { files?: unknown })?.files
  if (!Array.isArray(files) || files.length === 0) {
    return { error: 'The approved change names no files, so nothing was executed.' }
  }
  const clean: RepairFileChange[] = []
  for (const entry of files) {
    const path = (entry as RepairFileChange)?.path
    const content = (entry as RepairFileChange)?.content
    if (typeof path !== 'string' || typeof content !== 'string') {
      return { error: 'The approved change is malformed, so nothing was executed.' }
    }
    if (!isAllowedRepairPath(path)) {
      return { error: `The approved change touches ${path}, which is outside what a repair may edit. Nothing was executed.` }
    }
    clean.push({ path: path.replace(/\\/g, '/').trim(), content })
  }
  return { files: clean }
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'repair'
}

export function createGitHubRepairAdapter(
  config: GitHubRepairAdapterConfig,
  store: RepairExecutionStore,
): RepairExecutionAdapter {
  const baseBranch = config.baseBranch ?? 'main'
  const doFetch = config.fetchImpl ?? fetch
  const sleep = config.sleepImpl ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  const now = config.now ?? (() => new Date())
  const pollAttempts = config.testPollAttempts ?? 20
  const pollInterval = config.testPollIntervalMs ?? 15_000

  // Per-attempt bookkeeping, keyed by the intent so the store can be told what happened.
  const attempts = new Map<string, RepairAttemptDetails>()
  // The request that opened each attempt, so `record` can persist the outcome against it.
  const requests = new Map<string, RepairExecutionRequest>()

  function attemptFor(intent: RepairIntent): RepairAttemptDetails {
    const key = intent.key
    let attempt = attempts.get(key)
    if (!attempt) {
      attempt = {
        branch: null, pullRequestUrl: null, affectedFiles: [], testsExecuted: [],
        failureReason: null, startedAt: now().toISOString(), completedAt: '',
      }
      attempts.set(key, attempt)
    }
    return attempt
  }

  async function api(path: string, init: RequestInit = {}): Promise<Response> {
    return doFetch(`https://api.github.com/repos/${config.repository}${path}`, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'main-barber-template-repair-executor',
        ...(init.headers ?? {}),
      },
    })
  }

  async function createBranch(branch: string): Promise<string | null> {
    const base = await api(`/git/ref/heads/${baseBranch}`)
    if (!base.ok) return null
    const sha = ((await base.json()) as { object?: { sha?: string } }).object?.sha
    if (!sha) return null
    const created = await api('/git/refs', {
      method: 'POST',
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }),
    })
    return created.ok ? sha : null
  }

  /**
   * Wait for the isolated run on a branch to finish. A run that fails, or that never finishes, is a
   * failure: the repair is not proposed for review on the strength of an unknown result.
   */
  async function waitForIsolatedRun(branch: string): Promise<{ ok: boolean; reason?: string }> {
    for (let attemptNumber = 0; attemptNumber < pollAttempts; attemptNumber++) {
      const runs = await api(`/actions/runs?branch=${encodeURIComponent(branch)}&per_page=5`)
      if (runs.ok) {
        const body = (await runs.json()) as { workflow_runs?: Array<{ status?: string; conclusion?: string }> }
        const latest = body.workflow_runs?.[0]
        if (latest?.status === 'completed') {
          if (latest.conclusion === 'success') return { ok: true }
          return { ok: false, reason: `The isolated run finished as "${latest.conclusion ?? 'unknown'}", so the change was not proposed.` }
        }
      }
      if (attemptNumber < pollAttempts - 1) await sleep(pollInterval)
    }
    return { ok: false, reason: 'The isolated run did not finish in time, so the change was not proposed.' }
  }

  return {
    async recordProposal(request, verdict) {
      requests.set(request.intent.key, request)
      attemptFor(request.intent)
      return store.saveProposal(request, verdict).catch(() => false)
    },

    async runReadOnlyCheck(intent) {
      // A diagnostic that changes nothing: the repository is readable with this credential.
      const response = await api('')
      attemptFor(intent)
      return response.ok
    },

    async ensureVerifiedBackup(intent) {
      // Only the caller can say what a verified backup is for this shop. No hook means no
      // verification, which means the policy refuses the repair rather than assuming safety.
      if (!config.verifyBackup) return false
      return config.verifyBackup(intent).catch(() => false)
    },

    async verifyIsolation(intent) {
      // Isolation is real when the change lands on a branch that is not the default branch and
      // the repository runs its tests in CI. Both are checked before anything is written.
      const attempt = attemptFor(intent)
      const workflows = await api('/contents/.github/workflows')
      if (!workflows.ok) return false
      const files = (await workflows.json()) as Array<{ name?: string }>
      const hasCi = files.some((file) => typeof file.name === 'string' && /\.ya?ml$/.test(file.name))
      if (!hasCi) {
        attempt.failureReason = 'The repository has no CI workflow, so a change could not be tested before review.'
        return false
      }
      return true
    },

    async applyInIsolation(intent, proposedChange) {
      const attempt = attemptFor(intent)

      let parsedChange: unknown = null
      try { parsedChange = JSON.parse(proposedChange) } catch { parsedChange = null }
      const dependencyBump = isDependencyBump(parsedChange) ? parsedChange : null

      const parsed = dependencyBump
        ? { files: dependencyBump.files }
        : parseProposedChange(proposedChange)
      if ('error' in parsed) throw new Error(parsed.error)

      // Digits only: a character class holding punctuation here was picked up by the CSS scanner
      // as a class name and broke the production build, so this stays deliberately boring.
      const stamp = now().toISOString().replace(/\D/g, '').slice(0, 14)
      const branch = `repair/${slug(intent.key)}-${stamp}`
      const baseSha = await createBranch(branch)
      if (!baseSha) {
        attempt.failureReason = 'An isolated branch could not be created, so no change was written.'
        throw new Error(attempt.failureReason)
      }
      attempt.branch = branch

      // A dependency bump is applied by the isolated workflow, never by this process: it needs npm,
      // and a lockfile resolved here would be a guess.
      if (dependencyBump) {
        attempt.affectedFiles = dependencyBump.files.map((file) => file.path)
        const dispatched = await api(`/actions/workflows/repair-dependency-bump.yml/dispatches`, {
          method: 'POST',
          body: JSON.stringify({
            ref: baseBranch,
            inputs: {
              package: dependencyBump.packageName,
              version: dependencyBump.toVersion,
              branch,
              baseBranch,
              baseSha,
              repairKey: slug(intent.key),
            },
          }),
        })
        if (!dispatched.ok) {
          attempt.failureReason = 'The isolated runner could not be started, so the change was not applied.'
          throw new Error(attempt.failureReason)
        }
        const applied = await waitForIsolatedRun(branch)
        if (!applied.ok) {
          // The apply step failed, so the executor never reaches its own rollback path. The branch
          // is removed here rather than left behind: a failed repair must not leave a branch that
          // someone could later mistake for work in progress.
          attempt.failureReason = `${applied.reason ?? 'The isolated run did not succeed.'} The branch was deleted.`
          await api(`/git/refs/heads/${branch}`, { method: 'DELETE' }).catch(() => null)
          throw new Error(attempt.failureReason)
        }
      } else {
        for (const file of parsed.files) {
          const existing = await api(`/contents/${file.path}?ref=${branch}`)
          const existingSha = existing.ok
            ? ((await existing.json()) as { sha?: string }).sha
            : undefined
          const written = await api(`/contents/${file.path}`, {
            method: 'PUT',
            body: JSON.stringify({
              message: `repair(${slug(intent.key)}): approved change`,
              content: Buffer.from(file.content, 'utf8').toString('base64'),
              branch,
              ...(existingSha ? { sha: existingSha } : {}),
            }),
          })
          if (!written.ok) {
            attempt.failureReason = `The approved change to ${file.path} could not be written, so it was not submitted.`
            throw new Error(attempt.failureReason)
          }
          attempt.affectedFiles.push(file.path)
        }
      }

      const pull = await api('/pulls', {
        method: 'POST',
        body: JSON.stringify({
          title: `Repair: ${intent.description.slice(0, 100)}`,
          head: branch,
          base: baseBranch,
          body: [
            'Prepared by the Reliability Program from an approved proposal.',
            '',
            `Repair key: \`${intent.key}\``,
            `Requested by: \`${intent.component}\``,
            '',
            dependencyBump
              ? 'The isolated dependency workflow completed its install, typecheck, lint, and test:ci checks before this pull request was opened.'
              : 'Required CI checks must pass before review and merge.',
            '',
            'This pull request was not merged and not deployed. Merging is a separate, human decision.',
          ].join('\n'),
        }),
      })
      if (!pull.ok) {
        attempt.failureReason = 'The isolated change was written to its branch, but the pull request could not be opened.'
        throw new Error(attempt.failureReason)
      }
      attempt.pullRequestUrl = ((await pull.json()) as { html_url?: string }).html_url ?? null

      return {
        rollbackInstructions: `Delete branch ${branch}. Nothing was merged into ${baseBranch}, so ${baseBranch} needs no change.`,
      }
    },

    async runRequiredTests(intent, requiredTests) {
      const attempt = attemptFor(intent)
      attempt.testsExecuted = [...requiredTests]
      if (!attempt.branch) {
        attempt.failureReason = 'No isolated branch existed, so no tests could run.'
        return false
      }
      // The pull request's own CI run is the evidence. A missing run is a failure, never a pass.
      for (let attemptNumber = 0; attemptNumber < pollAttempts; attemptNumber++) {
        const runs = await api(`/actions/runs?branch=${encodeURIComponent(attempt.branch)}&per_page=5`)
        if (runs.ok) {
          const body = (await runs.json()) as { workflow_runs?: Array<{ status?: string; conclusion?: string }> }
          const latest = body.workflow_runs?.[0]
          if (latest?.status === 'completed') {
            if (latest.conclusion === 'success') return true
            attempt.failureReason = `The required checks finished as "${latest.conclusion ?? 'unknown'}".`
            return false
          }
        }
        if (attemptNumber < pollAttempts - 1) await sleep(pollInterval)
      }
      attempt.failureReason = 'The required checks did not finish in time, so the change was not accepted as tested.'
      return false
    },

    async rollback(intent, _instructions) {
      const attempt = attemptFor(intent)
      if (!attempt.branch) return false
      const deleted = await api(`/git/refs/heads/${attempt.branch}`, { method: 'DELETE' })
      // A branch that is already gone is a successful rollback.
      return deleted.ok || deleted.status === 422 || deleted.status === 404
    },

    async record(result) {
      const request = [...requests.values()].find((entry) => entry.intent.key === result.verdict.key)
      if (!request) return
      const attempt = attemptFor(request.intent)
      attempt.completedAt = now().toISOString()
      await store.saveResult(request, result, attempt)
    },
  }
}

/** Reads the adapter's configuration from the environment, or explains what is missing. */
export interface GitHubRepairConfigResult {
  ok: boolean
  config?: GitHubRepairAdapterConfig
  /** Plain sentence for the owner when ok is false. Never a secret or a stack trace. */
  reason?: string
}

export function readGitHubRepairConfig(
  env: Record<string, string | undefined> = process.env,
): GitHubRepairConfigResult {
  const token = env.RELIABILITY_GITHUB_TOKEN?.trim()
  const repository = env.RELIABILITY_GITHUB_REPO?.trim()
  if (!token || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    return {
      ok: false,
      reason: 'Repair execution is not configured on this deployment. An administrator must set the repository and a server-side token before an approved repair can be prepared.',
    }
  }
  return { ok: true, config: { token, repository, baseBranch: env.RELIABILITY_GITHUB_BASE_BRANCH?.trim() || 'main' } }
}
