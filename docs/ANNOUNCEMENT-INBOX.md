# The organization announcement inbox

Updated 2026-11-30. This documents the organization announcement inbox, employee groups, recipient review, and queued delivery. Email uses the existing notification worker; SMS remains disabled by default and requires a current, shop-specific staff opt-in when enabled.

## What a person sees

`/dashboard/organization/announcements` shows every announcement that was delivered to an
open location the signed-in person may act on, newest first. Each one shows its title, its
message, who sent it, the date it was sent, and the audience in plain words ("Region: West",
"Downtown and 1 more", "Every open location"). New announcements carry a `New` badge until
that person marks them read.

The page is the same for every role that holds `announcements.read`. Barbers see it; a
customer role does not, and a person with no organization is told so in a sentence rather
than shown an error.

## How an audience becomes a delivery

1. The sender selects everyone, regions, specific locations, or a saved employee group.
2. `planDelivery` resolves the audience only within the sender's server-resolved locations.
   Groups are looked up by organization and rechecked for active membership and current
   open-location assignments; no recipient list from the browser is accepted.
3. Before publishing, the server returns in-app, email, and SMS counts plus plain-language
   exclusions. SMS is off by default. Confirmation re-resolves the audience; a changed
   recipient set returns an updated preview and requires another confirmation.
4. `resolvedBusinessIds` and `recipientUserIds` snapshot delivery scope at send time. Later
   group changes cannot rewrite who the announcement targeted. Repeated confirmation uses
   a unique idempotency key.
5. The announcement, recipient snapshot, and audit record commit before outbound notifications
   are queued. A queue failure is returned as a warning and does not undo in-app publication.
   Email and SMS are only reported as queued; the existing worker records SENT only after
   provider acceptance. At send time it rechecks active membership, current location assignment,
   and the recipient address; SMS also rechecks the shop-specific consent and recorded phone.
   Provider exceptions use bounded exponential backoff (four attempts maximum). A stale
   in-progress announcement is marked for review rather than automatically resent, because the
   provider may have accepted it before the worker stopped.

## Read status

One row per person per announcement in `OrganizationAnnouncementRead`, unique on
`(announcementId, userId)`. The receipt is always written for the session user, the
announcement lookup is scoped to the organization resolved from the session, and a row
addressed to locations the reader is not part of is refused. An announcement from another
organization answers 404 rather than 403, so its existence is not confirmed.

A failed read of receipts shows announcements as new instead of claiming they were seen.
Group announcements are visible only to users in the saved send-time recipient snapshot.

## Employee groups and migrations

`OrganizationEmployeeGroup` and `OrganizationEmployeeGroupMember` are additive,
organization-scoped tables. Group names are unique within an organization; memberships
are unique per group and employee. Managers create, edit, deactivate, and reactivate groups
through session-scoped routes. Adding a member requires active organization membership and a
current assignment to an open location the manager may access. Suspended or unassigned
members stay visible for cleanup but are excluded from new sends.

Migration `20261130120000_organization_employee_groups_and_announcement_snapshots` adds
those two tables plus `OrganizationAnnouncement.recipientUserIds` and `idempotencyKey`.
Migration `20261130140000_announcement_staff_delivery_safety` adds an optional staff-user link
to queued notification records so the worker can revalidate recipients at send time; deleting a
staff account clears only that link, not the delivery history. Both migrations preserve existing
announcements and read receipts. Migration status still
must be verified independently in each environment; this workspace has no usable
`DATABASE_URL`, so no applied/pending state is claimed. Production RLS is not enabled here.

## Tests

`tests/organization-announcement-inbox.test.ts` covers group audience resolution and
snapshot visibility, closed locations, wrong-organization access, unread scoping,
confirmation and accessibility guards without a database. `tests/employee-groups.test.ts`
and `tests/announcement-channels.test.ts` cover persisted membership, isolation, active
assignments, exclusions, consent, and queue idempotency; they require a configured disposable
test database.

## Current boundaries and decisions

- In-app announcements remain the inbox source of truth. Email and SMS use the existing
  notification worker. SMS stays off when no provider is configured or no selected shop
  enables the channel; when enabled, current shop-specific employee consent is still required.
- The sidebar unread count scopes location audiences to the viewer's accessible locations
  and group audiences to the saved recipient snapshot. Database errors suppress the badge
  rather than displaying a false zero.
- Existing legacy group records remain readable as saved location sets. New group sends use
  the new employee-group membership model and immutable recipient snapshots.
- Migration application status remains unverified here. Check each configured database with
  `prisma migrate status`; do not infer it from the migration directory or run a production
  migration without the required approval.
- Scheduled aggregate corporate reporting is documented separately in
  `docs/ORGANIZATION-REPORTING.md`.
