# TypeScript strictness: measured, not asserted

> **Progress log with dated measurements.** The most recent section is dated
> 2026-11-30; it is not a fresh measurement of every claim below. The staged
> typecheck passed in the 2026-12-04 baseline. See
> [`CURRENT-STATUS.md`](CURRENT-STATUS.md) for the current installed TypeScript
> version and check results.

`strict` is still `false`. That is a fact, not a plan. What follows is measured on this
repository at the commit that added this file, so the gap is a number rather than an opinion.

## The measurement

Each flag was turned on alone with `npx tsc --noEmit --<flag>` and the `error TS` lines counted.

| Flag | Errors if enabled today | Decision |
| --- | --- | --- |
| `strictNullChecks` | 384 | Deferred. The largest and most valuable one; see the order below. |
| `noImplicitAny` | 228 | Deferred. |
| `useUnknownInCatchVariables` | 89 | Deferred. |
| `strictFunctionTypes` | 0 | Already enabled. |
| `noImplicitOverride` | 0 | **Enabled.** |
| `noFallthroughCasesInSwitch` | 0 | **Enabled.** |
| `noUncheckedIndexedAccess` | 0 | **Enabled.** |

The three newly enabled flags cost nothing today and prevent whole classes of bug
(`noUncheckedIndexedAccess` alone stops an array read returning `undefined` silently,
`noFallthroughCasesInSwitch` stops a missing `break`, `noImplicitOverride` stops a method
that silently stops overriding).

## The order for the rest

1. `useUnknownInCatchVariables` (89) in `src/lib/**` first. Every one of those is a catch
   block that assumes an error shape; the fix is the `toErrorMessage` helper that already
   exists, so the work is mechanical and the reward is that a thrown string stops being
   silently trusted.
2. `noImplicitAny` (228) in `src/lib/**`, then in route handlers. Most are callback
   parameters in `.map`/`.filter` chains.
3. `strictNullChecks` (384) last, because it is the one that changes behaviour at runtime if
   the fix is wrong. Do it per directory, starting with `src/lib`, with the full suite run
   after each directory.

Enabling `strict: true` in one commit would need a 700-line diff with no test proving it is
correct. Doing it in that order keeps every step reviewable and reversible.

## What is not claimed

`strict` remains `false`. No file in this repository is described as strict-safe beyond the
four flags above. Section 16 of the brief is therefore **partly done**, and this document is
the honest measure of how far.

## A strict gate that already runs

`tsconfig.strict.json` compiles the highest-risk modules with `strict: true`, and
`npm run typecheck` now runs it after the normal check, so the gate is enforced rather than
aspirational. It covers the tenant helper, the cron switch, the website version and
navigation rules, the brand contrast audit, and birthday segmentation: code that decides
who can see what and what a customer is told.

Two real defects surfaced the moment it was switched on, both null-handling mistakes that
the loose configuration had been hiding (a parsed month name that could be `undefined`, and
a removed navigation item that could be `undefined`). Both are fixed properly, not cast away.

Growing the gate is deliberate: add a module to `include`, run `npm run typecheck:strict`,
fix what it finds, keep it green.

## Next tranche, measured

Adding `src/lib/organization/**` and `src/lib/payments/**` to the gate produces 35 errors,
which is close enough to attempt rather than defer. Nine of them were a single real defect
in `src/lib/gift-cards.ts`: `activateGiftCardForPayment` assigned its result inside a
`$transaction` callback, and a value written by a closure is invisible to the type checker,
so `activated` stayed narrowed to `null` and every field read behind it was unchecked. The
transaction now returns the value instead, and those nine errors are gone.

What remains is 26 errors in six files, all the same shape: a value read by index or a
lookup that may be missing, then used where a value is required
(`location-service.ts` 8, `platform-reliability/support-sources.ts` 9,
`organization/franchise-view.ts` 4, plus one each in `twilio.ts`,
`organization/scheduled-report.ts`, `organization/resolve.ts` and
`organization/report-delivery.ts`). The gate stays at nine modules until those are handled
one file at a time; turning it on and ignoring 26 errors would be worse than leaving it off.

## Current verified gate (2026-11-26)

The current `tsconfig.strict.json` adds `src/lib/organization/announcement-inbox.ts` to the
staged gate, extending strict checking to announcement audience resolution and inbox
visibility without changing the repository-wide compiler settings. The normal type check
and the strict staged check both pass with this addition (`npm run typecheck`, exit 0).
The organization and payments directories are still not claimed as fully strict; the
historical 26-error measurement above remains the reason to expand them incrementally.

## Gate expanded to organization, payments and pay (2026-11-29)

The measured tranche above was taken. `src/lib/organization/**`, `src/lib/payments/**` and
`src/lib/pay/**` are now inside `tsconfig.strict.json`, and the 25 errors it exposed were
fixed rather than suppressed:

- `platform-reliability/support-sources.ts` (9): the three lookup tables were typed
  `Record<string, string>`, which made every known key optional and every unknown key
  acceptable. They are now their own literal types with `satisfies` for shape checking, so a
  known key is a known value. The status sentence lookup goes through one helper that answers
  an unknown status with the "could not check" sentence, never with a healthy one.
- `organization/location-service.ts` (8): every refusal built its message from `reasons[0]`
  with no fallback, so a missing reason would have sent the word "undefined" to an owner.
  One `firstReason(reasons, fallback)` helper now supplies a plain sentence instead.
- `organization/franchise-view.ts` (4): an empty template list threw inside `reduce`, and the
  "from" price was formatted from a value that might not exist. The seed is explicit and the
  price is only claimed when there is one.
- `organization/invitation-delivery.ts` and `report-delivery.ts` (2): a missing retry-delay
  entry produced an invalid retry date; the schedule's final value is used instead.
- `organization/scheduled-report.ts` (1): the notification recipient is guaranteed non-empty
  by the guard above it, and the type now says so.
- `twilio.ts` (1): a thrown value is narrowed with `instanceof Error` before its message is
  read.

Not claimed: the repository-wide `strict` setting is still off, and `src/app/**` and most
components remain outside the gate. Those are the next tranche, and they are measured before
being added, as this one was.

## Section 6–10 verification (2026-11-30)

The staged gate still covers `src/lib/organization/**`, `src/lib/payments/**`, and
`src/lib/pay/**`. The new employee-group and announcement-channel code is inside that gate;
`npm run typecheck` passed both the normal and strict checks after these additions. No global
compiler setting or suppression was added. The announcement snapshot guard also fails closed
for an empty recipient list, and the delivery queue runs after the in-app announcement
transaction so a queue failure cannot roll back the inbox post.
