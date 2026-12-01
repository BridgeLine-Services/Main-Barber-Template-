-- ═══════════════════════════════════════════════════════════════════════
-- PRODUCTION ROW-LEVEL SECURITY TEMPLATE (Requirement 9, defense-in-depth)
-- ═══════════════════════════════════════════════════════════════════════
-- THIS FILE IS NOT A PRISMA MIGRATION. Do not move it into
-- prisma/migrations/ — the template app (Prisma + pooled shared role)
-- does not set per-request session variables, so `FORCE ROW LEVEL
-- SECURITY` applied blindly WOULD BREAK EVERY QUERY. See
-- docs/TENANT-ISOLATION.md §"Database-level RLS".
--
-- REPRODUCIBLE APPLICATION (Master Task Part 2):
--   DATABASE_ADMIN_URL=<owner-role connection URL> npm run db:apply-rls
--   npm run db:rls-status          (verification report; --enforce = fail)
--
-- It is a ready-to-run script for the DBA of a production deployment
-- where the runtime uses a SEPARATE, NON-OWNER database role and sets
-- `app.current_business_id` per request/transaction (e.g. via a transactional
-- proxy such as PgBouncer in session mode, Prisma $transaction with
-- SET LOCAL, or a per-request connection in the service layer).
--
-- WHAT THIS BUYS YOU
--   Even if an application-level bug forgets a `businessId` filter,
--   the database itself refuses to return another tenant's rows, and
--   refuses cross-tenant writes. Application-level scoping (see
--   src/lib/tenant.ts, requireAuth/requireOwner guards and
--   tests/cross-tenant-matrix.test.ts) remains the PRIMARY control;
--   this is the second, independent layer.
--
-- DEPLOYMENT PREREQUISITES
--   1. Two roles: one for migrations/DDL (table owner), one for the
--      app runtime (NON-superuser, NON-table-owner, NO BYPASSRLS):
--        DO NOT connect the template app to the owner role anymore.
--   2. The runtime sets, inside EVERY tenant transaction:
--        SET LOCAL app.current_business_id = '<business id>';
--      Organization access additionally requires an independently authorized
--      transaction-local organization context. Support access is role-based:
--      a separately controlled login may be granted membership in barber_platform;
--      barber_app must never be a member of that role.
--   3. Take a backup first. Test on a staging copy of the database.
-- ═══════════════════════════════════════════════════════════════════════

-- ─── 1. Roles ─────────────────────────────────────────────────────────
-- These are the SAME roles stage 1 creates (prisma/rls/stage-1-roles.sql):
-- barber_migrator (owns the schema, runs migrations), barber_app (serves
-- traffic, denied BYPASSRLS), barber_platform (support-only, no login).
-- This file previously used a different pair of names, which meant a
-- deployment that followed stage 1 could not run stage 2 at all.
--
-- The runtime role must never own tenant tables and must not bypass RLS.
ALTER ROLE barber_app NOBYPASSRLS;
ALTER ROLE barber_app NOSUPERUSER;

-- ─── 2. Which tables carry the tenant key directly ────────────────────
-- Models with a `businessId` column (auto-generated from schema.prisma;
-- regenerate when adding business-scoped models):
--   User, Barber, AvailabilityOverride, Service, MediaAsset, BusinessSEO,
--   RetentionSettings, Customer, Appointment, BlockedTime, Review,
--   WaitlistEntry, NotificationLog, AuditLog, BusinessClosure,
--   BusinessRewardProgram, CustomerTagAssignment, CancellationRecord,
--   NoShowPolicy, InventoryItem, MarketingCampaign, WebsiteContent,
--   BookingQuestion, RescheduleHistory, BeforeAfterPair, PortalVerificationChallenge,
--   PortalSession, Faq, Payment, PaymentSettings,
--   CommissionSettings, CommissionRule, BarberCommissionParticipation, CommissionEntry,
--   TimeClockSettings, BarberTimeClockAccess, TimeClockEntry, TimeClockBreak,
--   TimeClockEntryRevision
--   PayrollSettings, PayrollReport, PayrollReportLine, PayrollReportAdjustment
--   GiftCardSettings, GiftCard, GiftCardTransaction
--   StaffInvitation, MembershipSettings, MembershipPlan, Membership,
--   MembershipUsage, EcommerceSettings, Product, ShopOrder,
--   ReviewRequestSettings, ReviewRequest, SmsConsentLog
--   ReferralReward, ReferralRewardEvent, WebsiteContentVersion,
--   BusinessExpense, BusinessExpenseSettings
-- Indirectly scoped — RESOLVED by migration 20260927153000, which
--   denormalizes businessId (trigger-maintained) onto BarberService,
--   BarberRewardProgram and AppointmentIntakeResponse.
-- Tenant-root table (its `id` IS the tenant key):
--   Business
-- Indirectly scoped through a parent businessId:
--   Schedule -> Barber, OrderItem -> ShopOrder, TwoFactorRecoveryCode -> User
-- OrganizationServicePriceRequest carries both keys; its combined organization-and-shop
-- policy below requires both transaction-local contexts.

