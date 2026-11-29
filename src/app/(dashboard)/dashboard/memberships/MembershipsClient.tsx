'use client'

import { useMemo, useState, type FormEvent } from 'react'
import useSWR from 'swr'
import { BadgeCheck, CalendarClock, CreditCard, Crown, History, Plus, Search, Users } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

type Interval = 'MONTHLY' | 'QUARTERLY' | 'YEARLY'
type MembershipStatus = 'PENDING' | 'ACTIVE' | 'PAST_DUE' | 'PAYMENT_FAILED' | 'CANCELED' | 'EXPIRED'
type PaymentStatus = 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED' | 'REFUNDED' | 'PARTIALLY_REFUNDED'

interface Plan {
  id: string
  name: string
  description: string | null
  active: boolean
  billingInterval: Interval
  price: number
  currency: string
  serviceDiscountPercent: number
  includedVisitsPerPeriod: number
  visitWindowDays: number
  membershipCount?: number
}

interface MembershipRow {
  id: string
  status: MembershipStatus
  customerName: string
  customerEmail: string | null
  planName: string
  planPrice: number
  billingInterval: Interval
  paymentStatus: PaymentStatus | null
  startedAt: string
  currentPeriodEnd: string | null
  autoRenew: boolean
}

interface DashboardResponse {
  enabled: boolean
  featureEnabled: boolean
  stats: { active: number; pending: number; pastDue: number; canceled: number; expired: number; plans: number }
  memberships: MembershipRow[]
}

interface Settings {
  enabled: boolean
  renewalNoticeDays: number
  pastDueGraceDays: number
  terms: string | null
}

interface Customer {
  id: string
  firstName: string
  lastName: string
  email: string | null
}

interface CustomerResponse {
  customers: Customer[]
}

interface PlanForm {
  name: string
  description: string
  billingInterval: Interval
  price: string
  serviceDiscountPercent: string
  includedVisitsPerPeriod: string
  visitWindowDays: string
}

interface MembershipDetail {
  membership: {
    id: string
    status: MembershipStatus
    autoRenew: boolean
    startedAt: string
    currentPeriodStart: string | null
    currentPeriodEnd: string | null
    canceledAt: string | null
    endedAt: string | null
    cancelReason: string | null
    customerName: string
    customerEmail: string | null
    plan: Plan
  }
  payments: { id: string; amount: number; status: PaymentStatus; method: string; createdAt: string }[]
  usage: { id: string; benefitType: 'SERVICE_DISCOUNT' | 'INCLUDED_VISIT'; amount: number; usedAt: string }[]
}

const fetcher = async <T,>(url: string): Promise<T> => {
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error ?? 'We could not load this information. Try again.')
  return body as T
}

const intervalLabels: Record<Interval, string> = {
  MONTHLY: 'Monthly',
  QUARTERLY: 'Every 3 months',
  YEARLY: 'Yearly',
}

const statusLabels: Record<MembershipStatus, string> = {
  PENDING: 'Waiting for first payment',
  ACTIVE: 'Active',
  PAST_DUE: 'Payment needs attention',
  PAYMENT_FAILED: 'Payment was unsuccessful',
  CANCELED: 'Canceled',
  EXPIRED: 'Expired',
}

const paymentLabels: Record<PaymentStatus, string> = {
  PENDING: 'Payment pending',
  PROCESSING: 'Payment processing',
  SUCCEEDED: 'Payment received',
  FAILED: 'Payment was unsuccessful',
  CANCELED: 'Payment canceled',
  REFUNDED: 'Payment refunded',
  PARTIALLY_REFUNDED: 'Partially refunded',
}

const statusStyles: Record<MembershipStatus, string> = {
  PENDING: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  ACTIVE: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  PAST_DUE: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  PAYMENT_FAILED: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  CANCELED: 'border-muted bg-muted text-muted-foreground',
  EXPIRED: 'border-muted bg-muted text-muted-foreground',
}

const EMPTY_MEMBERSHIPS: MembershipRow[] = []

const emptyPlan: PlanForm = {
  name: '',
  description: '',
  billingInterval: 'MONTHLY',
  price: '35',
  serviceDiscountPercent: '0',
  includedVisitsPerPeriod: '0',
  visitWindowDays: '30',
}

function planToForm(plan: Plan): PlanForm {
  return {
    name: plan.name,
    description: plan.description ?? '',
    billingInterval: plan.billingInterval,
    price: String(plan.price),
    serviceDiscountPercent: String(plan.serviceDiscountPercent),
    includedVisitsPerPeriod: String(plan.includedVisitsPerPeriod),
    visitWindowDays: String(plan.visitWindowDays),
  }
}

