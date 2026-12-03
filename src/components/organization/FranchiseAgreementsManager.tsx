'use client'

import { useState, type FormEvent } from 'react'

type AgreementItem = {
  id: string
  agreementNumber: string
  title: string
  agreementType: string
  status: string
  effectiveDate: string
  expirationDate: string | null
  renewalDate: string | null
  locationName: string
  documentCount: number
}

type Props = {
  agreements: AgreementItem[]
  locations: Array<{ businessId: string; name: string }>
  canCreate: boolean
  canApprove: boolean
  canRenew: boolean
  canTerminate: boolean
  /** True only when the server reports private storage is configured. */
  storageConfigured: boolean
  /** True when the signed-in role may add agreement documents. */
  canUploadDocuments: boolean
}

const dateLabel = (value: string | null) => value
  ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(value))
  : 'Not set'

const badgeTone: Record<string, string> = {
  ACTIVE: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700',
  EXPIRING: 'border-amber-500/30 bg-amber-500/10 text-amber-700',
  EXPIRED: 'border-destructive/30 bg-destructive/10 text-destructive',
  TERMINATED: 'border-border bg-muted text-muted-foreground',
  APPROVED: 'border-primary/30 bg-primary/10 text-primary',
}

export function FranchiseAgreementsManager({
  agreements, locations, canCreate, canApprove, canRenew, canTerminate,
  storageConfigured, canUploadDocuments,
}: Props) {
  const [error, setError] = useState('')
  const [pendingId, setPendingId] = useState('')
  const [busy, setBusy] = useState(false)
  const [uploadingId, setUploadingId] = useState('')
  const [uploadNotice, setUploadNotice] = useState('')

  /**
   * Upload a document version. The browser never sees a storage key or a credential: the file goes
   * to this application, which validates it, stores it privately, and returns a short-lived link.
   */
  async function uploadDocument(agreementId: string, event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const file = (new FormData(form).get('file') as File | null)
    if (!file) { setError('Choose a PDF or Word document first.'); return }
    setUploadingId(agreementId)
    setError('')
    setUploadNotice('')
    try {
      const body = new FormData()
      body.set('file', file)
      const response = await fetch(`/api/dashboard/organization/franchise-agreements/${agreementId}/documents`, { method: 'POST', body })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) { setError(data.error ?? 'The document could not be uploaded.'); return }
      setUploadNotice(data.message ?? 'The document was stored privately and is awaiting review.')
      form.reset()
    } catch {
      setError('The document could not be uploaded. Check your connection and try again.')
    } finally {
      setUploadingId('')
    }
  }

  async function createAgreement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = Object.fromEntries(new FormData(form).entries())
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/dashboard/organization/franchise-agreements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'The agreement could not be created.')
      window.location.reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The agreement could not be created.')
    } finally {
      setBusy(false)
    }
  }

  async function act(id: string, action: string) {
    if (action === 'terminate' && !window.confirm('Terminate this agreement? This action is recorded in the organization audit history.')) return
    let reason = ''
    if (action === 'terminate') {
      reason = window.prompt('Enter the reason for termination (at least 10 characters).')?.trim() ?? ''
      if (reason.length < 10) return
    }
    setPendingId(id)
    setError('')
    try {
      const response = await fetch(`/api/dashboard/organization/franchise-agreements/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reason }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'The agreement could not be updated.')
      window.location.reload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The agreement could not be updated.')
    } finally {
      setPendingId('')
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="rounded-xl border border-border bg-card p-5" aria-labelledby="agreement-intro">
        <p className="text-sm font-medium uppercase tracking-wider text-[var(--dash-brand)]">Organization / Legal</p>
        <h1 id="agreement-intro" className="mt-2 text-3xl font-semibold tracking-tight text-foreground">Franchise agreements</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          Review contract dates and approval status for the locations in your assigned scope.
        </p>
      </section>

      {storageConfigured ? (
        <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-sm text-foreground">
          Documents are stored privately. Downloads use a link that expires in minutes, and only people with access to the location can open them.
        </div>
      ) : (
        <div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-foreground">
          Secure document storage is not enabled on this deployment. Agreement records and approvals work, but document upload and download stay disabled so confidential files are never stored somewhere public.
        </div>
      )}

      {uploadNotice && <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm text-foreground">{uploadNotice}</p>}

      {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}

      {canCreate && (
        <details className="rounded-xl border border-border bg-card p-5">
          <summary className="cursor-pointer font-medium text-foreground">Create a draft agreement</summary>
          <form onSubmit={createAgreement} className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-sm font-medium">Agreement number
              <input name="agreementNumber" required maxLength={80} className="min-h-11 rounded-md border border-input bg-background px-3 font-normal" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">Agreement title
              <input name="title" required maxLength={160} className="min-h-11 rounded-md border border-input bg-background px-3 font-normal" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">Agreement type
              <input name="agreementType" required maxLength={80} placeholder="Franchise" className="min-h-11 rounded-md border border-input bg-background px-3 font-normal" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">Location
              <select name="businessId" required defaultValue="" className="min-h-11 rounded-md border border-input bg-background px-3 font-normal">
                <option value="" disabled>Select a location</option>
                {locations.map((location) => <option key={location.businessId} value={location.businessId}>{location.name}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">Effective date
              <input name="effectiveDate" type="date" required className="min-h-11 rounded-md border border-input bg-background px-3 font-normal" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium">Expiration date
              <input name="expirationDate" type="date" className="min-h-11 rounded-md border border-input bg-background px-3 font-normal" />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium sm:col-span-2">Renewal date
              <input name="renewalDate" type="date" className="min-h-11 rounded-md border border-input bg-background px-3 font-normal" />
            </label>
            <button type="submit" disabled={busy} className="min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60 sm:col-span-2">
              {busy ? 'Creating…' : 'Save draft'}
            </button>
          </form>
        </details>
      )}

      <section aria-labelledby="agreements-list" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 id="agreements-list" className="text-lg font-semibold text-foreground">Agreement register</h2>
            <p className="text-sm text-muted-foreground">{agreements.length} agreement{agreements.length === 1 ? '' : 's'} in your authorized locations</p>
          </div>
        </div>
        {agreements.length ? agreements.map((agreement) => (
          <article key={agreement.id} className="rounded-xl border border-border bg-card p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{agreement.agreementNumber} · {agreement.locationName}</p>
                <h3 className="mt-1 text-lg font-semibold text-foreground">{agreement.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{agreement.agreementType}</p>
              </div>
              <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${badgeTone[agreement.status] ?? 'border-border bg-muted text-muted-foreground'}`}>
                {agreement.status.replaceAll('_', ' ')}
              </span>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-4 text-sm sm:grid-cols-4">
              <div><dt className="text-muted-foreground">Effective</dt><dd className="mt-1 font-medium text-foreground">{dateLabel(agreement.effectiveDate)}</dd></div>
              <div><dt className="text-muted-foreground">Expires</dt><dd className="mt-1 font-medium text-foreground">{dateLabel(agreement.expirationDate)}</dd></div>
              <div><dt className="text-muted-foreground">Renewal</dt><dd className="mt-1 font-medium text-foreground">{dateLabel(agreement.renewalDate)}</dd></div>
              <div><dt className="text-muted-foreground">Documents</dt><dd className="mt-1 font-medium text-foreground">{agreement.documentCount ? `${agreement.documentCount} securely stored` : 'None attached'}</dd></div>
            </dl>
            <div className="mt-4 flex flex-wrap gap-2">
              {agreement.status === 'DRAFT' && <button disabled={pendingId === agreement.id} onClick={() => act(agreement.id, 'submit')} className="min-h-10 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted disabled:opacity-60">Submit for approval</button>}
              {agreement.status === 'PENDING_APPROVAL' && canApprove && <button disabled={pendingId === agreement.id} onClick={() => act(agreement.id, 'approve')} className="min-h-10 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-60">Approve</button>}
              {agreement.status === 'APPROVED' && canApprove && <button disabled={pendingId === agreement.id} onClick={() => act(agreement.id, 'activate')} className="min-h-10 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-60">Activate</button>}
              {['ACTIVE', 'EXPIRING', 'EXPIRED'].includes(agreement.status) && canRenew && <button disabled={pendingId === agreement.id} onClick={() => act(agreement.id, 'renew')} className="min-h-10 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted disabled:opacity-60">Start renewal</button>}
              {!['TERMINATED', 'ARCHIVED'].includes(agreement.status) && canTerminate && <button disabled={pendingId === agreement.id} onClick={() => act(agreement.id, 'terminate')} className="min-h-10 rounded-md border border-destructive/40 px-3 text-sm font-medium text-destructive hover:bg-destructive/5 disabled:opacity-60">Terminate</button>}
            </div>
            {storageConfigured && canUploadDocuments && (
              <form onSubmit={(event) => uploadDocument(agreement.id, event)} className="mt-4 flex flex-wrap items-end gap-3 border-t border-border pt-4">
                <label className="flex flex-col gap-1.5 text-sm font-medium">Add a document (PDF or .docx)
                  <input type="file" name="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" required className="min-h-11 rounded-md border border-input bg-background px-3 py-2 font-normal" />
                </label>
                <button type="submit" disabled={uploadingId === agreement.id} className="min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60">
                  {uploadingId === agreement.id ? 'Uploading…' : 'Upload privately'}
                </button>
                <p className="w-full text-xs text-muted-foreground">Stored privately and awaiting review. Nothing is shared or made public by uploading.</p>
              </form>
            )}
          </article>
        )) : (
          <div className="rounded-xl border border-dashed border-border p-8 text-center">
            <h3 className="font-semibold text-foreground">No agreements yet</h3>
            <p className="mt-1 text-sm text-muted-foreground">Agreements for the locations in your scope will appear here.</p>
          </div>
        )}
      </section>
    </div>
  )
}