DO $$
DECLARE
  -- Tables with a direct businessId column. Keep in sync with
  -- prisma/schema.prisma; the architecture test guards app-level
  -- scoping, this list guards database-level scoping.
  t_direct TEXT[] := ARRAY[
    'User','Barber','AvailabilityOverride','Service','MediaAsset',
    'BusinessSEO','RetentionSettings','Customer','Appointment',
    'BlockedTime','Review','WaitlistEntry','NotificationLog','AuditLog',
    'BusinessClosure','BusinessRewardProgram','CustomerTagAssignment',
    'CancellationRecord','NoShowPolicy','InventoryItem','MarketingCampaign',
    'WebsiteContent','BookingQuestion','RescheduleHistory',
    'BeforeAfterPair',
    'PortalVerificationChallenge','PortalSession','Faq',
    -- Newly denormalized (migration 20260927153000): businessId is
    -- trigger-maintained from the parent record, never app-supplied.
    'BarberService','BarberRewardProgram','AppointmentIntakeResponse',
    -- Payment ledger (migration 20260927163000)
    'Payment',
    -- POS settings (migration 20260927163000) — financial config, one row per tenant
    'PaymentSettings',
    -- Barber commissions (migration 20261004233250): settings, rate
    -- rules, participation preferences and the immutable ledger.
    'CommissionSettings','CommissionRule',
    'BarberCommissionParticipation','CommissionEntry',
    -- Barber time clock (migration 20261005002142): settings, per-barber
    -- access, shift ledger, breaks and the correction trail.
    'TimeClockSettings','BarberTimeClockAccess',
    'TimeClockEntry','TimeClockBreak','TimeClockEntryRevision',
    -- Payroll-ready reporting (migration 20261005011936): owner-gated
    -- settings, immutable report snapshots and the adjustment trail.
    'PayrollSettings','PayrollReport',
    'PayrollReportLine','PayrollReportAdjustment',
    -- Gift cards (migration 20261005014500): settings, cards and the
    -- append-only balance ledger.
    'GiftCardSettings','GiftCard','GiftCardTransaction',
    -- Staff invitations (pre-existing): scoped invites, expire per tenant.
    'StaffInvitation',
    -- Memberships (migration 20261017061911): plans, subscriptions, usage
    -- ledger and per-tenant billing settings.
    'MembershipSettings','MembershipPlan','Membership','MembershipUsage',
    -- Ecommerce (migration 20261017070617): catalog, per-tenant store
    -- settings and the order ledger.
    'EcommerceSettings','Product','ShopOrder',
    -- Review requests (migration 20261017203707): per-tenant delivery
    -- settings and the request ledger.
    'ReviewRequestSettings','ReviewRequest',
    -- SMS consent (TCPA): who agreed to texts, per tenant. Added after the
    -- enforcement test caught it as the one tenant table still unprotected.
    'SmsConsentLog',
    -- Maintenance history (migration 20261120090000): a shop's repair record.
    -- Added with the table, so it is never the one table left unprotected.
    'MaintenanceAction',
    -- A price exception has businessId only; its organization is reached through the
    -- service template, so this policy stays business-scoped.
    'OrganizationServicePriceException',
    -- Referral tables are shop-scoped.
    'ReferralProgram','ReferralCode','ReferralAttribution',
    -- Referral rewards (businessId direct): the ledger of what a customer earned and
    -- the immutable events behind it. Added after the enforcement test caught both.
    'ReferralReward','ReferralRewardEvent',
    -- Website content history (businessId direct): every saved version of a shop's page.
    'WebsiteContentVersion',
    -- Financial operating expenses and their explicit completeness settings.
    'BusinessExpense','BusinessExpenseSettings'
  ];
  tbl TEXT;
