import { z } from 'zod'

export const EXPENSE_CATEGORIES = [
  'rent',
  'utilities',
  'supplies',
  'equipment',
  'maintenance',
  'marketing',
  'insurance',
  'software',
  'professional_services',
  'payroll_operations',
  'taxes_and_fees',
  'other',
] as const

export const EXPENSE_CATEGORY_LABELS: Record<(typeof EXPENSE_CATEGORIES)[number], string> = {
  rent: 'Rent',
  utilities: 'Utilities',
  supplies: 'Supplies',
  equipment: 'Equipment',
  maintenance: 'Maintenance',
  marketing: 'Marketing',
  insurance: 'Insurance',
  software: 'Software',
  professional_services: 'Professional services',
  payroll_operations: 'Payroll operating costs',
  taxes_and_fees: 'Taxes and fees',
  other: 'Other',
}

const MINOR_UNITS: Record<string, number> = {
  USD: 2, CAD: 2, GBP: 2, EUR: 2, AUD: 2, NZD: 2, JPY: 0,
}
const UNSUPPORTED_LEDGER_CATEGORIES = new Set(['commissions', 'commission', 'wages', 'payroll', 'payroll_wages'])

export function parseDateOnly(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null
}

export function parseAmountMinor(value: string, currency: string): number | null {
  const code = currency.toUpperCase()
  const digits = MINOR_UNITS[code]
  if (digits === undefined) return null
  const pattern = digits === 0 ? /^(?:0|[1-9]\d*)$/ : new RegExp(`^(?:0|[1-9]\\d*)(?:\\.\\d{1,${digits}})?$`)
  if (!pattern.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const minor = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0'))
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null
}

export function formatAmountMinor(amountMinor: number, currency: string): string {
  const digits = MINOR_UNITS[currency] ?? 2
  const whole = Math.floor(amountMinor / 10 ** digits)
  const fraction = digits === 0 ? '' : `.${String(amountMinor % 10 ** digits).padStart(digits, '0')}`
  return `${whole}${fraction}`
}

export function confirmedExpenseTotal(
  settings: { enabled: boolean; completeThrough: Date | null } | null,
  rows: Array<{ amountMinor: number; currency: string }> | null,
  through: Date,
): number | null {
  if (!settings?.enabled || !settings.completeThrough || settings.completeThrough < through || !rows) return null
  if (rows.some((row) => row.currency !== 'USD')) return null
  const total = rows.reduce((sum, row) => sum + row.amountMinor, 0)
  return Number.isSafeInteger(total) ? total : null
}

const dateOnly = z.string().refine((value) => parseDateOnly(value) !== null, 'Enter a real calendar date')
const category = z.string().trim().min(1).max(48).regex(/^[\p{L}\p{N} _&-]+$/u)

export const expenseInputSchema = z.object({
  category,
  description: z.string().trim().min(1).max(160),
  amount: z.string().trim().max(20),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  expenseDate: dateOnly,
  locationId: z.string().trim().min(1).max(64).nullable().optional(),
  vendor: z.string().trim().max(120).nullable().optional(),
  paymentMethod: z.string().trim().max(40).nullable().optional(),
  referenceNumber: z.string().trim().max(80).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
}).strict().superRefine((input, context) => {
  const amountMinor = parseAmountMinor(input.amount, input.currency)
  if (amountMinor === null) {
    context.addIssue({ code: 'custom', path: ['amount'], message: 'Enter a positive amount using a supported currency and its decimal places.' })
  }
  const normalizedCategory = input.category.toLowerCase().replace(/[ -]/g, '_')
  const compensationCategory = /commission|wages?|salar(?:y|ies)/.test(normalizedCategory) || UNSUPPORTED_LEDGER_CATEGORIES.has(normalizedCategory)
  if (compensationCategory) {
    context.addIssue({ code: 'custom', path: ['category'], message: 'Wages and commissions are tracked separately and cannot be recorded as operating expenses.' })
  }
})

export type ExpenseInput = z.infer<typeof expenseInputSchema>

export function escapeCsvCell(value: string | number | null | undefined): string {
  const text = value == null ? '' : String(value)
  const safe = /^[\s]*[=+@-]/.test(text) ? `'${text}` : text
  return `"${safe.replace(/"/g, '""')}"`
}

export function expensesToCsv(rows: Array<{
  expenseDate: Date
  category: string
  description: string
  amountMinor: number
  currency: string
  vendor: string | null
  paymentMethod: string | null
  referenceNumber: string | null
}>) {
  const header = ['Date', 'Category', 'Description', 'Amount', 'Currency', 'Vendor', 'Payment method', 'Reference']
  const lines = rows.map((row) => [
    row.expenseDate.toISOString().slice(0, 10), row.category, row.description,
    formatAmountMinor(row.amountMinor, row.currency), row.currency, row.vendor,
    row.paymentMethod, row.referenceNumber,
  ].map(escapeCsvCell).join(','))
  return [header.map(escapeCsvCell).join(','), ...lines].join('\r\n')
}
