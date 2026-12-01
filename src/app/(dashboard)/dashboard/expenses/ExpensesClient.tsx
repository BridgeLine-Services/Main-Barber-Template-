'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS, formatAmountMinor } from '@/lib/expenses'

type Expense = {
  id: string
  version: number
  category: string
  description: string
  amountMinor: number
  currency: string
  expenseDate: string
  locationId: string | null
  vendor: string | null
  paymentMethod: string | null
  referenceNumber: string | null
  notes: string | null
}
type Location = { id: string; label: string; region: string | null; status: string }
type ExpenseList = { enabled: boolean; completeThrough: string | null; coverageComplete: boolean; expenses: Expense[]; totals: Array<{ currency: string; amountMinor: number }>; locations: Location[]; truncated: boolean }
type FormState = Omit<Expense, 'id' | 'version' | 'amountMinor' | 'expenseDate'> & { id?: string; version?: number; amount: string; expenseDate: string }

const emptyForm = (): FormState => ({
  category: 'supplies', description: '', amount: '', currency: 'USD', expenseDate: new Date().toISOString().slice(0, 10),
  locationId: null, vendor: '', paymentMethod: '', referenceNumber: '', notes: '',
})
const fetcher = async (url: string): Promise<ExpenseList> => {
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error('Could not load expenses.')
  return response.json()
}
const money = (minor: number, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / (currency === 'JPY' ? 1 : 100))
const categoryLabel = (value: string) => EXPENSE_CATEGORY_LABELS[value as keyof typeof EXPENSE_CATEGORY_LABELS] ?? value
const categoryKey = (value: string) => EXPENSE_CATEGORIES.find((key) => EXPENSE_CATEGORY_LABELS[key].toLowerCase() === value.trim().toLowerCase()) ?? value.trim()