BEGIN
  -- (a) Direct tenant tables: businessId column is the tenant key.
  FOREACH tbl IN ARRAY t_direct LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',  tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON %I
        USING (
          -- platform staff (deployment-operated support access)
          (current_user = 'barber_platform' OR pg_has_role(current_user, 'barber_platform', 'member'))
          -- or: row belongs to the caller's tenant
          OR "businessId" = NULLIF(current_setting('app.current_business_id', true), '')
        )
        WITH CHECK (
          (current_user = 'barber_platform' OR pg_has_role(current_user, 'barber_platform', 'member'))
          OR "businessId" = NULLIF(current_setting('app.current_business_id', true), '')
        )
    $f$, tbl);
  END LOOP;

  -- (b) Tenant-root table: the row's own id is the tenant key.
  FOREACH tbl IN ARRAY ARRAY['Business'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',  tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON %I
        USING (
          (current_user = 'barber_platform' OR pg_has_role(current_user, 'barber_platform', 'member'))
          OR "id" = NULLIF(current_setting('app.current_business_id', true), '')
        )
        WITH CHECK (
          (current_user = 'barber_platform' OR pg_has_role(current_user, 'barber_platform', 'member'))
          OR "id" = NULLIF(current_setting('app.current_business_id', true), '')
        )
    $f$, tbl);
  END LOOP;
END $$;

-- (b1) Indirectly-scoped tables. Their tenant key is reached through a parent
--      whose own businessId is protected above. Keep this list in sync with
--      scripts/rls-plan.ts; a child row must never be exposed just because the
--      parent table is protected.
DO $$
DECLARE
  child_table TEXT;
  foreign_key TEXT;
  parent_table TEXT;
BEGIN
  FOR child_table, foreign_key, parent_table IN
    SELECT * FROM (VALUES
      ('Schedule', 'barberId', 'Barber'),
      ('OrderItem', 'orderId', 'ShopOrder'),
      ('TwoFactorRecoveryCode', 'userId', 'User'),
      ('MaintenanceActionApproval', 'maintenanceActionId', 'MaintenanceAction')
    ) AS indirect(child_table, foreign_key, parent_table)
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', child_table);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', child_table);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', child_table);
    EXECUTE format($policy$
      CREATE POLICY tenant_isolation ON %I
        USING ((current_user = 'barber_platform' OR pg_has_role(current_user, 'barber_platform', 'member')) OR EXISTS (
          SELECT 1 FROM %I parent_row
          WHERE parent_row."id" = %I.%I
            AND parent_row."businessId" = NULLIF(current_setting('app.current_business_id', true), '')
        ))
        WITH CHECK ((current_user = 'barber_platform' OR pg_has_role(current_user, 'barber_platform', 'member')) OR EXISTS (
          SELECT 1 FROM %I parent_row
          WHERE parent_row."id" = %I.%I
            AND parent_row."businessId" = NULLIF(current_setting('app.current_business_id', true), '')
        ))
    $policy$, child_table, parent_table, child_table, foreign_key,
      parent_table, child_table, foreign_key);
  END LOOP;
END $$;

-- (b2) Organization-scoped tables (migration 20261120150000). These rows belong to
--      an organization rather than a shop, so the tenant key is the organization. A
--      request that acts for an organization sets app.current_organization_id; a request
--      that acts for one shop never sets it, and therefore sees none of these rows.
--
--      The organization root is matched on its own "id"; every child is matched on
--      "organizationId". The column is checked rather than assumed, because one policy
--      text cannot name both on a table that has only one of them.
DO $$
DECLARE
  t_org TEXT[] := ARRAY[
'Organization','OrganizationMember','OrganizationInvitation',
  'OrganizationEmployeeGroup','OrganizationEmployeeGroupMember',
  'OrganizationBrandSettings','OrganizationReportingConfiguration',
    'OrganizationServiceTemplate',
    -- These rows carry both organizationId and businessId and are governed by one
    -- combined policy: both authorized boundaries must match (not either one alone).
    'OrganizationLocation','StaffLocationAssignment','CustomerLocationLink',
    'OrganizationServicePriceRequest',
    'OrganizationAnnouncement','OrganizationAnnouncementRead','OrganizationConfigAudit',
    'FranchiseAgreement','FranchiseAgreementDocument','FranchiseAgreementVersion',
    -- Staff SMS consent (migration 20261129234811): an employee's own consent, kept apart
    -- from the customer consent log. The organization key is nullable for standalone shops.
    'StaffSmsConsent'
  ];
  t_dual TEXT[] := ARRAY[
    'OrganizationLocation','StaffLocationAssignment','CustomerLocationLink',
    'OrganizationServicePriceRequest','StaffSmsConsent','FranchiseAgreement'
  ];
  tbl TEXT;
  tenant_col TEXT;
