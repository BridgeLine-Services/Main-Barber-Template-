/**
 * Compensation configuration: the rule set an owner's choice has to satisfy.
 *
 * The payroll engine already knew how to calculate all four models. What it could not do was
 * refuse a configuration it could not calculate, so a half-filled model reached the report as
 * "could not be worked out". These assertions pin the refusal, and pin that switching model
 * clears the fields the new model does not use, because a stale hourly rate silently wins
 * inside the hybrid branch.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  compensationSummary,
  describeCompensation,
  normalizeCompensationConfig,
} from '../src/lib/pay/compensation-config'

let passed = 0
const failures: string[] = []
const ok = (name: string, condition: boolean, detail = '') => {
  if (condition) { passed++; console.log(`  PASS ${name}`) }
  else { failures.push(name); console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`) }
}

// --- commission ------------------------------------------------------------
const commission = normalizeCompensationConfig({ model: 'COMMISSION' })
ok('commission needs no extra fields', commission.ok)
ok(
  'commission clears any rate left over from another model',
  commission.ok && commission.value.hourlyRate === null && commission.value.boothRentAmount === null,
)
ok(
  'a missing model defaults to commission, which is what the database defaults to',
  (() => {
    const result = normalizeCompensationConfig({})
    return result.ok && result.value.compensationModel === 'COMMISSION'
  })(),
)
ok('an unrecognised model is refused with a plain choice', (() => {
  const result = normalizeCompensationConfig({ model: 'SALARY' })
  return result.ok === false && /commission, hourly, booth rental, or a mix/i.test(result.message)
})())

// --- hourly ----------------------------------------------------------------
const hourly = normalizeCompensationConfig({ model: 'HOURLY', hourlyRate: 18.5 })
ok('hourly stores its rate', hourly.ok && hourly.value.hourlyRate === 18.5)
ok('hourly clears booth rent', hourly.ok && hourly.value.boothRentAmount === null)
ok('hourly without a rate is refused', (() => {
  const result = normalizeCompensationConfig({ model: 'HOURLY' })
  return result.ok === false && result.field === 'hourlyRate'
})())
ok('a zero rate is refused', (() => {
  const result = normalizeCompensationConfig({ model: 'HOURLY', hourlyRate: 0 })
  return result.ok === false && /more than zero/i.test(result.message)
})())
ok('an absurd rate is refused', (() => {
  const result = normalizeCompensationConfig({ model: 'HOURLY', hourlyRate: 5000 })
  return result.ok === false && /too high/i.test(result.message)
})())
ok('a negative rate is refused', (() => {
  const result = normalizeCompensationConfig({ model: 'HOURLY', hourlyRate: -10 })
  return result.ok === false
})())
ok('a non-numeric rate is refused', (() => {
  const result = normalizeCompensationConfig({ model: 'HOURLY', hourlyRate: Number.NaN })
  return result.ok === false
})())

// --- booth rental ----------------------------------------------------------
const rent = normalizeCompensationConfig({ model: 'BOOTH_RENTAL', boothRentAmount: 250 })
ok('booth rental stores its amount', rent.ok && rent.value.boothRentAmount === 250)
ok('an unset rent period is weekly, as payroll already assumes', rent.ok && rent.value.boothRentPeriod === 'WEEKLY')
ok('booth rental clears any hourly rate', rent.ok && rent.value.hourlyRate === null)
const monthly = normalizeCompensationConfig({ model: 'BOOTH_RENTAL', boothRentAmount: 900, boothRentPeriod: 'MONTHLY' })
ok('a monthly period is kept', monthly.ok && monthly.value.boothRentPeriod === 'MONTHLY')
ok('booth rental without an amount is refused', (() => {
  const result = normalizeCompensationConfig({ model: 'BOOTH_RENTAL' })
  return result.ok === false && result.field === 'boothRentAmount'
})())
ok('an invented rent period is refused', (() => {
  const result = normalizeCompensationConfig({ model: 'BOOTH_RENTAL', boothRentAmount: 100, boothRentPeriod: 'DAILY' })
  return result.ok === false && /weekly or monthly/i.test(result.message)
})())

// --- hybrid ----------------------------------------------------------------
const hybridHourly = normalizeCompensationConfig({ model: 'HYBRID', hourlyRate: 12 })
ok('hybrid on an hourly base is accepted', hybridHourly.ok && hybridHourly.value.hourlyRate === 12)
const hybridRent = normalizeCompensationConfig({ model: 'HYBRID', boothRentAmount: 200, boothRentPeriod: 'MONTHLY' })
ok('hybrid on a rent base is accepted', hybridRent.ok && hybridRent.value.boothRentAmount === 200)
ok('hybrid with no base is refused', (() => {
  const result = normalizeCompensationConfig({ model: 'HYBRID' })
  return result.ok === false && /either an hourly rate or a booth rent/i.test(result.message)
})())
ok('hybrid with both bases is refused rather than silently preferring one', (() => {
  const result = normalizeCompensationConfig({ model: 'HYBRID', hourlyRate: 12, boothRentAmount: 200 })
  return result.ok === false && /not both/i.test(result.message)
})())

// --- switching model -------------------------------------------------------
const switched = normalizeCompensationConfig({
  model: 'BOOTH_RENTAL',
  boothRentAmount: 300,
  hourlyRate: 20, // left in the form from the previous model
})
ok(
  'switching to booth rental drops the old hourly rate instead of keeping a value payroll would prefer',
  switched.ok && switched.value.hourlyRate === null && switched.value.boothRentAmount === 300,
)

// --- reading back a stored configuration -----------------------------------
ok('a stored hourly barber reads back as hourly', describeCompensation({ compensationModel: 'HOURLY', hourlyRate: 15 }).compensationModel === 'HOURLY')
ok(
  'a stored configuration that no longer validates is reported as commission, not guessed',
  describeCompensation({ compensationModel: 'HYBRID' }).compensationModel === 'COMMISSION',
)

// --- the sentence an owner reads -------------------------------------------
ok('the hourly summary explains that approved hours are used', /approved on the time clock/i.test(compensationSummary(hourly.ok ? hourly.value : describeCompensation({}))))
ok('the rent summary says the difference is owed when revenue is lower', /owed to the shop/i.test(compensationSummary(rent.ok ? rent.value : describeCompensation({}))))
ok('the commission summary points at the shop settings', /shop commission settings/i.test(compensationSummary(describeCompensation({}))))
ok('no summary shows a raw database value', !/_[A-Z]|BOOTH_RENTAL|HYBRID/.test(compensationSummary(rent.ok ? rent.value : describeCompensation({}))))

// --- the routes that write it ----------------------------------------------
const root = join(__dirname, '..')
const createRoute = readFileSync(join(root, 'src/app/api/dashboard/barbers/route.ts'), 'utf8')
const updateRoute = readFileSync(join(root, 'src/app/api/dashboard/barbers/[id]/route.ts'), 'utf8')

ok('creating a barber with pay settings is owner only', /session\.user\?\.role !== 'OWNER'/.test(createRoute))
ok('editing a barber with pay settings is owner only', /session\.user\?\.role !== 'OWNER'/.test(updateRoute))
ok('the create route validates the set through the shared rule set', /normalizeCompensationConfig\(/.test(createRoute))
ok('the update route validates the set through the shared rule set', /normalizeCompensationConfig\(/.test(updateRoute))
ok('the create route stores the normalised columns', /\.\.\.compensation\.value/.test(createRoute))
ok('the update route stores the normalised columns', /compensation\?\.ok \? compensation\.value : \{\}/.test(updateRoute))
ok(
  'an edit that carries no pay fields leaves the existing configuration alone',
  /compensationProvided/.test(updateRoute) && /existing\.compensationModel/.test(updateRoute),
)
ok(
  'the update route looks the barber up inside the session business before writing',
  /findFirst\(\{ where: \{ id: params\.id, businessId \} \}\)/.test(updateRoute),
)

// --- the screen ------------------------------------------------------------
// The rule set and the API are useless if an owner cannot reach them, so the form itself
// is pinned: all four models offered, only the fields a model needs shown, and every
// control labelled for a screen reader.
const form = readFileSync(join(root, 'src/components/dashboard/BarberForm.tsx'), 'utf8')
for (const model of ['COMMISSION', 'HOURLY', 'BOOTH_RENTAL', 'HYBRID']) {
  ok(`the barber form offers the ${model} model`, form.includes(`value="${model}"`))
}
ok('the form explains what each model means in plain words',
  /decides what payroll works out/.test(form) && /percent of|percentage/.test(form) && /rent for the chair/.test(form))
ok('hourly and hybrid are the only models that ask for an hourly rate',
  /compensationModel === 'HOURLY' \|\| compensationModel === 'HYBRID'\) && \(/.test(form))
ok('booth rental and hybrid are the only models that ask for rent',
  /compensationModel === 'BOOTH_RENTAL' \|\| compensationModel === 'HYBRID'\) && \(/.test(form))
ok('each control has a label tied to its field',
  /htmlFor="compensation-model"/.test(form) && /id="compensation-model"/.test(form) &&
  /htmlFor="hourly-rate"/.test(form) && /id="hourly-rate"/.test(form) &&
  /htmlFor="booth-rent"/.test(form) && /id="booth-rent"/.test(form))
ok('the select is described by the sentence that explains it',
  /aria-describedby="compensation-model-help"/.test(form) && /id="compensation-model-help"/.test(form))
ok('saving sends the pay fields with the rest of the barber',
  (form.match(/\.\.\.compensationPayload/g) ?? []).length === 2)
ok('fields the chosen model does not use are cleared, not carried',
  /boothRentPeriod:\s*\n?\s*compensationModel === 'BOOTH_RENTAL' \|\| compensationModel === 'HYBRID' \? boothRentPeriod : null/.test(form))
ok('an unrecognised stored model falls back to commission rather than guessing',
  /barber\?\.compensationModel === 'HOURLY' \|\|/.test(form) && /: 'COMMISSION',/.test(form))

if (failures.length > 0) {
  console.error(`\nCompensation config: ${passed} passed, ${failures.length} failed`)
  for (const failure of failures) console.error('  FAIL ' + failure)
  process.exit(1)
}
console.log(`Compensation config: ${passed} passed, 0 failed`)
