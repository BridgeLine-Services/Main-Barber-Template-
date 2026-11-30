'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export interface RowView {
  id: string
  userId: string
  businessId: string
  businessName: string
  role: string
  roleWords: string
  effectiveFrom: string
  effectiveTo: string | null
  state: string
  stateWords: string
  canRestore?: boolean
}

interface Props {
  current: RowView[]
  upcoming: RowView[]
  ended: RowView[]
  locations: { businessId: string; name?: string; status: string }[]
  people: { id: string; name: string; email: string }[]
  franchiseOwnerIds: string[]
  canAssign: boolean
  canManageFranchise: boolean
}

const ROLES = [
  { value: 'LOCATION_MANAGER', label: 'Location manager' },
  { value: 'BARBER', label: 'Barber' },
  { value: 'ADMIN', label: 'Administrator' },
]

function day(value: string | null): string {
  return value ? value.slice(0, 10) : 'no end date'
}

export function AssignmentsManager({ current, upcoming, ended, locations, people, franchiseOwnerIds, canAssign, canManageFranchise }: Props) {
  const router = useRouter()
  const [personId, setPersonId] = useState('')
  const [businessId, setBusinessId] = useState('')
  const [role, setRole] = useState(canAssign ? 'BARBER' : 'FRANCHISE_OWNER')
  const [franchiseConfirmed, setFranchiseConfirmed] = useState(false)
  const [endReason, setEndReason] = useState('')
  const [endConfirmed, setEndConfirmed] = useState(false)
  const [transferReason, setTransferReason] = useState('')
  const [transferConfirmed, setTransferConfirmed] = useState(false)
  const [restoreConfirmed, setRestoreConfirmed] = useState(false)
  const [from, setFrom] = useState(new Date().toISOString().slice(0, 10))
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [transferTo, setTransferTo] = useState('')
  const [transferDate, setTransferDate] = useState(new Date().toISOString().slice(0, 10))
  const assignablePeople = role === 'FRANCHISE_OWNER'
    ? people.filter((person) => franchiseOwnerIds.includes(person.id))
    : people
  const assignableRoles = [
    ...(canAssign ? ROLES : []),
    ...(canManageFranchise ? [{ value: 'FRANCHISE_OWNER', label: 'Franchise owner' }] : []),
  ]

  async function send(action: string, url: string, method: string, body?: unknown, success?: string) {
    setBusy(action)
    setError(null)
    try {
      const response = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(typeof data.error === 'string' ? data.error : 'That could not be saved.')
        return false
      }
      setNotice(typeof data.explanation === 'string' ? data.explanation : success ?? 'Saved.')
      router.refresh()
      return true
    } catch {
      setError('The connection dropped. Nothing was changed.')
      return false
    } finally {
      setBusy(null)
      setConfirming(null)
    }
  }

  async function assign(event: React.FormEvent) {
    event.preventDefault()
    if (!personId || !businessId) {
      setError('Choose a person and a location.')
      return
    }
    if (role === 'FRANCHISE_OWNER' && (!canManageFranchise || !franchiseConfirmed)) {
      setError('Confirm that this person will control the selected franchise location.')
      return
    }
    const done = await send(
      'assign',
      '/api/dashboard/organization/assignments',
      'POST',
      {
        userId: personId,
        businessId,
        role,
        effectiveFrom: new Date(from + 'T00:00:00').toISOString(),
        effectiveTo: to ? new Date(to + 'T00:00:00').toISOString() : null,
        ...(role === 'FRANCHISE_OWNER' ? { confirmed: true } : {}),
      },
      role === 'FRANCHISE_OWNER' ? 'Franchise owner assigned. This change is recorded in the organization history.' : 'Assignment saved.',
    )
    if (done) {
      setPersonId('')
      setBusinessId('')
      setTo('')
      setFranchiseConfirmed(false)
    }
  }

  function endAssignment(row: RowView) {
    const isFranchiseOwner = row.role === 'FRANCHISE_OWNER'
    if (isFranchiseOwner && (endReason.trim().length < 10 || !endConfirmed)) {
      setError('Add a reason of at least 10 characters and confirm this suspension.')
      return
    }
    void send(
      'end-' + row.id,
      '/api/dashboard/organization/assignments/' + row.id,
      'PATCH',
      isFranchiseOwner ? { reason: endReason.trim() } : undefined,
      isFranchiseOwner ? 'Franchise access suspended. The ownership history remains available.' : 'Assignment ended. The history stays.',
    )
    if (isFranchiseOwner) {
      setEndReason('')
      setEndConfirmed(false)
    }
  }

  function transfer(row: RowView) {
    if (!transferTo) {
      setError(row.role === 'FRANCHISE_OWNER' ? 'Choose an eligible new franchise owner.' : 'Choose where this person is moving to.')
      return
    }
    if (row.role === 'FRANCHISE_OWNER' && (transferReason.trim().length < 10 || !transferConfirmed)) {
      setError('Add a reason of at least 10 characters and confirm this ownership transfer.')
      return
    }
    const franchiseTransfer = row.role === 'FRANCHISE_OWNER'
    void send(
      'transfer-' + row.id,
      franchiseTransfer
        ? `/api/dashboard/organization/franchises/${encodeURIComponent(row.businessId)}/transfer`
        : '/api/dashboard/organization/assignments/' + row.id,
      'POST',
      franchiseTransfer
        ? { assignmentId: row.id, nextOwnerId: transferTo, effectiveFrom: transferDate, reason: transferReason.trim(), confirmed: true }
        : { destinationBusinessId: transferTo, effectiveFrom: new Date(transferDate + 'T00:00:00').toISOString() },
      franchiseTransfer ? 'Ownership transferred. The previous owner remains in the history.' : undefined,
    )
    if (franchiseTransfer) {
      setTransferReason('')
      setTransferConfirmed(false)
    }
  }

  async function restore(row: RowView) {
    if (!restoreConfirmed) {
      setError('Confirm that this restores franchise access for the selected location.')
      return
    }
    const restored = await send(
      'restore-' + row.id,
      '/api/dashboard/organization/assignments',
      'POST',
      {
        userId: row.userId,
        businessId: row.businessId,
        role: 'FRANCHISE_OWNER',
        effectiveFrom: new Date().toISOString(),
        effectiveTo: null,
        confirmed: true,
      },
      'Franchise access restored. Earlier ownership history remains available.',
    )
    if (restored) setRestoreConfirmed(false)
  }

  function rows(title: string, list: RowView[], showActions: boolean, showRestore = false) {
    if (list.length === 0) return null
    return (
      <section aria-labelledby={'assign-' + title.toLowerCase()} className="space-y-2">
        <h2 id={'assign-' + title.toLowerCase()} className="text-sm font-semibold text-foreground">
          {title} ({list.length})
        </h2>
        <ul className="space-y-2">
          {list.map((row) => (
            <li key={row.id} className="rounded-xl border border-border bg-[var(--dash-surface)] p-3">
              <p className="break-words text-sm font-medium text-foreground">
                {people.find((person) => person.id === row.userId)?.name ?? 'Someone'} · {row.roleWords}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {row.businessName} · {day(row.effectiveFrom)} to {day(row.effectiveTo)} · {row.stateWords}
              </p>
              {showRestore && row.role === 'FRANCHISE_OWNER' && row.canRestore && canManageFranchise && franchiseOwnerIds.includes(row.userId) && (
                <div className="mt-3 rounded-lg border border-border p-3">
                  {confirming === 'restore-' + row.id ? (
                    <div className="space-y-3">
                      <p className="text-sm text-foreground">Restore this active franchise owner&apos;s access to {row.businessName}? The previous assignment remains in the history.</p>
                      <label className="flex min-h-11 items-center gap-2 text-sm text-foreground">
                        <input type="checkbox" checked={restoreConfirmed} onChange={(event) => setRestoreConfirmed(event.target.checked)} />
                        I confirm this restores access to this location.
                      </label>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <Button className="min-h-11 w-full sm:w-auto" onClick={() => void restore(row)} disabled={busy !== null || !restoreConfirmed}>
                          Confirm restore
                        </Button>
                        <Button variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => { setConfirming(null); setRestoreConfirmed(false) }} disabled={busy !== null}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <Button variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => { setConfirming('restore-' + row.id); setRestoreConfirmed(false) }}>
                      Restore franchise access
                    </Button>
                  )}
                </div>
              )}
              {showActions && ((row.role === 'FRANCHISE_OWNER' && canManageFranchise) || (row.role !== 'FRANCHISE_OWNER' && canAssign)) && (
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  {confirming === 'end-' + row.id ? (
                    <div className="w-full flex flex-col gap-3">
                      <p className="text-sm text-foreground">{row.role === 'FRANCHISE_OWNER' ? 'Suspend this owner’s access to the franchise location? Their ownership history and business records stay.' : 'End this assignment now? The person loses access and keeps their history.'}</p>
                      {row.role === 'FRANCHISE_OWNER' && (
                        <>
                          <div>
                            <Label htmlFor={'end-reason-' + row.id}>Reason for suspension</Label>
                            <Input id={'end-reason-' + row.id} value={endReason} onChange={(event) => setEndReason(event.target.value)} maxLength={1000} className="mt-1 min-h-11 text-base" />
                          </div>
                          <label className="flex min-h-11 items-center gap-2 text-sm text-foreground">
                            <input type="checkbox" checked={endConfirmed} onChange={(event) => setEndConfirmed(event.target.checked)} />
                            I understand this removes their access but does not delete their history.
                          </label>
                        </>
                      )}
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <Button className="min-h-11 w-full sm:w-auto" onClick={() => endAssignment(row)} disabled={busy !== null}>
                          {row.role === 'FRANCHISE_OWNER' ? 'Confirm suspension' : 'Yes, end it'}
                        </Button>
                        <Button variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => setConfirming(null)} disabled={busy !== null}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : confirming === 'transfer-' + row.id ? (
                    <div className="w-full flex flex-col gap-3">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <Label htmlFor={'to-' + row.id}>{row.role === 'FRANCHISE_OWNER' ? 'New franchise owner' : 'Moving to'}</Label>
                          <select
                            id={'to-' + row.id}
                            value={transferTo}
                            onChange={(event) => setTransferTo(event.target.value)}
                            className="mt-1 min-h-11 w-full rounded-md border border-input bg-background px-3 text-base"
                          >
                            <option value="">{row.role === 'FRANCHISE_OWNER' ? 'Choose an owner' : 'Choose a location'}</option>
                            {row.role === 'FRANCHISE_OWNER'
                              ? people.filter((person) => franchiseOwnerIds.includes(person.id) && person.id !== row.userId).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)
                              : locations.filter((location) => location.businessId !== row.businessId).map((location) => <option key={location.businessId} value={location.businessId}>{location.name ?? 'A location'}</option>)}
                          </select>
                        </div>
                        <div>
                          <Label htmlFor={'date-' + row.id}>Effective date</Label>
                          <Input id={'date-' + row.id} type="date" min={new Date().toISOString().slice(0, 10)} value={transferDate} onChange={(event) => setTransferDate(event.target.value)} className="mt-1 min-h-11 text-base" />
                        </div>
                      </div>
                      {row.role === 'FRANCHISE_OWNER' ? (
                        <>
                          <div>
                            <Label htmlFor={'transfer-reason-' + row.id}>Reason for transfer</Label>
                            <Input id={'transfer-reason-' + row.id} value={transferReason} onChange={(event) => setTransferReason(event.target.value)} maxLength={1000} className="mt-1 min-h-11 text-base" />
                          </div>
                          <p className="text-sm text-muted-foreground">The current owner loses access from this date. The new owner takes over, and the previous owner and all business records remain in the history.</p>
                          <label className="flex min-h-11 items-center gap-2 text-sm text-foreground">
                            <input type="checkbox" checked={transferConfirmed} onChange={(event) => setTransferConfirmed(event.target.checked)} />
                            I confirm this ownership transfer and its effective date.
                          </label>
                        </>
                      ) : (
                        <p className="text-xs text-muted-foreground">The old assignment ends on that date and a new one starts the same day. Their history at both locations stays.</p>
                      )}
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <Button className="min-h-11 w-full sm:w-auto" onClick={() => transfer(row)} disabled={busy !== null}>
                          {row.role === 'FRANCHISE_OWNER' ? 'Confirm ownership transfer' : 'Confirm transfer'}
                        </Button>
                        <Button variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => setConfirming(null)} disabled={busy !== null}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <Button variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => { setConfirming('transfer-' + row.id); setTransferTo(''); setTransferReason(''); setTransferConfirmed(false) }}>
                        {row.role === 'FRANCHISE_OWNER' ? 'Transfer ownership' : 'Move to another location'}
                      </Button>
                      <Button variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => { setConfirming('end-' + row.id); setEndReason(''); setEndConfirmed(false) }}>
                        {row.role === 'FRANCHISE_OWNER' ? 'Suspend franchise access' : 'End assignment'}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    )
  }

  return (
    <div className="space-y-6">
      <div aria-live="polite" className="min-h-5 text-sm text-muted-foreground">{notice}</div>
      {error && (
        <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-foreground">{error}</p>
      )}

      {(canAssign || canManageFranchise) && (
        <section aria-labelledby="add-assignment" className="rounded-xl border border-border bg-[var(--dash-surface)] p-4 sm:p-5">
          <h2 id="add-assignment" className="text-sm font-semibold text-foreground">Assign somebody to a location</h2>
          <form className="mt-3 space-y-3" onSubmit={assign}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="assign-person">Person</Label>
                <select id="assign-person" value={personId} onChange={(event) => setPersonId(event.target.value)} className="mt-1 min-h-11 w-full rounded-md border border-input bg-background px-3 text-base">
                  <option value="">Choose a person</option>
                  {assignablePeople.map((person) => (
                    <option key={person.id} value={person.id}>{person.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="assign-location">Location</Label>
                <select id="assign-location" value={businessId} onChange={(event) => setBusinessId(event.target.value)} className="mt-1 min-h-11 w-full rounded-md border border-input bg-background px-3 text-base">
                  <option value="">Choose a location</option>
                  {locations.map((location) => (
                    <option key={location.businessId} value={location.businessId}>{location.name ?? 'A location'}</option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="assign-role">Role there</Label>
                <select id="assign-role" value={role} onChange={(event) => { setRole(event.target.value); setFranchiseConfirmed(false) }} className="mt-1 min-h-11 w-full rounded-md border border-input bg-background px-3 text-base">
                  {assignableRoles.map((item) => (
                    <option key={item.value} value={item.value}>{item.label}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="assign-from">Starts</Label>
                  <Input id="assign-from" type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="mt-1 min-h-11 text-base" />
                </div>
                <div>
                  <Label htmlFor="assign-to">Ends (optional)</Label>
                  <Input id="assign-to" type="date" value={to} onChange={(event) => setTo(event.target.value)} className="mt-1 min-h-11 text-base" />
                </div>
              </div>
            </div>
            {role === 'FRANCHISE_OWNER' && (
              <div className="rounded-lg border border-border p-3">
                <p className="text-sm text-foreground">This gives the selected, active franchise owner access to manage this location. Only one franchise owner can hold the location at a time.</p>
                <label className="mt-2 flex min-h-11 items-center gap-2 text-sm text-foreground">
                  <input type="checkbox" checked={franchiseConfirmed} onChange={(event) => setFranchiseConfirmed(event.target.checked)} />
                  I confirm this person should control the selected location from the start date.
                </label>
              </div>
            )}
            <Button type="submit" className="min-h-11 w-full sm:w-auto" disabled={busy !== null || (role === 'FRANCHISE_OWNER' && !franchiseConfirmed)}>
              {busy === 'assign' ? 'Saving…' : 'Add the assignment'}
            </Button>
          </form>
          <p className="mt-2 text-xs text-muted-foreground">
            You cannot assign yourself, and a location that is closed takes no new assignments.
          </p>
        </section>
      )}

      {rows('In force now', current, true)}
      {rows('Starts later', upcoming, true)}
      {rows('Ended', ended, false, true)}

      {current.length === 0 && upcoming.length === 0 && ended.length === 0 && (
        <p className="rounded-xl border border-border bg-[var(--dash-surface)] p-4 text-sm text-muted-foreground">
          Nobody is assigned to a location yet. An assignment is what gives somebody access to a shop; without one,
          they see only their own dashboard.
        </p>
      )}
    </div>
  )
}
