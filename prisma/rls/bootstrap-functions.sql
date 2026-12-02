-- ============================================================================
-- RLS bootstrap functions. NOT APPLIED. Requires owner approval.
--
-- Two chicken-and-egg problems appear the moment row-level security is enforced:
--
--   1. Public routing. A request arrives for a shop's own website. The shop has to
--      be identified before a business context can exist, and the Business table is
--      itself protected. Reading it with the ordinary client would either fail or
--      require a policy broad enough to be a bypass.
--
--   2. Organization bootstrap. A signed-in person's organization has to be known
--      before `app.current_organization_id` can be set, and OrganizationMember is
--      organization-scoped, so it cannot be read first either.
--
-- The answer is two narrow functions, each doing exactly one lookup and nothing
-- else. They are the only SECURITY DEFINER objects in this repository, and every
-- property below exists to stop them becoming a general reader:
--
--   * SECURITY DEFINER, so they can read one protected table without a context.
--   * A fixed `search_path` of pg_catalog then public, so a caller cannot redirect
--     a name to their own schema.
--   * Every table reference schema-qualified.
--   * A fixed return type listing only public shop fields, or only the membership
--     columns the resolver needs. Neither can be widened by a caller.
--   * PUBLIC execution revoked, then granted to the runtime role alone. A support
--     login cannot call them; the migrator does not need them.
--   * Inputs validated in the function, and the membership lookup filtered to
--     active membership in an organization that has not been deactivated.
--
-- They are not policies. They change no table and enable nothing: applying this
-- file to a database without RLS changes no behaviour, which is why it is safe to
-- stage it before stage 2.
--
-- Run as the database owner on a STAGING database. docs/RLS-STAGING-PLAN.md holds
-- the sequence.
-- ============================================================================

-- 1. Public shop resolution by the hostname the request actually arrived on.
--    Returns the fields a public page needs to render, and nothing about customers,
--    staff, money or appointments.
CREATE OR REPLACE FUNCTION public.app_public_business(p_slug text)
RETURNS TABLE (
  id text,
  name text,
  slug text,
  timezone text,
  logo text,
  "primaryColor" text,
  "accentColor" text,
  "secondaryColor" text,
  "fontFamily" text,
  "themeMode" text,
  phone text,
  email text,
  address text,
  city text,
  state text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    b."id",
    b."name",
    b."slug",
    b."timezone",
    b."logo",
    b."primaryColor",
    b."accentColor",
    b."secondaryColor",
    b."fontFamily",
    b."themeMode",
    b."phone",
    b."email",
    b."address",
    b."city",
    b."state"
  FROM public."Business" b
  WHERE b."slug" = p_slug
    AND p_slug IS NOT NULL
    AND length(p_slug) BETWEEN 1 AND 64
  LIMIT 1
$$;

-- 2. Organization membership bootstrap for the signed-in person.
--    The caller supplies the user id it already authenticated; the function returns
--    only that person's active memberships, so it cannot be used to enumerate anyone
--    else's organization. Suspended, removed and invited memberships are excluded,
--    as is any organization that has been deactivated.
CREATE OR REPLACE FUNCTION public.app_organization_memberships(p_user_id text)
RETURNS TABLE (
  "organizationId" text,
  role text,
  status text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    m."organizationId"::text,
    m."role"::text,
    m."status"::text
  FROM public."OrganizationMember" m
  JOIN public."Organization" o ON o."id" = m."organizationId"
  WHERE m."userId" = p_user_id
    AND p_user_id IS NOT NULL
    AND length(p_user_id) BETWEEN 10 AND 64
    AND m."status" = 'ACTIVE'
    AND o."deactivatedAt" IS NULL
  ORDER BY m."organizationId"
$$;

-- 3. Nobody gets these by default. The runtime role gets exactly these two, and
--    nothing else is granted to anyone.
REVOKE ALL ON FUNCTION public.app_public_business(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_organization_memberships(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'barber_app') THEN
    GRANT EXECUTE ON FUNCTION public.app_public_business(text) TO barber_app;
    GRANT EXECUTE ON FUNCTION public.app_organization_memberships(text) TO barber_app;
  END IF;
END $$;

-- 4. Verification: both rows must show prosecdef = true, a fixed search_path, and
--    no EXECUTE grant to PUBLIC.
SELECT p.proname,
       p.prosecdef AS security_definer,
       p.proconfig AS settings,
       has_function_privilege('public', p.oid, 'EXECUTE') AS public_can_execute
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname IN ('app_public_business', 'app_organization_memberships')
 ORDER BY p.proname;
