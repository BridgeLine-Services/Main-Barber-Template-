# Regression evidence

Generated 2026-12-05 05:59:30 UTC by `scripts/regression-evidence.mjs`.

Every line below is a suite that actually ran in this checkout. Summaries use the
suite result when available, or an actionable error line when one is present.
Nothing here is copied from an earlier report.

- Suites run: **192**
- Passed: **126**
- Failed: **66**

## Suites

| Suite | Result | Summary | Time |
| --- | --- | --- | --- |
| `tests/accept-invitation-page.test.ts` | pass | Accept invitation page: 15 passed, 0 failed | 0.3s |
| `tests/acceptance-index.test.ts` | pass | Acceptance index: 31 passed, 0 failed | 0.2s |
| `tests/accessibility-guard.test.ts` | pass | Accessibility guard: 44 passed, 0 failed | 0.2s |
| `tests/alerts.test.ts` | pass | Alerting tests: 23 passed, 0 failed | 0.8s |
| `tests/announcement-channels.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/appearance-reset.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/architecture.test.ts` | pass | Architecture tests passed: external tenant data, booking settings, and deployment values are represented. | 0.9s |
| `tests/audit-log.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.8s |
| `tests/backup-archive.test.ts` | pass | Archive tests: 23 passed, 0 failed | 0.2s |
| `tests/backup-failure-modes.test.ts` | fail (exit 1) | DATABASE_URL is required for the backup failure-mode suite. | 0.3s |
| `tests/backup-offsite.test.ts` | pass | Off-site backup tests: 20 passed, 0 failed | 0.4s |
| `tests/backup-safety.test.ts` | pass | Backup safety tests: 56 passed, 0 failed | 0.4s |
| `tests/barber-links.test.ts` | pass | Barber links: 22 passed, 0 failed | 0.3s |
| `tests/barber-mode.test.ts` | pass | Barber Mode tests: 23 passed, 0 failed | 0.2s |
| `tests/barber-qr.test.ts` | pass | QR codes: 22 passed, 0 failed | 0.3s |
| `tests/barber-share-link.test.ts` | pass | Barber share link: 12 passed, 0 failed | 0.3s |
| `tests/booking-concurrency.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.7s |
| `tests/booking-rules.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.8s |
| `tests/booking.test.ts` | fail (exit 1) | Results: 0 passed, 1 failed | 0.7s |
| `tests/brand-assistant.test.ts` | pass | Brand and identity tests: 92 passed, 0 failed | 0.3s |
| `tests/branding-overrides.test.ts` | pass | Brand inheritance and overrides: 32 passed, 0 failed | 0.2s |
| `tests/business-admin-role.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/business-deactivation.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/calendar-export.test.ts` | pass | Calendar export tests: 76 passed, 0 failed | 0.3s |
| `tests/cancellation-fill.test.ts` | pass | 22 passed, 0 failed | 0.8s |
| `tests/client-configuration.test.ts` | fail (exit 1) | Node.js v24.20.0 | 0.4s |
| `tests/client-distribution.test.ts` | pass | Client distribution: 32 passed, 0 failed | 2.0s |
| `tests/commissions.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/compensation-config.test.ts` | pass | Compensation config: 48 passed, 0 failed | 0.2s |
| `tests/compensation-navigation.test.ts` | pass | Compensation and navigation: 63 passed, 0 failed | 0.3s |
| `tests/coowner-permissions.test.ts` | fail (exit 1) | ✅ label: other roles unchanged | 0.4s |
| `tests/cron-plan.test.ts` | pass | Cron plan and switch: 41 passed, 0 failed | 0.4s |
| `tests/cross-tenant-matrix.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/csp.test.ts` | pass | CSP tests: 25 passed, 0 failed | 0.2s |
| `tests/customer-auth-security.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/customer-data-lifecycle.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.6s |
| `tests/customer-history.test.ts` | pass | 29 passed, 0 failed | 0.3s |
| `tests/customer-password-reset.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/daily-operations.test.ts` | pass | 21 passed, 0 failed | 0.8s |
| `tests/db-url-aliases.test.ts` | pass | ✅ POSTGRES_URL is declared | 0.3s |
| `tests/dependency-monitor.test.ts` | pass | Dependency monitor: 36 passed, 0 failed | 0.2s |
| `tests/dependency-support-status.test.ts` | pass | Dependency support status: 21 passed, 0 failed | 0.2s |
| `tests/deploy-safety.test.ts` | pass | Deployment safety tests: 25 passed, 0 failed | 1.1s |
| `tests/ecommerce.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/email-optout.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/employee-groups.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/env-classification.test.ts` | pass | Environment classification: 34 passed, 0 failed | 0.2s |
| `tests/env-enum-contract.test.ts` | fail (exit 1) | ✅ and still admits customers | 0.3s |
| `tests/env-registry.test.ts` | pass | Environment registry: 54 passed, 0 failed | 0.3s |
| `tests/expenses.test.ts` | pass | Expense tests: 39 passed, 0 failed | 0.5s |
| `tests/factory-launch.test.ts` | pass | Factory launch tests: 10 passed, 0 failed | 0.5s |
| `tests/factory-readiness.test.ts` | pass | Factory readiness tests: 21 passed, 0 failed | 0.4s |
| `tests/failure-simulation.test.ts` | pass | Failure simulation tests: 24 passed, 0 failed | 1.1s |
| `tests/feature-enforcement.test.ts` | fail (exit 1) | PrismaClientInitializationError: | 0.5s |
| `tests/feature-flags.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/file-validation.test.ts` | pass | file-validation: 57 passed, 0 failed | 0.4s |
| `tests/font-url-guard.test.ts` | pass | Results: 14 passed, 0 failed | 0.4s |
| `tests/fonts.test.ts` | fail (exit 1) | [TypeError: fetch failed] { | 0.3s |
| `tests/franchise-agreements.test.ts` | pass | Franchise agreements: 24 passed, 0 failed | 0.3s |
| `tests/franchise-assignment-scope.test.ts` | pass | ℹ duration_ms 50.5193 | 0.4s |
| `tests/franchise-ownership.test.ts` | pass | ℹ duration_ms 58.5603 | 0.4s |
| `tests/gift-cards.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/github-repair-adapter.test.ts` | pass | GitHub repair adapter: 44 passed, 0 failed | 0.3s |
| `tests/growth-dashboard.test.ts` | pass | Growth dashboard: 45 passed, 0 failed | 0.4s |
| `tests/growth-overview.test.ts` | pass | Growth overview: 32 passed, 0 failed | 0.2s |
| `tests/growth-referrals.test.ts` | pass | Growth and referrals: 70 passed, 0 failed | 0.2s |
| `tests/growth-stages.test.ts` | pass | Growth stages: 74 passed, 0 failed | 0.2s |
| `tests/guest-booking-journey.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/health-readiness.test.ts` | fail (exit 1) | Health and readiness tests: 21 passed, 2 failed | 0.4s |
| `tests/home-modules.test.ts` | pass | ✅ All 50 home-modules tests passed | 0.3s |
| `tests/image-roles.test.ts` | pass | 35 passed, 0 failed | 0.2s |
| `tests/image-src-safety.test.ts` | pass | Image src safety: 15 passed, 0 failed | 0.3s |
| `tests/live-advisories.test.ts` | pass | Live advisories: 19 passed, 0 failed | 0.2s |
| `tests/live-updates.test.ts` | pass | Live updates: 16 passed, 0 failed | 0.2s |
| `tests/maintenance-history.test.ts` | pass | Maintenance history: 88 passed, 0 failed | 0.2s |
| `tests/maintenance-window.test.ts` | pass | Maintenance window: 30 passed, 0 failed | 0.2s |
| `tests/marketing-birthdays.test.ts` | pass | Birthday segmentation: 54 passed, 0 failed | 0.4s |
| `tests/marketing-performance.test.ts` | pass | Marketing performance: 23 passed, 0 failed | 0.2s |
| `tests/marketing.test.ts` | pass | Marketing audience tests: 44 passed, 0 failed | 0.4s |
| `tests/media-backup.test.ts` | pass | Media backup tests: 21 passed, 0 failed | 0.9s |
| `tests/membership-management.test.ts` | pass | Membership management checks: 23 passed, 0 failed | 0.2s |
| `tests/memberships-renewals.test.ts` | fail (exit 1) | ✅ with no STRIPE_SECRET_KEY the provider reports unconfigured (fail-closed) | 0.4s |
| `tests/memberships.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/my-numbers.test.ts` | pass | My numbers: 16 passed, 0 failed | 0.4s |
| `tests/notification-resilience.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.7s |
| `tests/oauth-state-signing.test.ts` | pass | OAuth state tests: 9 passed, 0 failed | 0.4s |
| `tests/observability.test.ts` | pass | Observability tests: 6 passed, 0 failed | 3.2s |
| `tests/optional-integrations.test.ts` | pass | Optional integration tests: 22 passed, 0 failed | 0.4s |
| `tests/organization-announcement-inbox.test.ts` | pass | Organization announcement inbox: 126 passed, 0 failed | 0.3s |
| `tests/organization-architecture.test.ts` | pass | Organization architecture: 162 passed, 0 failed | 0.2s |
| `tests/organization-assignment-management.test.ts` | pass | Staff assignments: 66 passed, 0 failed | 0.2s |
| `tests/organization-branding.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/organization-dashboard-data.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/organization-dashboard.test.ts` | pass | Organization dashboard: 72 passed, 0 failed | 0.4s |
| `tests/organization-franchise-overview.test.ts` | pass | Franchise overview: 57 passed, 0 failed | 0.3s |
| `tests/organization-invitations.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/organization-isolation.test.ts` | pass | Organization isolation: 10 passed, 0 failed, 1 skipped | 0.2s |
| `tests/organization-location-management.test.ts` | pass | Location management: 80 passed, 0 failed | 0.2s |
| `tests/organization-people-screen.test.ts` | pass | People and access screen: 63 passed, 0 failed | 0.4s |
| `tests/organization-reopening-and-pricing.test.ts` | pass | Reopening and price approvals: 86 passed, 0 failed | 0.2s |
| `tests/organization-report-scheduling.test.ts` | pass | ℹ duration_ms 52.9603 | 0.6s |
| `tests/organization-service-templates.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/owner-registration-journey.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/owner-registration-mode.test.ts` | pass | owner registration mode checks passed | 0.2s |
| `tests/ownership-transfer.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/payment-tenant-scope.test.ts` | pass | ℹ duration_ms 15.8452 | 0.2s |
| `tests/payment-transitions.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/payments.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/payroll-route-date-validation.test.ts` | pass | Payroll route date validation: 13 passed, 0 failed | 1.1s |
| `tests/payroll.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/plain-language.test.ts` | pass | Results: 3 passed, 0 failed | 0.3s |
| `tests/platform-owner.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/portfolio.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/private-document-storage.test.ts` | pass | Private document storage: 28 passed, 0 failed | 0.3s |
| `tests/pwa-safety.test.ts` | pass | PWA safety: 21 passed, 0 failed | 0.2s |
| `tests/pwa.test.ts` | fail (exit 1) | [TypeError: fetch failed] { | 0.3s |
| `tests/queue.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/rate-limit-ci-mode.test.ts` | pass | rate-limit CI mode checks passed | 0.4s |
| `tests/rate-limit-ip.test.ts` | pass | Rate limit IP tests: 19 passed, 0 failed | 0.6s |
| `tests/rate-limit-outcomes.test.ts` | pass | Rate limit outcome tests: 23 passed, 0 failed | 0.5s |
| `tests/rate-limit-recovery.test.ts` | pass | Rate-limit recovery tests: 22 passed, 0 failed | 0.6s |
| `tests/rate-limit-store-failure.test.ts` | pass | Rate limit store failure tests: 15 passed, 0 failed | 0.5s |
| `tests/rate-limit-store-health.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.6s |
| `tests/referral-attribution-booking.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.7s |
| `tests/referral-issuance.test.ts` | pass | Referral issuance: 22 passed, 0 failed | 0.2s |
| `tests/referral-rewards.test.ts` | pass | Referral rewards: 38 passed, 0 failed | 0.2s |
| `tests/registration-route.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.7s |
| `tests/reliability-dashboard.test.ts` | pass | Reliability dashboard: 71 passed, 0 failed | 0.4s |
| `tests/reliability-program.test.ts` | pass | Reliability program: 104 passed, 0 failed | 0.3s |
| `tests/reliability-proposals.test.ts` | pass | ℹ duration_ms 14.9528 | 0.3s |
| `tests/reliability-report-snapshots.test.ts` | pass | ℹ duration_ms 49.6332 | 0.4s |
| `tests/reliability-sections.test.ts` | pass | Reliability sections: 35 passed, 0 failed | 0.3s |
| `tests/reliability.test.ts` | pass | Reliability tests: 5 passed, 0 failed | 0.3s |
| `tests/repair-executor.test.ts` | pass | Repair executor: 20 passed, 0 failed | 0.3s |
| `tests/restore-drill-evidence.test.ts` | pass | Restore drill evidence: 46 passed, 0 failed | 0.4s |
| `tests/review-invite-copy.test.ts` | pass | Review invite copy: 29 passed, 0 failed | 0.2s |
| `tests/rls-bootstrap-functions.test.ts` | pass | RLS bootstrap functions: 28 passed, 0 failed | 0.3s |
| `tests/rls-context-name.test.ts` | pass | RLS context name: 19 passed, 0 failed | 0.2s |
| `tests/rls-enforcement.test.ts` | fail (exit 3) | 9 checks passed (no database needed) | 0.4s |
| `tests/rls-reconcile-detection.test.ts` | pass | RLS reconcile detection: 22 passed, 0 failed | 0.4s |
| `tests/rls-reconciliation.test.ts` | pass | RLS reconciliation: 251 passed, 0 failed, 1 skipped | 0.4s |
| `tests/rls-staging.test.ts` | fail (exit 1) | PrismaClientInitializationError: error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/role-display.test.ts` | pass | ℹ duration_ms 16.1158 | 0.3s |
| `tests/role-experience.test.ts` | pass | Role experience: 116 passed, 0 failed | 0.8s |
| `tests/role-matrix.test.ts` | fail (exit 1) | Server not reachable at http://localhost:3000. Start it first: npm run build && npm run start | 0.4s |
| `tests/role-permissions.test.ts` | fail (exit 1) | Results: 0 passed, 1 failed | 0.3s |
| `tests/safe-url.test.ts` | pass | Safe URL helpers: 40 passed, 0 failed | 0.2s |
| `tests/security-hardening.test.ts` | pass | security-hardening: 34 passed, 0 failed | 2.2s |
| `tests/security-policy.test.ts` | pass | Security policy tests: 16 passed, 0 failed | 0.2s |
| `tests/security-sweep.test.ts` | pass | Security sweep: 76 passed, 0 failed | 0.8s |
| `tests/seo-health.test.ts` | pass | SEO and homepage guidance tests: 66 passed, 0 failed | 0.3s |
| `tests/session-devices.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/session-revocation.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/session-security.test.ts` | pass | Session security tests: 12 passed, 0 failed | 0.3s |
| `tests/settings-persistence.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/setup-guidance.test.ts` | pass | Setup guidance: 147 passed, 0 failed | 0.2s |
| `tests/shop-ui.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/slow-days.test.ts` | pass | Slow-day recommendations: 77 passed, 0 failed | 0.4s |
| `tests/specialty-match.test.ts` | pass | Specialty + First Available tests: 22 passed, 0 failed | 0.7s |
| `tests/staff-invitations.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/staff-sms-consent.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/stripe-event-claim.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/support-sources.test.ts` | pass | Support sources: 48 passed, 0 failed | 0.2s |
| `tests/system-status.test.ts` | pass | Owner system status tests: 34 passed, 0 failed | 0.3s |
| `tests/template-update-classification.test.ts` | pass | Update classification: 33 passed, 0 failed | 0.2s |
| `tests/template-updates.test.ts` | pass | Template updates: 56 passed, 0 failed | 0.2s |
| `tests/tenant-context-usage.test.ts` | pass | Tenant context: 33 passed, 0 failed | 0.3s |
| `tests/tenant-isolation.test.ts` | pass | Tenant isolation: skipped (no DATABASE_URL). Runs in CI against Postgres. | 0.3s |
| `tests/tenant-key-sync.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/tenant-operations.test.ts` | pass | Tenant operations inventory: 60 passed, 0 failed | 0.5s |
| `tests/tenant-resolver.test.ts` | pass | Tenant resolver: 25 passed, 0 failed | 0.2s |
| `tests/tenant-scoping-guard.test.ts` | pass | Tenant scoping guard: 180 passed, 0 failed across 169 routes | 0.3s |
| `tests/theme-contrast.test.ts` | pass | Brand colour contrast: 25 passed, 0 failed | 0.2s |
| `tests/theme-sanitization.test.ts` | pass | Theme sanitisation tests: 64 passed, 0 failed | 0.2s |
| `tests/time-clock-dashboard-data.test.ts` | pass | Time clock dashboard requests: 11 passed, 0 failed | 0.4s |
| `tests/time-clock.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/timezone-dst.test.ts` | fail (exit 1) | ✅ and still reads back as 1:30 AM in the shop | 0.9s |
| `tests/totp.test.ts` | pass | TOTP conformance tests: 27 passed, 0 failed | 0.3s |
| `tests/trusted-storage-url.test.ts` | pass | Results: 24 passed, 0 failed | 0.2s |
| `tests/twilio-consent.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/two-factor-api.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.5s |
| `tests/two-factor-enrollment.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/two-factor.test.ts` | pass | Two-factor primitive tests: 41 passed, 0 failed | 0.2s |
| `tests/unsubscribe-flow.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.4s |
| `tests/unsubscribe-token.test.ts` | pass | Unsubscribe token tests: 18 passed, 0 failed | 0.3s |
| `tests/utilisation.test.ts` | pass | Utilisation: 29 passed, 0 failed | 0.3s |
| `tests/vercel-env-plan.test.ts` | pass | Vercel env plan: 40 passed, 0 failed | 0.2s |
| `tests/visual-config.test.ts` | fail (exit 1) | ❌ 1 of 78 visual-config tests failed | 0.3s |
| `tests/website-draft-initialization.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/website-navigation.test.ts` | pass | Website navigation: 49 passed, 0 failed | 0.2s |
| `tests/website-publish.test.ts` | fail (exit 1) | error: Environment variable not found: DATABASE_URL. | 0.3s |
| `tests/website-versions.test.ts` | pass | Website version history: 46 passed, 0 failed | 0.2s |

**66 suite(s) did not pass.** Treat the program's regression claim as unproven until these are green.

Note: the Playwright browser specs (70 of them) are gated in CI, not by this script.
This record covers the local suites only; see the latest green Template CI run for the
browser evidence.
