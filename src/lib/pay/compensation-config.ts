/**
 * Validating and normalising a barber's compensation configuration.
 *
 * The four models are already calculated in src/lib/pay/compensation.ts. What was missing
 * was a way for an owner to choose one and set its inputs without sending the payroll engine
 * an incomplete configuration, which it would answer with "could not be worked out".
 *
 * One rule set lives here so the API schema, the route and the barber screen cannot disagree
 * about which fields a model needs. It is deliberately plain-language: every message is shown
 * to an owner who does not know what a nullable column is.
 *
 * Commission rate is not part of this configuration. It comes from the shop's commission
 * settings and per-service rules, which already exist; duplicating it per barber would create
 * a second source of truth for the same number.
 */
import type { CompensationModelName } from './compensation'

export type BoothRentPeriod = 'WEEKLY' | 'MONTHLY'

export interface CompensationConfigInput {
  model?: string | null
  hourlyRate?: number | null
  boothRentAmount?: number | null
  boothRentPeriod?: string | null
}

/** Exactly the columns the Barber model stores, so callers can spread this into a write. */
export interface NormalizedCompensationConfig {
  compensationModel: CompensationModelName
  hourlyRate: number | null
  boothRentAmount: number | null
  boothRentPeriod: BoothRentPeriod | null
}

export type CompensationConfigResult =
  | { ok: true; value: NormalizedCompensationConfig }
  | { ok: false; field: string; message: string }

const MODELS: CompensationModelName[] = ['COMMISSION', 'HOURLY', 'BOOTH_RENTAL', 'HYBRID']
const PERIODS: BoothRentPeriod[] = ['WEEKLY', 'MONTHLY']

/** A shop's own numbers, not an arbitrary float from a request body. */
const MAX_MONEY = 100_000
const MAX_HOURLY = 1_000

function isMoney(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_MONEY
}

/**
 * Turn a submitted configuration into the four columns to store, or explain what is wrong.
 *
 * Fields that the chosen model does not use are cleared rather than kept. A barber who moves
 * from hourly to booth rental must not keep a stale hourly rate that payroll would silently
 * prefer, which is exactly what the HYBRID branch of calculatePay() does when both are set.
 */
