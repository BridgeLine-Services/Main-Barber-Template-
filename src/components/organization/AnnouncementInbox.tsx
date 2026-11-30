'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

/**
 * The announcement inbox, and the send form for people allowed to send.
 *
 * Two rules shape this screen. Marking read is one click on one announcement, because it is
 * a private, reversible-looking action with no effect on anybody else. Sending is two
 * clicks, with a sentence in between naming exactly how many open locations will receive
 * it, because it cannot be taken back.
 *
 * Neither action decides anything. The server re-reads the caller's organization and
 * locations from the session, and refuses a send outside the sender's scope or a read mark
 * on an announcement that was not addressed to them. The counts shown here are a courtesy.
 */

export interface AnnouncementItemView {
  id: string
  title: string
  body: string
  senderName: string
  sentOn: string
  sentOnWords: string
  audienceLabel: string
  isNew: boolean
  canMarkRead: boolean
}

export interface ComposeLocation {
  id: string
  name: string
  region: string | null
}

interface Props {
  items: AnnouncementItemView[]
  canSend: boolean
  locations: ComposeLocation[]
  regions: string[]
  groups: Array<{ id: string; name: string; description: string | null; active: boolean }>
  emptyCopy: string
}

type AudienceChoice = 'all' | 'region' | 'location' | 'group'
type ServerPreview = {
  fingerprint: string
  audienceLabel: string
  explanation: string
  counts: { inApp: number; email: number; sms: number }
  exclusions: Array<{ reason: string; count: number; explanation: string }>
}

