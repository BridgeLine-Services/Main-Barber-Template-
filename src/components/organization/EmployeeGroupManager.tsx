'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

export interface EmployeeGroupOption {
  id: string
  name: string
  description: string | null
  active: boolean
  memberIds?: string[]
  members?: Array<{ id: string; name: string; active: boolean; eligible: boolean }>
}

export interface EligibleEmployee {
  id: string
  name: string
}

export function EmployeeGroupManager({
  groups,
  employees,
  canManage,
}: {
  groups: EmployeeGroupOption[]
  employees: EligibleEmployee[]
  canManage: boolean
}) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [drafts, setDrafts] = useState<Record<string, { name: string; description: string; memberIds: string[] }>>(() =>
    Object.fromEntries(groups.map((group) => [group.id, {
      name: group.name,
      description: group.description ?? '',
      memberIds: group.memberIds ?? [],
    }])),
  )
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function save(url: string, method: 'POST' | 'PATCH', payload: unknown, key: string) {
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(typeof data.error === 'string' ? data.error : 'The group could not be saved.')
        return false
      }
      setNotice('Employee group saved.')
      router.refresh()
      return true
    } catch {
      setError('The connection dropped. The group was not changed.')
      return false
    } finally {
      setBusy(null)
    }
  }

  async function create(event: React.FormEvent) {
    event.preventDefault()
    const ok = await save('/api/dashboard/organization/employee-groups', 'POST', {
      name,
      description,
      memberIds: selected,
    }, 'create')
    if (ok) {
      setName('')
      setDescription('')
      setSelected([])
    }
  }

  if (!canManage) return null

  return (
    <section aria-labelledby="employee-groups-heading" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
      <h2 id="employee-groups-heading" className="text-lg font-semibold text-foreground">Employee groups</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Save teams of active staff with current assignments. Suspended people are not included in new announcements.
      </p>
      {notice && <p role="status" aria-live="polite" className="mt-3 rounded-lg border border-border p-3 text-sm">{notice}</p>}
      {error && <p role="alert" className="mt-3 rounded-lg border border-destructive/40 p-3 text-sm text-destructive">{error}</p>}

      <form onSubmit={create} className="mt-4 flex flex-col gap-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="new-group-name">Group name</Label>
            <Input id="new-group-name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} required />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="new-group-description">Description (optional)</Label>
            <Textarea id="new-group-description" value={description} maxLength={500} rows={2} onChange={(event) => setDescription(event.target.value)} />
          </div>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">Choose employees</legend>
          {employees.length === 0 ? <p className="text-sm text-muted-foreground">No eligible staff with active location assignments are available.</p> : (
            <div className="grid gap-2 sm:grid-cols-2">
              {employees.map((employee) => (
                <label key={employee.id} className="flex min-h-11 items-center gap-3 rounded-md border border-border px-3 text-sm">
                  <input type="checkbox" checked={selected.includes(employee.id)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, employee.id] : current.filter((id) => id !== employee.id))} />
                  {employee.name}
                </label>
              ))}
            </div>
          )}
        </fieldset>
        <Button type="submit" className="min-h-11 w-full sm:w-fit" disabled={busy !== null || !name.trim()}>
          {busy === 'create' ? 'Saving…' : 'Create employee group'}
        </Button>
      </form>

      {groups.length > 0 && <div className="mt-6 flex flex-col gap-4">
        {groups.map((group) => {
          const draft = drafts[group.id] ?? { name: group.name, description: group.description ?? '', memberIds: group.memberIds ?? [] }
          const eligibleIds = new Set(employees.map((employee) => employee.id))
          return (
            <article key={group.id} className="rounded-lg border border-border p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">{group.name}{!group.active && <span className="ml-2 text-xs text-muted-foreground">Inactive</span>}</h3>
                <Button type="button" variant="outline" className="min-h-11" disabled={busy !== null} onClick={() => save(`/api/dashboard/organization/employee-groups/${group.id}`, 'PATCH', { active: !group.active }, `state-${group.id}`)}>
                  {group.active ? 'Deactivate group' : 'Reactivate group'}
                </Button>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`group-name-${group.id}`}>Group name</Label>
                  <Input id={`group-name-${group.id}`} value={draft.name} maxLength={80} onChange={(event) => setDrafts((all) => ({ ...all, [group.id]: { ...draft, name: event.target.value } }))} />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`group-description-${group.id}`}>Description</Label>
                  <Textarea id={`group-description-${group.id}`} value={draft.description} maxLength={500} rows={2} onChange={(event) => setDrafts((all) => ({ ...all, [group.id]: { ...draft, description: event.target.value } }))} />
                </div>
              </div>
              <fieldset className="mt-4 flex flex-col gap-2">
                <legend className="text-sm font-medium">Group members</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {employees.map((employee) => (
                    <label key={employee.id} className="flex min-h-11 items-center gap-3 rounded-md border border-border px-3 text-sm">
                      <input type="checkbox" checked={draft.memberIds.includes(employee.id)} onChange={(event) => setDrafts((all) => ({ ...all, [group.id]: { ...draft, memberIds: event.target.checked ? [...draft.memberIds, employee.id] : draft.memberIds.filter((id) => id !== employee.id) } }))} />
                      {employee.name}
                    </label>
                  ))}
                  {(group.members ?? []).filter((member) => !eligibleIds.has(member.id)).map((member) => (
                    <label key={member.id} className="flex min-h-11 items-center gap-3 rounded-md border border-border px-3 text-sm text-muted-foreground">
                      <input type="checkbox" checked={draft.memberIds.includes(member.id)} onChange={(event) => setDrafts((all) => ({ ...all, [group.id]: { ...draft, memberIds: event.target.checked ? [...draft.memberIds, member.id] : draft.memberIds.filter((id) => id !== member.id) } }))} />
                      <span>{member.name} — {member.eligible ? 'not currently available' : member.active ? 'no current open-location assignment; excluded from new sends' : 'inactive organization membership; excluded from new sends'}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <Button type="button" className="mt-4 min-h-11 w-full sm:w-fit" disabled={busy !== null} onClick={() => save(`/api/dashboard/organization/employee-groups/${group.id}`, 'PATCH', draft, `save-${group.id}`)}>
                {busy === `save-${group.id}` ? 'Saving…' : 'Save group changes'}
              </Button>
            </article>
          )
        })}
      </div>}
    </section>
  )
}