export function normalizeCompensationConfig(input: CompensationConfigInput): CompensationConfigResult {
  const model = String(input.model ?? 'COMMISSION').trim().toUpperCase() as CompensationModelName
  if (!MODELS.includes(model)) {
    return {
      ok: false,
      field: 'compensationModel',
      message: 'Choose how this barber is paid: commission, hourly, booth rental, or a mix of two.',
    }
  }

  const hourlyRate = input.hourlyRate ?? null
  const boothRentAmount = input.boothRentAmount ?? null
  const period = input.boothRentPeriod ? (String(input.boothRentPeriod).trim().toUpperCase() as BoothRentPeriod) : null

  if (hourlyRate !== null && !isMoney(hourlyRate)) {
    return { ok: false, field: 'hourlyRate', message: 'Enter the hourly rate as a number of dollars, for example 18.50.' }
  }
  if (boothRentAmount !== null && !isMoney(boothRentAmount)) {
    return { ok: false, field: 'boothRentAmount', message: 'Enter the booth rent as a number of dollars, for example 250.' }
  }
  if (period !== null && !PERIODS.includes(period)) {
    return { ok: false, field: 'boothRentPeriod', message: 'Choose whether rent is paid weekly or monthly.' }
  }

  if (model === 'COMMISSION') {
    // Paid from the commission ledger and the shop's commission settings, which already exist.
    return {
      ok: true,
      value: { compensationModel: model, hourlyRate: null, boothRentAmount: null, boothRentPeriod: null },
    }
  }

  if (model === 'HOURLY') {
    if (hourlyRate === null) {
      return { ok: false, field: 'hourlyRate', message: 'An hourly barber needs an hourly rate.' }
    }
    if (hourlyRate <= 0) {
      return { ok: false, field: 'hourlyRate', message: 'The hourly rate must be more than zero.' }
    }
    if (hourlyRate > MAX_HOURLY) {
      return { ok: false, field: 'hourlyRate', message: `The hourly rate looks too high. Enter an amount under ${MAX_HOURLY}.` }
    }
    return {
      ok: true,
      value: { compensationModel: model, hourlyRate, boothRentAmount: null, boothRentPeriod: null },
    }
  }

  if (model === 'BOOTH_RENTAL') {
    if (boothRentAmount === null) {
      return { ok: false, field: 'boothRentAmount', message: 'A booth rental needs a rent amount.' }
    }
    if (boothRentAmount <= 0) {
      return { ok: false, field: 'boothRentAmount', message: 'The rent must be more than zero.' }
    }
    return {
      ok: true,
      value: {
        compensationModel: model,
        hourlyRate: null,
        boothRentAmount,
        // Unset means weekly, which is what the payroll engine already assumes.
        boothRentPeriod: period ?? 'WEEKLY',
      },
    }
  }

  // HYBRID: a base plus commission. Exactly one base, because calculatePay() prefers the
  // hourly rate whenever both are set, which would quietly ignore a rent the owner entered.
  const hasHourly = hourlyRate !== null && hourlyRate > 0
  const hasRent = boothRentAmount !== null && boothRentAmount > 0
  if (!hasHourly && !hasRent) {
    return {
      ok: false,
      field: 'hourlyRate',
      message: 'A mixed model needs either an hourly rate or a booth rent as its base, plus commission.',
    }
  }
  if (hasHourly && hasRent) {
    return {
      ok: false,
      field: 'boothRentAmount',
      message: 'Choose one base for a mixed model: either an hourly rate or a booth rent, not both.',
    }
  }
  return {
    ok: true,
    value: {
      compensationModel: model,
      hourlyRate: hasHourly ? hourlyRate : null,
      boothRentAmount: hasRent ? boothRentAmount : null,
      boothRentPeriod: hasRent ? (period ?? 'WEEKLY') : null,
    },
  }
}

/** The configuration a barber currently has, in the shape normalizeCompensationConfig() takes. */
export function describeCompensation(barber: {
  compensationModel?: string | null
  hourlyRate?: number | null
  boothRentAmount?: number | null
  boothRentPeriod?: string | null
}): NormalizedCompensationConfig {
  const result = normalizeCompensationConfig({
    model: barber.compensationModel ?? 'COMMISSION',
    hourlyRate: barber.hourlyRate ?? null,
    boothRentAmount: barber.boothRentAmount ?? null,
    boothRentPeriod: barber.boothRentPeriod ?? null,
  })
  // A stored configuration that no longer validates is reported as commission rather than
  // guessed at, and the screen shows the reason separately.
  return result.ok
    ? result.value
    : { compensationModel: 'COMMISSION', hourlyRate: null, boothRentAmount: null, boothRentPeriod: null }
}

/** One plain sentence an owner can read, for the chosen model. */
export function compensationSummary(config: NormalizedCompensationConfig): string {
  const money = (value: number) => `$${value.toFixed(2)}`
  switch (config.compensationModel) {
    case 'HOURLY':
      return `Paid ${money(config.hourlyRate ?? 0)} for every hour worked, using the hours approved on the time clock.`
    case 'BOOTH_RENTAL':
      return `Keeps the service revenue and pays ${money(config.boothRentAmount ?? 0)} rent ${(config.boothRentPeriod ?? 'WEEKLY').toLowerCase()}. If revenue is lower than the rent, the difference is owed to the shop.`
    case 'HYBRID':
      return config.hourlyRate !== null
        ? `Paid ${money(config.hourlyRate)} per hour plus commission.`
        : `Pays ${money(config.boothRentAmount ?? 0)} rent ${(config.boothRentPeriod ?? 'WEEKLY').toLowerCase()} and also earns commission.`
    case 'COMMISSION':
    default:
      return 'Paid commission on the services they perform, using the shop commission settings.'
  }
}