BEGIN
  FOREACH tbl IN ARRAY t_org LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = tbl AND column_name = 'organizationId'
    ) THEN
      tenant_col := 'organizationId';
    ELSE
      tenant_col := 'id';
    END IF;

    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',  tbl);
    EXECUTE format('DROP POLICY IF EXISTS organization_isolation ON %I', tbl);
    IF tbl = ANY(t_dual) AND EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = tbl AND column_name = 'businessId'
    ) THEN
      -- Remove the old permissive business policy before replacing it with one policy
      -- that requires both keys. PostgreSQL ORs permissive policies, so separate
      -- business and organization policies would let either boundary stand alone.
      EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
      EXECUTE format(
        'CREATE POLICY organization_isolation ON %I '
        'USING ((current_user = ''barber_platform'' OR pg_has_role(current_user, ''barber_platform'', ''member'')) '
        '  OR ("businessId" = NULLIF(current_setting(''app.current_business_id'', true), '''') '
        '      AND ("organizationId" IS NULL OR "organizationId" = NULLIF(current_setting(''app.current_organization_id'', true), '''')))) '
        'WITH CHECK ((current_user = ''barber_platform'' OR pg_has_role(current_user, ''barber_platform'', ''member'')) '
        '  OR ("businessId" = NULLIF(current_setting(''app.current_business_id'', true), '''') '
        '      AND ("organizationId" IS NULL OR "organizationId" = NULLIF(current_setting(''app.current_organization_id'', true), ''''))))',
        tbl
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY organization_isolation ON %I '
        'USING ((current_user = ''barber_platform'' OR pg_has_role(current_user, ''barber_platform'', ''member'')) '
        '  OR %I = NULLIF(current_setting(''app.current_organization_id'', true), '''')) '
        'WITH CHECK ((current_user = ''barber_platform'' OR pg_has_role(current_user, ''barber_platform'', ''member'')) '
        '  OR %I = NULLIF(current_setting(''app.current_organization_id'', true), ''''))',
        tbl, tenant_col, tenant_col
      );
    END IF;
  END LOOP;
END $$;

-- (c) Tables deliberately NOT RLS-scoped: StripeEvent is a global webhook idempotency
--     ledger (no tenant data — eventId dedupe only), RestoreDrill is platform
--     recovery evidence (migration 20261120140000), and MaintenanceReportSnapshot is
--     an immutable platform reliability report (migration 20261130100000); none belongs to a shop.

-- (d) The formerly indirectly-scoped tables (BarberService,
--     BarberRewardProgram, AppointmentIntakeResponse) now carry a
--     trigger-maintained businessId (migration 20260927153000) and are
--     included in t_direct above — no documented gap remains.

-- ─── 3. Runtime role grants (least privilege) ──────────────────────────
-- The app role gets DML only — no schema changes, no role management.
GRANT USAGE ON SCHEMA public TO barber_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO barber_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO barber_app;

-- Platform support is a separate NOLOGIN role, not a session variable that
-- application code can set. A reviewed provisioning step must grant this role
-- only to a dedicated support login after the application has authenticated and
-- audited the operation. barber_app is intentionally not a member.
GRANT USAGE ON SCHEMA public TO barber_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO barber_platform;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO barber_platform;

-- ─── 4. How the runtime sets the tenant per transaction ────────────────
-- Example (Prisma, per request):
--   await prisma.$transaction(async (tx) => {
--     await tx.$executeRaw`SELECT set_config('app.current_business_id', ${businessId}, true)`
--     // ... tenant queries via tx only ...
--   })
-- `true` = transaction-local: reverts automatically at COMMIT/ROLLBACK,
-- so a pooled connection can never leak one tenant's setting to another.
-- A support operation runs through its separately authorized and audited
-- application path using a controlled login that is a member of barber_platform;
-- it does not set an application-controlled bypass variable.