function money(value: number, currency = 'USD') {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value)
}

function dateLabel(value: string | null) {
  if (!value) return 'Not set'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Not set' : new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

function StatusBadge({ status }: { status: MembershipStatus }) {
  const variant = status === 'ACTIVE' ? 'success' : status === 'PENDING' ? 'warning' : status === 'PAST_DUE' || status === 'PAYMENT_FAILED' ? 'destructive' : 'outline'
  return <Badge role="status" variant={variant} className={statusStyles[status]}>{statusLabels[status]}</Badge>
}

function SummaryCard({ label, value, detail, icon: Icon }: { label: string; value: number | string; detail: string; icon: typeof Users }) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-sm sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="mt-2 text-2xl font-semibold tracking-tight">{value}</p>
          <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
        </div>
        <span className="rounded-lg border bg-muted/40 p-2.5 text-[var(--dash-brand)]"><Icon className="size-4" aria-hidden="true" /></span>
      </div>
    </div>
  )
}

function PlanEditorDialog({
  open,
  onOpenChange,
  plan,
  onSave,
  busy,
  error,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  plan: Plan | null
  onSave: (values: PlanForm, planId?: string) => Promise<void>
  busy: boolean
  error: string
}) {
  const [form, setForm] = useState<PlanForm>(() => plan ? planToForm(plan) : emptyPlan)
  const [validationError, setValidationError] = useState('')
  const agreementLocked = !!plan && (plan.membershipCount ?? 0) > 0

  const update = (key: keyof PlanForm, value: string) => setForm((current) => ({ ...current, [key]: value }))
  const visits = Number(form.includedVisitsPerPeriod)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setValidationError('')
    if (form.name.trim().length < 2) return setValidationError('Enter a plan name with at least two characters.')
    if (!Number.isFinite(Number(form.price)) || Number(form.price) <= 0) return setValidationError('Enter a price greater than $0.')
    if (!Number.isInteger(visits) || visits < -1) return setValidationError('Visits must be zero, unlimited, or a whole number above zero.')
    if (Number(form.serviceDiscountPercent) < 0 || Number(form.serviceDiscountPercent) > 100) return setValidationError('Choose a service discount from 0% to 100%.')
    if (Number(form.visitWindowDays) < 1 || Number(form.visitWindowDays) > 365) return setValidationError('Choose a visit window from 1 to 365 days.')
    await onSave(form, plan?.id)
  }

  const previewBenefits = [
    visits === -1 ? 'Unlimited included visits' : visits > 0 ? `${visits} included ${visits === 1 ? 'visit' : 'visits'} per billing period` : null,
    Number(form.serviceDiscountPercent) > 0 ? `${Number(form.serviceDiscountPercent)}% off services` : null,
  ].filter(Boolean)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{plan ? 'Edit membership plan' : 'Create a membership plan'}</DialogTitle>
          <DialogDescription>Set the price and benefits your members will receive.</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-5" onSubmit={submit}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2 sm:col-span-2">
              <Label htmlFor="plan-name">Plan name</Label>
              <Input id="plan-name" required minLength={2} maxLength={100} value={form.name} onChange={(event) => update('name', event.target.value)} placeholder="e.g. Shop Regular" />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="plan-price">Price per billing period</Label>
              <Input id="plan-price" type="number" min="0.01" max="100000" step="0.01" required disabled={agreementLocked} value={form.price} onChange={(event) => update('price', event.target.value)} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="plan-interval">Billing interval</Label>
              <select id="plan-interval" disabled={agreementLocked} value={form.billingInterval} onChange={(event) => update('billingInterval', event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <option value="MONTHLY">Monthly</option><option value="QUARTERLY">Every 3 months</option><option value="YEARLY">Yearly</option>
              </select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="plan-visits">Included visits per period</Label>
              <Input id="plan-visits" type="number" min="-1" max="1000" step="1" disabled={agreementLocked} value={form.includedVisitsPerPeriod} onChange={(event) => update('includedVisitsPerPeriod', event.target.value)} />
              <p className="text-xs text-muted-foreground">Use 0 for none or -1 for unlimited.</p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="plan-discount">Service discount</Label>
              <div className="relative"><Input id="plan-discount" type="number" min="0" max="100" step="1" disabled={agreementLocked} value={form.serviceDiscountPercent} onChange={(event) => update('serviceDiscountPercent', event.target.value)} className="pr-9" /><span className="absolute right-3 top-2.5 text-sm text-muted-foreground">%</span></div>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="plan-window">Included visit window (days)</Label>
              <Input id="plan-window" type="number" min="1" max="365" step="1" disabled={agreementLocked} value={form.visitWindowDays} onChange={(event) => update('visitWindowDays', event.target.value)} />
            </div>
            <div className="flex flex-col gap-2 sm:col-span-2">
              <Label htmlFor="plan-description">Description</Label>
              <textarea id="plan-description" maxLength={2000} value={form.description} onChange={(event) => update('description', event.target.value)} rows={3} className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" placeholder="Describe who this plan is for and what it includes." />
            </div>
          </div>
          {agreementLocked ? <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-200">This plan has {plan.membershipCount ?? 0} existing or past member{plan.membershipCount === 1 ? '' : 's'}. Price, interval, and benefits stay locked so their agreement is not changed. Create a new plan for different terms.</p> : null}
          <div className="rounded-xl border bg-muted/30 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Member preview</p>
            <p className="mt-2 text-lg font-semibold">{form.name || 'Your plan'}</p>
            <p className="mt-1 text-2xl font-semibold">{money(Number(form.price) || 0)} <span className="text-sm font-normal text-muted-foreground">/ {intervalLabels[form.billingInterval].toLowerCase()}</span></p>
            <p className="mt-2 text-sm text-muted-foreground">{form.description || 'Your plan description will appear here.'}</p>
            <ul className="mt-3 flex flex-col gap-1 text-sm">{previewBenefits.length ? previewBenefits.map((benefit) => <li key={benefit} className="flex items-center gap-2"><BadgeCheck className="size-4 text-emerald-600" aria-hidden="true" />{benefit}</li>) : <li className="text-muted-foreground">No visits or service discounts included.</li>}</ul>
          </div>
          {validationError ? <p role="alert" className="text-sm text-destructive">{validationError}</p> : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Keep editing later</Button><Button type="submit" disabled={busy}>{busy ? 'Saving…' : plan ? 'Save plan changes' : 'Create plan'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function EnrollDialog({
  open,
  onOpenChange,
  plans,
  onEnroll,
  busy,
  error,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  plans: Plan[]
  onEnroll: (customerId: string, planId: string) => Promise<void>
  busy: boolean
  error: string
}) {
  const [search, setSearch] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [planId, setPlanId] = useState(() => plans.find((plan) => plan.active)?.id ?? '')
  const customersUrl = open ? `/api/dashboard/customers?limit=100&search=${encodeURIComponent(search.trim())}` : null
  const { data, error: customerLoadError, isLoading } = useSWR<CustomerResponse>(customersUrl, fetcher)
  const availablePlans = plans.filter((plan) => plan.active)

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (customerId && planId) await onEnroll(customerId, planId)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Enroll an existing customer</DialogTitle><DialogDescription>Choose a customer and an active plan. The first payment is recorded in person before membership benefits begin.</DialogDescription></DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <div className="flex flex-col gap-2"><Label htmlFor="customer-search">Find a customer</Label><div className="relative"><Search className="absolute left-3 top-3 size-4 text-muted-foreground" aria-hidden="true" /><Input id="customer-search" className="pl-9" value={search} onChange={(event) => { setSearch(event.target.value); setCustomerId('') }} placeholder="Search by name or email" /></div></div>
          <div className="flex flex-col gap-2"><Label htmlFor="customer-choice">Customer</Label><select id="customer-choice" required value={customerId} onChange={(event) => setCustomerId(event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><option value="">Choose a customer</option>{(data?.customers ?? []).map((customer) => <option key={customer.id} value={customer.id}>{customer.firstName} {customer.lastName}{customer.email ? ` · ${customer.email}` : ''}</option>)}</select>{isLoading ? <p role="status" className="text-xs text-muted-foreground">Loading customers…</p> : null}{customerLoadError ? <p role="alert" className="text-xs text-destructive">{customerLoadError.message}</p> : null}{data && data.customers.length === 0 ? <p className="text-xs text-muted-foreground">No customers found. Add the customer to your shop first.</p> : null}</div>
          <div className="flex flex-col gap-2"><Label htmlFor="membership-plan-choice">Membership plan</Label><select id="membership-plan-choice" required value={planId} onChange={(event) => setPlanId(event.target.value)} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><option value="">Choose a plan</option>{availablePlans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} · {money(plan.price, plan.currency)} / {intervalLabels[plan.billingInterval].toLowerCase()}</option>)}</select>{availablePlans.length === 0 ? <p className="text-xs text-muted-foreground">Create an active plan before enrolling a customer.</p> : null}</div>
          <p className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">Membership benefits begin only after the first payment is confirmed. Enrolling here records an in-person payment.</p>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" disabled={busy || !customerId || !planId}>{busy ? 'Enrolling…' : 'Enroll customer'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function MembershipDetailDialog({
  membershipId,
  onOpenChange,
  onCanceled,
  onError,
  busy,
  setBusy,
}: {
  membershipId: string | null
  onOpenChange: (open: boolean) => void
  onCanceled: () => Promise<void>
  onError: (message: string) => void
  busy: boolean
  setBusy: (value: boolean) => void
}) {
  const { data, error, isLoading, mutate } = useSWR<MembershipDetail>(membershipId ? `/api/dashboard/memberships/${membershipId}` : null, fetcher)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const canCancel = data && ['PENDING', 'ACTIVE', 'PAST_DUE'].includes(data.membership.status)

  const cancel = async () => {
    if (!membershipId) return
    setBusy(true)
    try {
      const response = await fetch(`/api/dashboard/memberships/${membershipId}/cancel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'Canceled by shop owner' }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error ?? 'We could not cancel this membership.')
      setConfirmCancel(false)
      await Promise.all([mutate(), onCanceled()])
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : 'We could not cancel this membership.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!membershipId} onOpenChange={(open) => { if (!open) { setConfirmCancel(false); onOpenChange(false) } }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        {isLoading ? <div role="status" className="flex flex-col gap-3 py-10 text-center text-sm text-muted-foreground">Loading membership and payment history…</div> : null}
        {error ? <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{error.message}</div> : null}
        {data ? <>
          <DialogHeader><DialogTitle>{data.membership.customerName}</DialogTitle><DialogDescription>{data.membership.customerEmail || 'No email on file'} · {data.membership.plan.name}</DialogDescription></DialogHeader>
          <div className="flex flex-wrap items-center gap-2"><StatusBadge status={data.membership.status} /><span className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground">Auto-renew {data.membership.autoRenew ? 'on' : 'off'}</span></div>
          <div className="grid gap-3 rounded-xl border bg-muted/20 p-4 text-sm sm:grid-cols-2">
            <p><span className="text-muted-foreground">Plan price:</span> <strong>{money(data.membership.plan.price, data.membership.plan.currency)} / {intervalLabels[data.membership.plan.billingInterval].toLowerCase()}</strong></p>
            <p><span className="text-muted-foreground">Started:</span> <strong>{dateLabel(data.membership.startedAt)}</strong></p>
            <p><span className="text-muted-foreground">Next renewal:</span> <strong>{data.membership.autoRenew ? dateLabel(data.membership.currentPeriodEnd) : 'Not renewing'}</strong></p>
            <p><span className="text-muted-foreground">Canceled:</span> <strong>{dateLabel(data.membership.canceledAt)}</strong></p>
            {data.membership.plan.serviceDiscountPercent > 0 ? <p><span className="text-muted-foreground">Service discount:</span> <strong>{data.membership.plan.serviceDiscountPercent}%</strong></p> : null}
            <p><span className="text-muted-foreground">Included visits:</span> <strong>{data.membership.plan.includedVisitsPerPeriod === -1 ? 'Unlimited' : data.membership.plan.includedVisitsPerPeriod || 'None'}</strong></p>
          </div>
          {confirmCancel ? <div className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4"><p className="text-sm">This stops future renewal. An active member keeps benefits through the current paid period; the membership record and history remain saved.</p><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => setConfirmCancel(false)}>Keep membership</Button><Button variant="destructive" disabled={busy} onClick={cancel}>{busy ? 'Canceling…' : 'Confirm cancellation'}</Button></div></div> : canCancel ? <Button variant="outline" className="w-fit" onClick={() => setConfirmCancel(true)}>Cancel membership</Button> : null}
          <section aria-labelledby="membership-payments-heading" className="flex flex-col gap-2">
            <h3 id="membership-payments-heading" className="flex items-center gap-2 text-sm font-semibold"><CreditCard className="size-4" aria-hidden="true" /> Payment history</h3>
            {data.payments.length ? <ul className="divide-y rounded-lg border">{data.payments.map((payment) => <li key={payment.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"><span>{dateLabel(payment.createdAt)} · {paymentLabels[payment.status]}</span><strong>{money(payment.amount, data.membership.plan.currency)}</strong></li>)}</ul> : <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No payment history is available for this membership yet.</p>}
          </section>
          <section aria-labelledby="membership-usage-heading" className="flex flex-col gap-2">
            <h3 id="membership-usage-heading" className="flex items-center gap-2 text-sm font-semibold"><History className="size-4" aria-hidden="true" /> Membership history</h3>
            {data.usage.length ? <ul className="divide-y rounded-lg border">{data.usage.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"><span>{item.benefitType === 'INCLUDED_VISIT' ? 'Included visit used' : 'Service discount used'}</span><span className="text-muted-foreground">{dateLabel(item.usedAt)} · {money(item.amount, data.membership.plan.currency)}</span></li>)}</ul> : <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No membership benefits have been used yet.</p>}
          </section>
        </> : null}
      </DialogContent>
    </Dialog>
  )
}

export function MembershipsClient() {
  const { data, error, isLoading, mutate } = useSWR<DashboardResponse>('/api/dashboard/memberships', fetcher)
  const { data: plansData, error: plansError, mutate: mutatePlans } = useSWR<{ plans: Plan[] }>('/api/dashboard/memberships/plans', fetcher)
  const { data: settings, error: settingsError, isLoading: settingsLoading, mutate: mutateSettings } = useSWR<Settings>('/api/dashboard/memberships/settings', fetcher)
  const [message, setMessage] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [planDialogOpen, setPlanDialogOpen] = useState(false)
  const [editingPlan, setEditingPlan] = useState<Plan | null>(null)
  const [enrollOpen, setEnrollOpen] = useState(false)
  const [selectedMembershipId, setSelectedMembershipId] = useState<string | null>(null)
  const [memberSearch, setMemberSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<'ALL' | MembershipStatus>('ALL')
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null)
  const [settingsDraft, setSettingsDraft] = useState<Partial<Pick<Settings, 'renewalNoticeDays' | 'pastDueGraceDays' | 'terms'>>>({})

  const plans = plansData?.plans ?? []
  const members = data?.memberships ?? EMPTY_MEMBERSHIPS
  const settingsForm = {
    renewalNoticeDays: settingsDraft.renewalNoticeDays ?? settings?.renewalNoticeDays ?? 3,
    pastDueGraceDays: settingsDraft.pastDueGraceDays ?? settings?.pastDueGraceDays ?? 7,
    terms: settingsDraft.terms ?? settings?.terms ?? '',
  }
  const filteredMembers = useMemo(() => members.filter((member) => {
    const matchesSearch = `${member.customerName} ${member.customerEmail ?? ''} ${member.planName}`.toLowerCase().includes(memberSearch.toLowerCase())
    return matchesSearch && (statusFilter === 'ALL' || member.status === statusFilter)
  }), [members, memberSearch, statusFilter])

  const runAction = async (url: string, options: RequestInit, successMessage: string) => {
    setBusy(true)
    setActionError('')
    setMessage('')
    try {
      const response = await fetch(url, options)
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error ?? 'We could not save that change. Please try again.')
      setMessage(successMessage)
      return body
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'We could not save that change. Please try again.'
      setActionError(message)
      return null
    } finally {
      setBusy(false)
    }
  }

  const savePlan = async (values: PlanForm, planId?: string) => {
    const body = {
      name: values.name.trim(),
      description: values.description.trim() || null,
      billingInterval: values.billingInterval,
      price: Number(values.price),
      serviceDiscountPercent: Number(values.serviceDiscountPercent),
      includedVisitsPerPeriod: Number(values.includedVisitsPerPeriod),
      visitWindowDays: Number(values.visitWindowDays),
    }
    const result = await runAction('/api/dashboard/memberships/plans', {
      method: planId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(planId ? { id: planId, ...body } : body),
    }, planId ? 'Plan updated.' : 'Plan created.')
    if (!result) return
    setPlanDialogOpen(false)
    setEditingPlan(null)
    await Promise.all([mutatePlans(), mutate()])
  }

  const setPlanActive = async (plan: Plan) => {
    const result = plan.active
      ? await runAction(`/api/dashboard/memberships/plans?id=${encodeURIComponent(plan.id)}`, { method: 'DELETE' }, `${plan.name} is now inactive. Existing members and history are unchanged.`)
      : await runAction('/api/dashboard/memberships/plans', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: plan.id, active: true }) }, `${plan.name} is now active.`)
    if (result) await Promise.all([mutatePlans(), mutate()])
  }

  const saveSettings = async (patch: Partial<Settings>) => {
    const result = await runAction('/api/dashboard/memberships/settings', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    }, 'Membership settings saved.')
    if (result) await Promise.all([mutateSettings(), mutate()])
    return !!result
  }

  const savePolicySettings = async () => {
    const saved = await saveSettings({ ...settingsForm, terms: settingsForm.terms.trim() || null })
    if (saved) setSettingsDraft({})
  }

  const confirmFeatureSwitch = async () => {
    if (pendingEnabled === null) return
    const enabled = pendingEnabled
    setPendingEnabled(null)
    await saveSettings({ enabled })
  }

  const enrollCustomer = async (customerId: string, planId: string) => {
    const result = await runAction('/api/dashboard/memberships', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerId, planId, paymentMethod: 'IN_PERSON' }),
    }, 'Customer enrolled. The first in-person payment has been recorded and the membership is active.')
    if (!result) return
    setEnrollOpen(false)
    await Promise.all([mutate(), mutatePlans()])
  }

  const statusOptions: { value: 'ALL' | MembershipStatus; label: string }[] = [
    { value: 'ALL', label: 'All members' },
    { value: 'ACTIVE', label: 'Active' },
    { value: 'PENDING', label: 'Waiting for payment' },
    { value: 'PAST_DUE', label: 'Payment needs attention' },
    { value: 'PAYMENT_FAILED', label: 'Payment unsuccessful' },
    { value: 'CANCELED', label: 'Canceled' },
    { value: 'EXPIRED', label: 'Expired' },
  ]

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--dash-brand)]">Customer programs</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">Memberships</h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Build a simple membership offer, enroll a customer, and keep an eye on renewals and payment status.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => { setActionError(''); setEditingPlan(null); setPlanDialogOpen(true) }}><Plus className="mr-2 size-4" aria-hidden="true" />Create plan</Button>
          <Button onClick={() => setEnrollOpen(true)} disabled={!settings?.enabled || !data?.featureEnabled || plans.every((plan) => !plan.active)}><Users className="mr-2 size-4" aria-hidden="true" />Enroll customer</Button>
        </div>
      </header>

      {message ? <p role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-200">{message}</p> : null}
      {actionError ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{actionError}</p> : null}
      {error ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">Membership information could not be loaded: {error.message}</p> : null}
      {plansError ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">Plans could not be loaded: {plansError.message}</p> : null}
      {settingsError ? <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">Settings could not be loaded: {settingsError.message}</p> : null}

      {data && !data.featureEnabled ? <div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm"><strong>Memberships are unavailable for this shop right now.</strong> Your plans, members, and history remain visible. Ask an owner to enable Memberships in the shop&apos;s feature settings before enrolling new members.</div> : null}

      <section aria-label="Membership overview" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard label="Active members" value={data?.stats.active ?? '—'} detail="Currently receiving benefits" icon={Users} />
        <SummaryCard label="Waiting for payment" value={data?.stats.pending ?? '—'} detail="Benefits start after payment" icon={CreditCard} />
        <SummaryCard label="Payment needs attention" value={data?.stats.pastDue ?? '—'} detail="Review before the grace period ends" icon={CalendarClock} />
        <SummaryCard label="Active plans" value={data?.stats.plans ?? plans.filter((plan) => plan.active).length} detail={`${data?.stats.canceled ?? 0} canceled · ${data?.stats.expired ?? 0} expired`} icon={Crown} />
      </section>

      <section aria-labelledby="membership-settings-heading" className="rounded-xl border bg-card p-4 shadow-sm sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-2xl">
            <h2 id="membership-settings-heading" className="text-lg font-semibold">Shop membership settings</h2>
            <p className="mt-1 text-sm text-muted-foreground">Turning memberships off prevents new enrollments. Existing memberships, paid periods, customer agreements, and history are not deleted or canceled.</p>
          </div>
          <div className="flex items-center gap-3 rounded-lg border px-3 py-2">
            <span className="text-sm font-medium">{settingsLoading ? 'Loading…' : settings?.enabled ? 'Accepting memberships' : 'Not accepting memberships'}</span>
            <Switch aria-label="Enable memberships for this shop" checked={settings?.enabled ?? false} disabled={settingsLoading || busy || !settings} onCheckedChange={setPendingEnabled} />
          </div>
        </div>
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2"><Label htmlFor="renewal-notice">Renewal reminder (days before renewal)</Label><Input id="renewal-notice" type="number" min="0" max="30" value={settingsForm.renewalNoticeDays} onChange={(event) => setSettingsDraft((current) => ({ ...current, renewalNoticeDays: Number(event.target.value) }))} /><p className="text-xs text-muted-foreground">Set to 0 to turn off reminders.</p></div>
          <div className="flex flex-col gap-2"><Label htmlFor="past-due-grace">Payment grace period (days)</Label><Input id="past-due-grace" type="number" min="0" max="90" value={settingsForm.pastDueGraceDays} onChange={(event) => setSettingsDraft((current) => ({ ...current, pastDueGraceDays: Number(event.target.value) }))} /><p className="text-xs text-muted-foreground">How long a failed renewal can remain unresolved.</p></div>
          <div className="flex flex-col gap-2 sm:col-span-2"><Label htmlFor="membership-terms">Membership terms shown to customers</Label><textarea id="membership-terms" maxLength={5000} rows={3} value={settingsForm.terms} onChange={(event) => setSettingsDraft((current) => ({ ...current, terms: event.target.value }))} className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" placeholder="Explain billing, renewal, and cancellation in plain language." /></div>
        </div>
        <div className="mt-4 flex justify-end"><Button variant="outline" disabled={busy || !settings} onClick={() => void savePolicySettings()}>Save membership settings</Button></div>
      </section>

      <section aria-labelledby="membership-plans-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-2"><div><h2 id="membership-plans-heading" className="text-xl font-semibold">Membership plans</h2><p className="mt-1 text-sm text-muted-foreground">Set a clear monthly, quarterly, or yearly offer.</p></div><span className="text-sm text-muted-foreground">{plans.length} {plans.length === 1 ? 'plan' : 'plans'}</span></div>
        {plans.length === 0 && !plansError ? <div className="rounded-xl border border-dashed bg-card p-8 text-center"><div className="mx-auto grid size-12 place-items-center rounded-full bg-muted"><Crown className="size-5 text-[var(--dash-brand)]" aria-hidden="true" /></div><h3 className="mt-3 font-semibold">Start with your first plan</h3><p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">Offer regulars a predictable way to come back. Choose a price, billing rhythm, and benefits, then preview it before saving.</p><Button className="mt-4" onClick={() => { setActionError(''); setEditingPlan(null); setPlanDialogOpen(true) }}><Plus className="mr-2 size-4" aria-hidden="true" />Create your first plan</Button></div> : null}
        {plans.length ? <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{plans.map((plan) => <article key={plan.id} className={`flex flex-col rounded-xl border bg-card p-4 shadow-sm ${!plan.active ? 'opacity-75' : ''}`}>
          <div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold">{plan.name}</h3><p className="mt-1 text-sm text-muted-foreground">{plan.description || 'No description added.'}</p></div><Badge variant={plan.active ? 'success' : 'outline'}>{plan.active ? 'Active' : 'Inactive'}</Badge></div>
          <p className="mt-4 text-2xl font-semibold">{money(plan.price, plan.currency)} <span className="text-sm font-normal text-muted-foreground">/ {intervalLabels[plan.billingInterval].toLowerCase()}</span></p>
          <ul className="mt-3 flex-1 flex flex-col gap-1.5 text-sm text-muted-foreground">{plan.includedVisitsPerPeriod === -1 ? <li>Unlimited included visits</li> : plan.includedVisitsPerPeriod > 0 ? <li>{plan.includedVisitsPerPeriod} included {plan.includedVisitsPerPeriod === 1 ? 'visit' : 'visits'} per period</li> : null}{plan.serviceDiscountPercent > 0 ? <li>{plan.serviceDiscountPercent}% off services</li> : null}{plan.includedVisitsPerPeriod === 0 && plan.serviceDiscountPercent === 0 ? <li>No included visits or discount</li> : null}</ul>
          <p className="mt-3 text-xs text-muted-foreground">{plan.membershipCount ?? 0} existing or past members</p>
          <div className="mt-4 flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={() => { setActionError(''); setEditingPlan(plan); setPlanDialogOpen(true) }}>Edit plan</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => void setPlanActive(plan)}>{plan.active ? 'Deactivate' : 'Activate'}</Button></div>
        </article>)}</div> : null}
      </section>

      <section aria-labelledby="membership-list-heading" className="flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"><div><h2 id="membership-list-heading" className="text-xl font-semibold">Members</h2><p className="mt-1 text-sm text-muted-foreground">Open a member to review payment and benefit history.</p></div><div className="flex flex-col gap-2 sm:flex-row"><div className="relative"><Search className="absolute left-3 top-3 size-4 text-muted-foreground" aria-hidden="true" /><Input aria-label="Search memberships" className="pl-9 sm:w-64" placeholder="Search name or plan" value={memberSearch} onChange={(event) => setMemberSearch(event.target.value)} /></div><select aria-label="Filter members by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as 'ALL' | MembershipStatus)} className="h-10 rounded-md border border-input bg-background px-3 text-sm">{statusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></div></div>
        {isLoading ? <div role="status" className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">Loading membership list…</div> : null}
        {!isLoading && members.length === 0 && !error ? <div className="rounded-xl border border-dashed bg-card p-8 text-center"><Users className="mx-auto size-8 text-muted-foreground" aria-hidden="true" /><h3 className="mt-3 font-semibold">No members yet</h3><p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">Once you have a plan, enroll an existing customer. Their membership appears here after the first payment is recorded.</p><Button className="mt-4" onClick={() => setEnrollOpen(true)} disabled={!settings?.enabled || !data?.featureEnabled || plans.every((plan) => !plan.active)}>Enroll a customer</Button></div> : null}
        {!isLoading && members.length > 0 && filteredMembers.length === 0 ? <div className="rounded-xl border border-dashed bg-card p-8 text-center text-sm text-muted-foreground">No members match this search. Try another name or status.</div> : null}
        {filteredMembers.length > 0 ? <>
          <div className="flex flex-col gap-2 md:hidden">{filteredMembers.map((member) => <button key={member.id} type="button" onClick={() => setSelectedMembershipId(member.id)} className="w-full rounded-xl border bg-card p-4 text-left shadow-sm transition-colors hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-semibold">{member.customerName}</p><p className="text-sm text-muted-foreground">{member.planName}</p></div><StatusBadge status={member.status} /></div><div className="mt-3 grid grid-cols-2 gap-2 text-sm"><span className="text-muted-foreground">Price</span><span className="text-right font-medium">{money(member.planPrice)} / {intervalLabels[member.billingInterval].toLowerCase()}</span><span className="text-muted-foreground">Next renewal</span><span className="text-right">{dateLabel(member.currentPeriodEnd)}</span><span className="text-muted-foreground">Auto-renew</span><span className="text-right">{member.autoRenew ? 'On' : 'Off'}</span>{member.paymentStatus ? <><span className="text-muted-foreground">Payment</span><span className="text-right">{paymentLabels[member.paymentStatus]}</span></> : null}</div></button>)}</div>
          <div className="hidden overflow-x-auto rounded-xl border bg-card md:block"><table className="w-full min-w-[900px] text-left text-sm"><thead className="border-b bg-muted/30 text-xs uppercase tracking-wide text-muted-foreground"><tr><th className="p-3 font-medium">Customer</th><th className="p-3 font-medium">Plan</th><th className="p-3 font-medium">Price</th><th className="p-3 font-medium">Status</th><th className="p-3 font-medium">Next renewal</th><th className="p-3 font-medium">Auto-renew</th><th className="p-3 font-medium">Payment</th></tr></thead><tbody className="divide-y">{filteredMembers.map((member) => <tr key={member.id} tabIndex={0} role="button" onClick={() => setSelectedMembershipId(member.id)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedMembershipId(member.id) } }} className="cursor-pointer hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"><td className="p-3"><p className="font-medium">{member.customerName}</p><p className="text-xs text-muted-foreground">{member.customerEmail || 'No email'}</p></td><td className="p-3">{member.planName}</td><td className="p-3">{money(member.planPrice)} <span className="text-muted-foreground">/ {intervalLabels[member.billingInterval].toLowerCase()}</span></td><td className="p-3"><StatusBadge status={member.status} /></td><td className="p-3">{dateLabel(member.currentPeriodEnd)}</td><td className="p-3">{member.autoRenew ? 'On' : 'Off'}</td><td className="p-3">{member.paymentStatus ? paymentLabels[member.paymentStatus] : 'Not available'}</td></tr>)}</tbody></table></div>
        </> : null}
      </section>

      {planDialogOpen ? <PlanEditorDialog open onOpenChange={setPlanDialogOpen} plan={editingPlan} onSave={savePlan} busy={busy} error={actionError} /> : null}
      {enrollOpen ? <EnrollDialog open onOpenChange={setEnrollOpen} plans={plans} onEnroll={enrollCustomer} busy={busy} error={actionError} /> : null}
      <MembershipDetailDialog membershipId={selectedMembershipId} onOpenChange={(open) => { if (!open) setSelectedMembershipId(null) }} onCanceled={async () => { await Promise.all([mutate(), mutatePlans()]) }} onError={setActionError} busy={busy} setBusy={setBusy} />
      <Dialog open={pendingEnabled !== null} onOpenChange={(open) => { if (!open) setPendingEnabled(null) }}>
        <DialogContent className="sm:max-w-md"><DialogHeader><DialogTitle>{pendingEnabled ? 'Enable memberships?' : 'Turn memberships off?'}</DialogTitle><DialogDescription>{pendingEnabled ? 'Customers can be enrolled in active plans after this setting is saved. Existing terms remain unchanged.' : 'New enrollments will stop. Existing customer agreements, paid periods, and membership history remain in place; this does not cancel memberships.'}</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setPendingEnabled(null)}>Go back</Button><Button disabled={busy} variant={pendingEnabled ? 'default' : 'destructive'} onClick={() => void confirmFeatureSwitch()}>{busy ? 'Saving…' : pendingEnabled ? 'Enable memberships' : 'Turn memberships off'}</Button></DialogFooter></DialogContent>
      </Dialog>
    </div>
  )
}