export function AnnouncementInbox({ items, canSend, locations, regions, groups, emptyCopy }: Props) {
  const router = useRouter()

  // Only the marks made in this visit are tracked locally; the list itself stays the
  // server's, so a refresh can never show a stale "new" badge as permanent truth.
  const [markedHere, setMarkedHere] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [choice, setChoice] = useState<AudienceChoice>('all')
  const [chosenRegions, setChosenRegions] = useState<string[]>([])
  const [chosenLocations, setChosenLocations] = useState<string[]>([])
  const [chosenGroup, setChosenGroup] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const [preview, setPreview] = useState<ServerPreview | null>(null)
  const [idempotencyKey, setIdempotencyKey] = useState('')
  const [composeError, setComposeError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

  const view = items.map((item) => ({ ...item, isNew: item.isNew && !markedHere[item.id] }))
  const unread = view.filter((item) => item.isNew).length
  const audience = choice === 'all'
    ? { type: 'all' as const, values: [] }
    : choice === 'region'
      ? { type: 'region' as const, values: chosenRegions }
      : choice === 'location'
        ? { type: 'location' as const, values: chosenLocations }
        : { type: 'group' as const, values: chosenGroup ? [chosenGroup] : [] }
  const draft = { title: title.trim(), body: message.trim(), audience }

  async function markRead(id: string) {
    setBusy(id)
    setError(null)
    try {
      const res = await fetch(`/api/dashboard/organization/announcements/${id}/read`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'That did not work. It is still marked as new.')
        return
      }
      setMarkedHere((current) => ({ ...current, [id]: true }))
      setNotice('Marked as read.')
      router.refresh()
    } catch {
      setError('The connection dropped. It is still marked as new.')
    } finally {
      setBusy(null)
    }
  }

  async function review(event: React.FormEvent) {
    event.preventDefault()
    setComposeError(null)
    setNotice(null)
    if (!title.trim()) return setComposeError('An announcement needs a title.')
    if (!message.trim()) return setComposeError('An announcement needs a message.')
    if (choice === 'region' && chosenRegions.length === 0) return setComposeError('Choose at least one region.')
    if (choice === 'location' && chosenLocations.length === 0) return setComposeError('Choose at least one location.')
    if (choice === 'group' && !chosenGroup) return setComposeError('Choose an employee group.')
    setSending(true)
    try {
      const response = await fetch('/api/dashboard/organization/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'preview', ...draft }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        setComposeError(typeof data.error === 'string' ? data.error : 'The recipient list could not be checked.')
        return
      }
      setPreview(data as ServerPreview)
      setIdempotencyKey(window.crypto.randomUUID())
      setReviewing(true)
    } catch {
      setComposeError('The recipient list could not be checked. Nothing was sent.')
    } finally {
      setSending(false)
    }
  }

  async function send() {
    if (!preview || !idempotencyKey) return
    setSending(true)
    setComposeError(null)
    try {
      const response = await fetch('/api/dashboard/organization/announcements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'publish',
          ...draft,
          fingerprint: preview.fingerprint,
          idempotencyKey,
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        if (data.reason === 'preview-changed' && data.fingerprint) {
          setPreview({
            fingerprint: data.fingerprint,
            audienceLabel: data.audienceLabel,
            explanation: data.explanation,
            counts: data.counts,
            exclusions: data.exclusions,
          })
          setComposeError('The audience changed. Review the updated counts and exclusions before confirming again.')
          return
        }
        setComposeError(typeof data.error === 'string' ? data.error : 'That did not work. Nothing was published.')
        return
      }
      const queued = typeof data.queued === 'number' ? data.queued : 0
      setNotice(`Published to the in-app inbox. ${queued} email${queued === 1 ? '' : 's'} queued; text messages remain off.`)
      if (typeof data.warning === 'string' && data.warning) setError(data.warning)
      setTitle('')
      setMessage('')
      setChoice('all')
      setChosenRegions([])
      setChosenLocations([])
      setChosenGroup('')
      setPreview(null)
      setIdempotencyKey('')
      setReviewing(false)
      router.refresh()
    } catch {
      setComposeError('The connection dropped. Check the inbox before trying again.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-6">
      <div aria-live="polite" role="status" className="min-h-0">
        {notice && (
          <p className="rounded-lg border border-border bg-[var(--dash-surface)] p-3 text-sm text-foreground">{notice}</p>
        )}
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-foreground">
          {error}
        </p>
      )}

      <section aria-labelledby="inbox-heading" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="inbox-heading" className="text-lg font-semibold text-foreground">
            Your announcements
          </h2>
          <p className="text-xs text-muted-foreground">
            {unread === 0 ? 'All read' : `${unread} new`} · {view.length} in your inbox
          </p>
        </div>

        {view.length === 0 ? (
          <div className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
            <p className="text-sm text-muted-foreground">{emptyCopy}</p>
          </div>
        ) : (
          <ul className="space-y-3">
            {view.map((item) => (
              <li
                key={item.id}
                className={`rounded-xl border p-4 ${
                  item.isNew ? 'border-[var(--dash-brand)]/40 bg-[var(--dash-surface)]' : 'border-border bg-[var(--dash-surface)]'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className="min-w-0 break-words text-base font-semibold text-foreground">
                    {item.isNew && (
                      <span className="mr-2 inline-flex items-center rounded-full border border-[var(--dash-brand)]/50 px-2 py-0.5 align-middle text-[11px] font-medium uppercase tracking-wide text-[var(--dash-brand)]">
                        New
                      </span>
                    )}
                    {item.title}
                  </h3>
                  <time dateTime={item.sentOn || undefined} className="shrink-0 text-xs text-muted-foreground">
                    {item.sentOnWords}
                  </time>
                </div>

                <p className="mt-2 whitespace-pre-line break-words text-sm text-foreground">{item.body}</p>

                <dl className="mt-3 grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
                  <div className="flex gap-1">
                    <dt className="font-medium">From</dt>
                    <dd className="min-w-0 break-words">{item.senderName}</dd>
                  </div>
                  <div className="flex gap-1">
                    <dt className="font-medium">Sent to</dt>
                    <dd className="min-w-0 break-words">{item.audienceLabel}</dd>
                  </div>
                </dl>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {item.canMarkRead && item.isNew ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full sm:w-auto"
                      onClick={() => markRead(item.id)}
                      disabled={busy === item.id}
                      aria-label={`Mark “${item.title}” as read`}
                    >
                      {busy === item.id ? 'Saving…' : 'Mark as read'}
                    </Button>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {item.canMarkRead ? 'Read' : 'You cannot mark this one as read.'}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {canSend && (
        <section aria-labelledby="send-heading" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
          <h2 id="send-heading" className="text-lg font-semibold text-foreground">
            Send an announcement
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Review who can receive it before publishing. Closed locations are never included, and text messages stay off unless they are explicitly enabled.
          </p>

          {locations.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">
              You have no open location to send to yet, so there is nothing to address.
            </p>
          ) : reviewing && preview ? (
            <div className="mt-4 flex flex-col gap-4">
              <div className="rounded-lg border border-border p-4">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">Review before publishing</p>
                <p className="mt-1 break-words text-base font-semibold text-foreground">{title.trim()}</p>
                <p className="mt-2 whitespace-pre-line break-words text-sm text-foreground">{message.trim()}</p>
                <p className="mt-3 text-sm font-medium text-foreground">Audience: {preview.audienceLabel}</p>
                <p className="mt-1 text-sm text-muted-foreground">{preview.explanation}</p>
                <dl className="mt-4 grid gap-3 sm:grid-cols-3">
                  <div><dt className="text-xs text-muted-foreground">In-app recipients</dt><dd className="text-lg font-semibold">{preview.counts.inApp}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Email recipients</dt><dd className="text-lg font-semibold">{preview.counts.email}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">SMS recipients</dt><dd className="text-lg font-semibold">{preview.counts.sms}</dd></div>
                </dl>
                <p className="mt-3 text-xs text-muted-foreground">SMS is currently disabled. Eligible email messages are queued; they are not shown as sent until the mail provider accepts them.</p>
                {preview.exclusions.length > 0 && (
                  <div className="mt-4 border-t border-border pt-3">
                    <h3 className="text-sm font-medium">People left out</h3>
                    <ul className="mt-2 flex flex-col gap-2 text-sm text-muted-foreground">
                      {preview.exclusions.map((exclusion) => <li key={exclusion.reason}>{exclusion.count} — {exclusion.explanation}</li>)}
                    </ul>
                  </div>
                )}
                <p className="mt-3 text-xs text-muted-foreground">Publishing cannot be undone. The server will check the audience again before it is saved.</p>
              </div>
              {composeError && <p role="alert" className="text-sm text-destructive">{composeError}</p>}
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button type="button" className="min-h-11 w-full sm:w-auto" onClick={send} disabled={sending}>
                  {sending ? 'Publishing…' : 'Confirm and publish'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 w-full sm:w-auto"
                  onClick={() => { setReviewing(false); setPreview(null) }}
                  disabled={sending}
                >
                  Go back and edit
                </Button>
              </div>
            </div>
          ) : (
            <form className="mt-4 space-y-4" onSubmit={review} noValidate>
              <div className="space-y-1">
                <Label htmlFor="announcement-title">Title</Label>
                <Input
                  id="announcement-title"
                  name="title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={200}
                  autoComplete="off"
                  className="min-h-11 text-base"
                  aria-describedby="announcement-title-help"
                />
                <p id="announcement-title-help" className="text-xs text-muted-foreground">
                  One line people can scan in a list.
                </p>
              </div>

              <div className="space-y-1">
                <Label htmlFor="announcement-body">Message</Label>
                <Textarea
                  id="announcement-body"
                  name="body"
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  rows={5}
                  maxLength={5000}
                  className="min-h-28 text-base"
                  aria-describedby="announcement-body-help"
                />
                <p id="announcement-body-help" className="text-xs text-muted-foreground">
                  Do not include a customer&apos;s name, contact details or booking details. This is staff-to-staff.
                </p>
              </div>

              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-foreground">Who should see it</legend>

                <div className="space-y-2">
                  <label className="flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 text-sm text-foreground">
                    <input
                      type="radio"
                      name="audience"
                      value="all"
                      checked={choice === 'all'}
                      onChange={() => setChoice('all')}
                      className="h-4 w-4"
                    />
                    Every open location I look after
                  </label>

                  <label className="flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 text-sm text-foreground">
                    <input
                      type="radio"
                      name="audience"
                      value="region"
                      checked={choice === 'region'}
                      onChange={() => setChoice('region')}
                      className="h-4 w-4"
                      disabled={regions.length === 0}
                    />
                    Regions I look after
                    {regions.length === 0 && <span className="text-xs text-muted-foreground">(no regions set)</span>}
                  </label>

                  {choice === 'region' && (
                    <div className="space-y-1 pl-7">
                      {regions.map((region) => (
                        <label key={region} className="flex min-h-11 items-center gap-3 text-sm text-foreground">
                          <input
                            type="checkbox"
                            value={region}
                            checked={chosenRegions.includes(region)}
                            onChange={(event) =>
                              setChosenRegions((current) =>
                                event.target.checked ? [...current, region] : current.filter((value) => value !== region),
                              )
                            }
                            className="h-4 w-4"
                          />
                          {region}
                        </label>
                      ))}
                    </div>
                  )}

                  <label className="flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 text-sm text-foreground">
                    <input
                      type="radio"
                      name="audience"
                      value="location"
                      checked={choice === 'location'}
                      onChange={() => setChoice('location')}
                      className="h-4 w-4"
                    />
                    Chosen locations
                  </label>

                  {choice === 'location' && (
                    <div className="space-y-1 pl-7">
                      {locations.map((location) => (
                        <label key={location.id} className="flex min-h-11 items-center gap-3 text-sm text-foreground">
                          <input
                            type="checkbox"
                            value={location.id}
                            checked={chosenLocations.includes(location.id)}
                            onChange={(event) =>
                              setChosenLocations((current) =>
                                event.target.checked
                                  ? [...current, location.id]
                                  : current.filter((value) => value !== location.id),
                              )
                            }
                            className="h-4 w-4"
                          />
                          <span className="min-w-0 break-words">
                            {location.name}
                            {location.region && <span className="text-xs text-muted-foreground"> · {location.region}</span>}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}

                  {groups.length > 0 && (
                    <label className="flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 text-sm text-foreground">
                      <input type="radio" name="audience" value="group" checked={choice === 'group'} onChange={() => setChoice('group')} className="h-4 w-4" />
                      Saved employee group
                    </label>
                  )}
                  {choice === 'group' && (
                    <div className="flex flex-col gap-1 pl-7">
                      <Label htmlFor="announcement-group">Employee group</Label>
                      <select id="announcement-group" value={chosenGroup} onChange={(event) => setChosenGroup(event.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <option value="">Choose a group</option>
                        {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
                      </select>
                      {groups.find((group) => group.id === chosenGroup)?.description && <p className="text-xs text-muted-foreground">{groups.find((group) => group.id === chosenGroup)?.description}</p>}
                    </div>
                  )}
                </div>
              </fieldset>

              {composeError && (
                <p role="alert" className="text-sm text-destructive">
                  {composeError}
                </p>
              )}

              <Button type="submit" className="min-h-11 w-full sm:w-auto" disabled={sending}>
                {sending ? 'Checking recipients…' : 'Review recipients'}
              </Button>
            </form>
          )}
        </section>
      )}
    </div>
  )
}