export function ExpensesClient() {
  const [categoryFilter, setCategoryFilter] = useState('')
  const [locationFilter, setLocationFilter] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [form, setForm] = useState<FormState | null>(null)
  const [coverageDraft, setCoverageDraft] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const query = new URLSearchParams()
  if (categoryFilter) query.set('category', categoryFilter)
  if (locationFilter) query.set('locationId', locationFilter)
  if (from) query.set('from', from)
  if (to) query.set('to', to)
  const endpoint = `/api/dashboard/expenses${query.size ? `?${query.toString()}` : ''}`
  const { data, error: loadError, mutate } = useSWR<ExpenseList>(endpoint, fetcher)

  async function saveSettings(payload: { enabled?: boolean; completeThrough?: string | null }) {
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/dashboard/expenses', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not update expense settings.')
      setCoverageDraft(null)
      await mutate()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update expense settings.') }
    finally { setBusy(false) }
  }

  async function submitExpense(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form) return
    setBusy(true); setError('')
    const payload = {
      category: form.category, description: form.description, amount: form.amount, currency: form.currency,
      expenseDate: form.expenseDate, locationId: form.locationId || null, vendor: form.vendor || null,
      paymentMethod: form.paymentMethod || null, referenceNumber: form.referenceNumber || null, notes: form.notes || null,
    }
    try {
      const response = await fetch(form.id ? `/api/dashboard/expenses/${form.id}` : '/api/dashboard/expenses', {
        method: form.id ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(form.id ? { ...payload, version: form.version } : payload),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Could not save this expense.')
      setForm(null); await mutate()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save this expense.') }
    finally { setBusy(false) }
  }

  async function archiveExpense(expense: Expense) {
    if (!window.confirm(`Archive “${expense.description}”? It will be excluded from totals but kept in the audit history.`)) return
    setError('')
    const response = await fetch(`/api/dashboard/expenses/${expense.id}`, {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: expense.version }),
    })
    const result = await response.json()
    if (!response.ok) setError(result.error ?? 'Could not archive this expense.')
    else await mutate()
  }

  function exportCsv() {
    const link = document.createElement('a')
    link.href = `${endpoint}${endpoint.includes('?') ? '&' : '?'}format=csv`
    link.download = 'business-expenses.csv'
    link.click()
  }

  function editExpense(expense: Expense) {
    setForm({
      id: expense.id, version: expense.version, category: expense.category, description: expense.description,
      amount: formatAmountMinor(expense.amountMinor, expense.currency), currency: expense.currency,
      expenseDate: expense.expenseDate.slice(0, 10), locationId: expense.locationId, vendor: expense.vendor ?? '',
      paymentMethod: expense.paymentMethod ?? '', referenceNumber: expense.referenceNumber ?? '', notes: expense.notes ?? '',
    })
  }

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-6">
      <header>
        <p className="text-sm font-medium uppercase tracking-wider text-[var(--dash-brand)]">Business finances</p>
        <h1 className="mt-2 text-3xl font-bold text-foreground">Expenses</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">Optional tracking for operating costs. Wages and commissions stay in their own reports. Recorded spending is not a complete profit calculation.</p>
      </header>

      {error && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {loadError && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{loadError.message}</p>}

      {!data ? <p className="text-sm text-muted-foreground">Loading expense records…</p> : !data.enabled ? (
        <section className="rounded-xl border border-border bg-[var(--dash-surface)] p-6">
          <h2 className="text-lg font-semibold">Expense tracking is optional</h2>
          <p className="mt-2 text-sm text-muted-foreground">You can keep running your shop without it. Existing revenue, commissions and payroll are not changed. Turn tracking on only when you are ready to record operating expenses.</p>
          <button type="button" disabled={busy} onClick={() => saveSettings({ enabled: true })} className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">Turn on expense tracking</button>
        </section>
      ) : (
        <>
          <section className="rounded-xl border border-border bg-[var(--dash-surface)] p-5" aria-label="Recorded expense totals">
            <h2 className="font-semibold">Recorded expenses in this view</h2>
            <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2 text-lg font-semibold">
              {data.totals.length
                ? data.totals.map(({ currency, amountMinor }) => <p key={currency}>{money(amountMinor, currency)}</p>)
                : data.coverageComplete ? <p>{money(0, 'USD')}</p> : <p className="text-sm font-medium text-muted-foreground">Could not verify whether the total is complete.</p>}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{data.coverageComplete ? 'Coverage was confirmed through the end of this view.' : 'These amounts are recorded so far only; coverage is incomplete and the full total is unknown.'} Recorded expenses are not profit or tax advice.</p>
          </section>

          <section className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="font-semibold">Expense coverage</h2>
                <p className="mt-1 text-sm text-muted-foreground">Mark a date only after checking that all operating expenses through that day are entered. This owner confirmation is used to decide whether reports may show a verified recorded total.</p>
                <p className="mt-1 text-sm text-muted-foreground">{data.completeThrough ? `Marked complete through ${data.completeThrough}.` : 'Coverage has not been confirmed; financial reports will show expenses as incomplete.'}</p>
              </div>
              <label className="flex flex-col gap-1 text-sm">Complete through
                <input aria-label="Expense tracking complete through date" type="date" max={new Date().toISOString().slice(0, 10)} value={coverageDraft ?? data.completeThrough ?? ''} onChange={(event) => setCoverageDraft(event.target.value)} className="rounded-md border border-input bg-background px-3 py-2" />
              </label>
              <button type="button" disabled={busy} onClick={() => void saveSettings({ completeThrough: coverageDraft === null ? data.completeThrough : coverageDraft || null })} className="self-end rounded-lg border border-border px-3 py-2 text-sm disabled:opacity-50">Save coverage</button>
              <button type="button" disabled={busy} onClick={() => saveSettings({ enabled: false })} className="self-end rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground disabled:opacity-50">Turn off tracking</button>
            </div>
          </section>

          <section className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">Expense records</h2>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={!from || !to} onClick={exportCsv} className="rounded-lg border border-border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50">Export CSV</button>
                <button type="button" onClick={() => setForm(emptyForm())} className="rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground">Add expense</button>
              </div>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">CSV export includes every matching record and requires a start and end date within a 400-day range.</p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="flex flex-col gap-1 text-sm">From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className="rounded-md border border-input bg-background px-3 py-2" /></label>
              <label className="flex flex-col gap-1 text-sm">To<input type="date" value={to} onChange={(event) => setTo(event.target.value)} className="rounded-md border border-input bg-background px-3 py-2" /></label>
              <label className="flex flex-col gap-1 text-sm">
                Category
                <input aria-label="Filter by category" list="expense-category-filters" value={categoryFilter ? categoryLabel(categoryFilter) : ''} onChange={(event) => setCategoryFilter(categoryKey(event.target.value))} placeholder="All categories" className="rounded-md border border-input bg-background px-3 py-2" />
                <datalist id="expense-category-filters">{EXPENSE_CATEGORIES.map((item) => <option key={item} value={EXPENSE_CATEGORY_LABELS[item]} />)}</datalist>
              </label>
              <label className="flex flex-col gap-1 text-sm">Location<select aria-label="Filter by location" value={locationFilter} onChange={(event) => setLocationFilter(event.target.value)} className="rounded-md border border-input bg-background px-3 py-2"><option value="">All locations</option>{data.locations.map((location) => <option key={location.id} value={location.id}>{location.label}</option>)}</select></label>
            </div>
            {data.truncated && <p className="mt-3 text-xs text-muted-foreground">Showing the latest 500 records. Narrow the date range to see a smaller period.</p>}
            {data.expenses.length === 0 ? <p className="mt-5 rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">No expenses match this view. Expense tracking is optional; add a record when you are ready.</p> : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                  <thead><tr className="border-b border-border text-muted-foreground"><th scope="col" className="py-2 pr-3">Date</th><th scope="col" className="py-2 pr-3">Description</th><th scope="col" className="py-2 pr-3">Category</th><th scope="col" className="py-2 pr-3">Vendor</th><th scope="col" className="py-2 pr-3">Amount</th><th scope="col" className="py-2">Actions</th></tr></thead>
                  <tbody>{data.expenses.map((expense) => <tr key={expense.id} className="border-b border-border/70"><td className="py-3 pr-3">{expense.expenseDate.slice(0, 10)}</td><td className="py-3 pr-3">{expense.description}</td><td className="py-3 pr-3">{categoryLabel(expense.category)}</td><td className="py-3 pr-3">{expense.vendor || '—'}</td><td className="py-3 pr-3 tabular-nums">{money(expense.amountMinor, expense.currency)}</td><td className="py-3"><div className="flex gap-3"><button type="button" onClick={() => editExpense(expense)} className="underline underline-offset-2">Edit</button><button type="button" onClick={() => void archiveExpense(expense)} className="underline underline-offset-2">Archive</button></div></td></tr>)}</tbody>
                </table>
              </div>
            )}
            <p className="mt-4 text-xs text-muted-foreground">Receipts are not available until private file storage is configured. Never paste a public receipt URL into notes.</p>
          </section>

          {form && <section aria-labelledby="expense-form-title" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
            <h2 id="expense-form-title" className="text-lg font-semibold">{form.id ? 'Edit expense' : 'Add an expense'}</h2>
            <form onSubmit={submitExpense} className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-sm">Description<input required maxLength={160} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className="rounded-md border border-input bg-background px-3 py-2" /></label>
              <label className="flex flex-col gap-1 text-sm">Amount<input required inputMode="decimal" maxLength={20} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} placeholder="0.00" className="rounded-md border border-input bg-background px-3 py-2" /></label>
              <label className="flex flex-col gap-1 text-sm">Currency<select value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value })} className="rounded-md border border-input bg-background px-3 py-2"><option value="USD">USD</option><option value="CAD">CAD</option><option value="GBP">GBP</option><option value="EUR">EUR</option><option value="AUD">AUD</option><option value="NZD">NZD</option><option value="JPY">JPY</option></select></label>
              <label className="flex flex-col gap-1 text-sm">Expense date<input required type="date" value={form.expenseDate} onChange={(event) => setForm({ ...form, expenseDate: event.target.value })} className="rounded-md border border-input bg-background px-3 py-2" /></label>
              <label className="flex flex-col gap-1 text-sm">Category<input required maxLength={48} list="expense-categories" value={categoryLabel(form.category)} onChange={(event) => setForm({ ...form, category: categoryKey(event.target.value) })} placeholder="Choose or enter a category" className="rounded-md border border-input bg-background px-3 py-2" /><datalist id="expense-categories">{EXPENSE_CATEGORIES.map((item) => <option key={item} value={EXPENSE_CATEGORY_LABELS[item]} />)}</datalist></label>
              <label className="flex flex-col gap-1 text-sm">Location<select value={form.locationId ?? ''} onChange={(event) => setForm({ ...form, locationId: event.target.value || null })} className="rounded-md border border-input bg-background px-3 py-2"><option value="">Shop-wide</option>{data.locations.map((location) => <option key={location.id} value={location.id}>{location.label}</option>)}</select></label>
              <label className="flex flex-col gap-1 text-sm">Vendor (optional)<input maxLength={120} value={form.vendor ?? ''} onChange={(event) => setForm({ ...form, vendor: event.target.value })} className="rounded-md border border-input bg-background px-3 py-2" /></label>
              <label className="flex flex-col gap-1 text-sm">Payment method (optional)<input maxLength={40} value={form.paymentMethod ?? ''} onChange={(event) => setForm({ ...form, paymentMethod: event.target.value })} className="rounded-md border border-input bg-background px-3 py-2" /></label>
              <label className="flex flex-col gap-1 text-sm">Reference number (optional)<input maxLength={80} value={form.referenceNumber ?? ''} onChange={(event) => setForm({ ...form, referenceNumber: event.target.value })} className="rounded-md border border-input bg-background px-3 py-2" /></label>
              <label className="flex flex-col gap-1 text-sm sm:col-span-2">Notes (optional)<textarea maxLength={1000} value={form.notes ?? ''} onChange={(event) => setForm({ ...form, notes: event.target.value })} className="min-h-20 rounded-md border border-input bg-background px-3 py-2" /></label>
              <div className="flex gap-2 sm:col-span-2"><button type="submit" disabled={busy} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">{busy ? 'Saving…' : 'Save expense'}</button><button type="button" onClick={() => setForm(null)} className="rounded-lg border border-border px-4 py-2 text-sm">Cancel</button></div>
            </form>
          </section>}
        </>
      )}
    </main>
  )
}
