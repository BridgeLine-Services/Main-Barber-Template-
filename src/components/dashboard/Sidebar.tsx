'use client'

import { useState } from 'react'
import useSWR from 'swr'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'

import {
  ShieldCheck,
  ToggleRight,
  LayoutDashboard,
  Calendar,
  CalendarDays,
  Users,
  Scissors,
  Clock,
  UserCog,
  LogOut,
  Menu,
  X,
  ChevronRight,
  ChevronDown,
  Shield,
  User,ScrollText,
  CalendarOff,
  Gift,
  Repeat,
  BarChart3,
  Package,
  ShoppingCart,
  Megaphone,
  CalendarX,
  UserX,
  Star,
  Image as ImageIcon,
  UserCircle,
  Globe,
  Palette,
  FileText,
  Search,
  Smartphone,
  Activity,
  Rocket,
  ArrowLeftRight,
  BadgePercent,
  Wallet,
  Receipt,
  Building2,
  Eye,
  LayoutGrid,
  ListOrdered,
  HelpCircle,
  AlertTriangle,
  MonitorSmartphone,
  Wrench,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { signOut } from 'next-auth/react'
import type { LucideIcon } from 'lucide-react'
import { dashboardRoleLabel } from '@/lib/role-labels'

interface UnreadAnnouncementResponse {
  unread: number | null
}

async function fetchUnreadAnnouncements(url: string): Promise<UnreadAnnouncementResponse> {
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error('Unread announcement count is unavailable')
  return response.json()
}

interface SidebarProps {
  userName: string
  userRole: string
  organizationRole?: string | null
  organizationLocationCount?: number
  businessName: string
}

interface NavItem {
  name: string
  href: string
  icon: LucideIcon
}

/** A collapsible sub-group inside a section (e.g. Website → Branding). */
interface NavGroup {
  label: string
  items: NavItem[]
}

interface NavSection {
  label: string
  /** Flat items rendered directly under the section header. */
  items?: NavItem[]
  /** Collapsible sub-groups rendered after the flat items. */
  groups?: NavGroup[]
}

export function Sidebar({
  userName,
  userRole,
  organizationRole,
  organizationLocationCount = 0,
  businessName,
}: SidebarProps) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const [mobileOpen, setMobileOpen] = useState(false)
  // Section AND group open/closed state. A container the user has explicitly
  // toggled is remembered here; containers without a user choice follow auto
  // behavior (open when they contain the active route, closed otherwise).
  // The user's explicit choice always wins over route-based auto-expansion,
  // so a direct link to a nested page expands its parents until the user
  // collapses them.
  const [sectionState, setSectionState] = useState<Record<string, 'open' | 'closed'>>({})
  const [groupState, setGroupState] = useState<Record<string, 'open' | 'closed'>>({})
  const { data: unreadAnnouncements } = useSWR<UnreadAnnouncementResponse>(
    '/api/dashboard/organization/announcements/unread',
    fetchUnreadAnnouncements,
    { refreshInterval: 60_000, revalidateOnFocus: true },
  )

  // Owner nav is shared with BUSINESS_ADMIN — real authorization is server-side
  // (page gates + API guards); the sidebar only controls visibility.
  const isOwner = userRole === 'OWNER' || userRole === 'BUSINESS_ADMIN'

  // Settings tab links (?tab=) must match BOTH the route and the tab. When
  // /dashboard/settings is visited without a tab the page falls back to its
  // default tab ('business') — mirror that so the right child highlights.
  const activeSettingsTab = searchParams.get('tab') ?? 'business'

  // ─── Active-route calculation (single authoritative matcher) ─────────
  const isItemActive = (href: string) => {
    if (href.includes('?tab=')) {
      const [path, query] = href.split('?')
      if (pathname !== path) return false
      const tab = new URLSearchParams(query).get('tab')
      return activeSettingsTab === tab
    }
    if (href === '/dashboard') return pathname === '/dashboard'
    // A nav item that is the parent of another nav item (e.g. Online Shop is
    // the parent of Shop Orders) matches exactly, so the child page never
    // double-highlights it. Everything else exact-matches or prefix-matches
    // whole segments (nested routes like /dashboard/gallery/hero keep the
    // Gallery parent highlighted, which has no nav item of its own).
    if (parentHrefs.has(href)) return pathname === href
    return pathname === href || pathname.startsWith(href + '/')
  }

  const isExpanded = (
    stateMap: Record<string, 'open' | 'closed'>,
    key: string,
    hasActive: boolean,
  ) => {
    if (stateMap[key] === 'open') return true
    if (stateMap[key] === 'closed') return false
    return hasActive // auto behavior: follow the active route until chosen
  }

  // Toggle based on the EFFECTIVE state so the first click on an auto-closed
  // container opens it, and the first click on an auto-expanded one closes it.
  // Toggling never navigates or changes the current page.
  const toggleExpanded = (
    setter: React.Dispatch<React.SetStateAction<Record<string, 'open' | 'closed'>>>,
    stateMap: Record<string, 'open' | 'closed'>,
    key: string,
    hasActive: boolean,
  ) => {
    setter({ ...stateMap, [key]: isExpanded(stateMap, key, hasActive) ? 'closed' : 'open' })
  }

  // ─── Owner nav: Overview / Website / System ────────────────────────────
  const ownerSections: NavSection[] = [
    {
      label: 'overview',
      // Three destinations stay flat because they are where a shift starts, not
      // something an owner goes hunting for. Everything else is grouped by the
      // job the owner is doing: who is booked, who is coming in, who works here,
      // what the shop sells, and how it grows. Every previously reachable URL is
      // still here exactly once; this is presentation only, and every server
      // gate behind these links is untouched.
      items: [
        { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
        { name: 'Setup Checklist', href: '/dashboard/setup', icon: Rocket },
        { name: 'Next Steps', href: '/dashboard/getting-started', icon: ListOrdered },
        { name: 'Barber Mode', href: '/barber-mode', icon: Smartphone },
      ],
      groups: [
        {
          // The diary, start to finish: what is on today, what is booked, what
          // moved, and what never turned up.
          label: 'Appointments',
          items: [
            { name: "Today at a Glance", href: '/dashboard/operations', icon: Activity },
            { name: 'Calendar', href: '/dashboard/calendar', icon: Calendar },
            { name: 'Appointments', href: '/dashboard/appointments', icon: CalendarDays },
            { name: 'Cancellations', href: '/dashboard/cancellations', icon: CalendarX },
            { name: 'No-Shows', href: '/dashboard/no-shows', icon: UserX },
            { name: 'Waitlist', href: '/dashboard/waitlist', icon: Users },
            { name: 'Recurring', href: '/dashboard/recurring', icon: Repeat },
            { name: 'Closures', href: '/dashboard/closures', icon: CalendarOff },
          ],
        },
        {
          label: 'Customers',
          items: [
            { name: 'Customers', href: '/dashboard/customers', icon: Users },
            { name: 'Reviews', href: '/dashboard/reviews', icon: Star },
          ],
        },
        {
          // People who work here and what they are owed. These used to sit under
          // "System", which no shop owner would think to look in for payroll.
          label: 'Team',
          items: [
            { name: 'Barbers', href: '/dashboard/barbers', icon: UserCircle },
            { name: 'Staff', href: '/dashboard/staff', icon: UserCog },
            { name: 'Time Clock', href: '/dashboard/time-clock', icon: Clock },
            { name: 'Commissions', href: '/dashboard/commissions', icon: BadgePercent },
            { name: 'Payroll', href: '/dashboard/payroll', icon: Wallet },
            { name: 'Expenses', href: '/dashboard/expenses', icon: Receipt },
          ],
        },
        {
          label: 'Services and Stock',
          items: [
            { name: 'Services', href: '/dashboard/services', icon: Scissors },
            { name: 'Inventory', href: '/dashboard/inventory', icon: Package },
          ],
        },
        {
          // Selling more, keeping customers, and understanding the numbers.
          label: 'Business Growth',
          items: [
            { name: 'Growth Plan', href: '/dashboard/growth', icon: Rocket },
            { name: 'Marketing', href: '/dashboard/marketing', icon: Megaphone },
            { name: 'Referrals', href: '/dashboard/referrals', icon: Users },
            { name: 'Loyalty', href: '/dashboard/loyalty', icon: Gift },
            { name: 'Gift Cards', href: '/dashboard/gift-cards', icon: Wallet },
            { name: 'Memberships', href: '/dashboard/memberships', icon: BadgePercent },
            { name: 'Online Shop', href: '/dashboard/ecommerce', icon: ShoppingCart },
            { name: 'Shop Orders', href: '/dashboard/ecommerce/orders', icon: Package },
            { name: 'Analytics', href: '/dashboard/analytics', icon: BarChart3 },
          ],
        },
      ],
    },
    {
      label: 'website',
      groups: [
        {
          label: 'Branding',
          items: [
            { name: 'Branding & Theme', href: '/dashboard/settings?tab=branding', icon: Palette },
            { name: 'Site Preview', href: '/dashboard/website-preview', icon: Eye },
            { name: 'Page Layout', href: '/dashboard/settings?tab=layout', icon: LayoutGrid },
            { name: 'Homepage Sections', href: '/dashboard/settings?tab=homepage-sections', icon: ListOrdered },
            { name: 'Screen Preview', href: '/dashboard/settings?tab=dashboard-preview', icon: MonitorSmartphone },
          ],
        },
        {
          label: 'Business Info',
          items: [
            { name: 'Business Info', href: '/dashboard/settings?tab=business', icon: Building2 },
            { name: 'Business Hours', href: '/dashboard/settings?tab=hours', icon: Clock },
            { name: 'Social Links', href: '/dashboard/settings?tab=social', icon: Globe },
            { name: 'Policies', href: '/dashboard/settings?tab=policies', icon: FileText },
            { name: 'SEO', href: '/dashboard/settings?tab=seo', icon: Search },
            { name: 'FAQ', href: '/dashboard/settings?tab=faq', icon: HelpCircle },
            { name: 'Website Content', href: '/dashboard/settings?tab=website', icon: FileText },
            { name: 'Booking Questions', href: '/dashboard/settings?tab=booking', icon: HelpCircle },
            { name: 'Review Requests', href: '/dashboard/settings?tab=reviews', icon: Star },
          ],
        },
        {
          label: 'Shop Gallery',
          items: [
            { name: 'Logo', href: '/dashboard/gallery/logo', icon: Star },
            { name: 'Hero Image', href: '/dashboard/gallery/hero', icon: ImageIcon },
            { name: 'Shop Photos', href: '/dashboard/gallery/shop-photos', icon: ImageIcon },
            { name: 'Gallery', href: '/dashboard/gallery', icon: ImageIcon },
            { name: 'Barber Photos', href: '/dashboard/gallery/barber-photos', icon: UserCircle },
            { name: 'Barber Portfolio', href: '/dashboard/gallery/barber-portfolio', icon: ImageIcon },
            { name: 'Service Photos', href: '/dashboard/gallery/service-photos', icon: ImageIcon },
            { name: 'Share Preview Image', href: '/dashboard/gallery/og-image', icon: ImageIcon },
            { name: 'Favicon', href: '/dashboard/gallery/favicon', icon: ImageIcon },
            { name: 'Photos', href: '/dashboard/media', icon: ImageIcon },
            { name: 'Before & After', href: '/dashboard/before-after', icon: ArrowLeftRight },
          ],
        },
      ],
    },
    {
      // Settings about the business itself and its security, not about daily
      // work. Staff and shop destinations moved to Team and Business Growth.
      label: 'system',
      items: [
        { name: 'Activity History', href: '/dashboard/audit-log', icon: ScrollText },
        { name: 'Features', href: '/dashboard/settings?tab=features', icon: ToggleRight },
        { name: 'Security', href: '/dashboard/settings?tab=security', icon: ShieldCheck },
        { name: 'Deactivate', href: '/dashboard/settings?tab=danger-zone', icon: AlertTriangle },
        { name: 'Launch Checklist', href: '/dashboard/factory-launch', icon: Shield },
        { name: 'System Health', href: '/dashboard/factory-status', icon: Shield },
        { name: 'Maintenance', href: '/dashboard/reliability', icon: Wrench },
        // Multi-shop owners only. A single-shop owner who opens it is told, in plain
        // words, that the page is for organizations and sent back to their own dashboard;
        // the page itself resolves access from the session and shows nothing else.
        { name: 'Locations', href: '/dashboard/organization', icon: Building2 },
        // Management screens. Each one resolves the organization from the session and
        // refuses anything the person's role may not do; the sidebar only decides what is
        // worth showing.
{ name: 'Shop locations', href: '/dashboard/organization/locations', icon: LayoutGrid },
        { name: 'Assignments', href: '/dashboard/organization/assignments', icon: UserCog },
        { name: 'Regions', href: '/dashboard/organization/regions', icon: LayoutDashboard },
        { name: 'Standard services', href: '/dashboard/organization/services', icon: Scissors },
        { name: 'Service prices', href: '/dashboard/organization/pricing', icon: BadgePercent },
        { name: 'Website menu', href: '/dashboard/website-navigation', icon: LayoutDashboard },
        { name: 'Shared brand', href: '/dashboard/organization/branding', icon: Palette },
        // The organization announcement inbox. Same graceful degradation as Locations:
        // a single-shop owner who opens it is told, in plain words, that announcements are
        // for organizations, and the page resolves every audience from the session.
        { name: 'Announcements', href: '/dashboard/organization/announcements', icon: Megaphone },
      ],
    },
  ]

  // ─── Barber nav: same Overview / System vocabulary as the owner nav, but
  //     populated ONLY with destinations a barber is authorized to use. The
  //     Website section is deliberately absent (barbers have no website
  //     editor), and no owner-only group is exposed here. Server-side gates
  //     remain the security boundary; this is presentation only.
  const barberSections: NavSection[] = [
    {
      label: 'overview',
      items: [
        { name: 'Barber Mode', href: '/barber-mode', icon: Smartphone },
        { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
        { name: 'Calendar', href: '/dashboard/calendar', icon: Calendar },
        { name: 'My Appointments', href: '/dashboard/appointments', icon: CalendarDays },
        { name: 'Referrals', href: '/dashboard/referrals', icon: Users },
        // A barber who belongs to an organization has announcements.read, so the inbox is
        // reachable from their own nav. A shop barber with no organization sees the page's
        // explanation instead of an error; the page itself is the gate.
        { name: 'Announcements', href: '/dashboard/organization/announcements', icon: Megaphone },
      ],
    },
    {
      label: 'system',
      items: [],
      groups: [
        {
          label: 'My Profile and Schedule',
          items: [
            { name: 'Profile', href: '/dashboard/profile', icon: UserCog },
            { name: 'Schedule', href: '/dashboard/schedule', icon: Clock },
            { name: 'Closures', href: '/dashboard/closures', icon: CalendarOff },
            { name: 'Services', href: '/dashboard/services', icon: Scissors },
            { name: 'Portfolio / My Work', href: '/dashboard/portfolio', icon: ImageIcon },
          ],
        },
        {
          label: 'My Work and Pay',
          items: [
            { name: 'My Commissions', href: '/dashboard/my-commissions', icon: BadgePercent },
            { name: 'My Time Clock', href: '/dashboard/my-time-clock', icon: Clock },
            { name: 'My Payroll', href: '/dashboard/my-payroll', icon: BadgePercent },
          ],
        },
      ],
    },
  ]

  const coOwnerOnlyHiddenHrefs = new Set([
    '/dashboard/setup',
    '/dashboard/getting-started',
    '/dashboard/commissions',
    '/dashboard/payroll',
    '/dashboard/gift-cards',
    '/dashboard/ecommerce/orders',
    '/dashboard/analytics',
    '/dashboard/growth',
    '/dashboard/growth/performance',
    '/dashboard/factory-launch',
    '/dashboard/factory-status',
    '/dashboard/reliability',
    '/dashboard/organization',
    '/dashboard/organization/locations',
    '/dashboard/organization/franchise-agreements',
    '/dashboard/organization/assignments',
    '/dashboard/organization/regions',
    '/dashboard/organization/services',
    '/dashboard/organization/pricing',
    '/dashboard/organization/branding',
    '/dashboard/organization/announcements',
  ])
  const filterCoOwnerItem = (item: NavItem) => {
    const path = item.href.split('?')[0]
    return !coOwnerOnlyHiddenHrefs.has(path)
      && item.href !== '/dashboard/settings?tab=security'
      && item.href !== '/dashboard/settings?tab=danger-zone'
  }
  const coOwnerSections = ownerSections
    .map((section) => ({
      ...section,
      items: section.items?.filter(filterCoOwnerItem),
      groups: section.groups
        ?.map((group) => ({ ...group, items: group.items.filter(filterCoOwnerItem) }))
        .filter((group) => group.items.length > 0),
    }))
    .filter((section) => (section.items?.length ?? 0) > 0 || (section.groups?.length ?? 0) > 0)
  const organizationNavigation: Record<string, NavItem[]> = {
    ORGANIZATION_OWNER: [
      { name: 'Locations overview', href: '/dashboard/organization', icon: Building2 },
      { name: 'Shop locations', href: '/dashboard/organization/locations', icon: LayoutGrid },
      { name: 'Franchise agreements', href: '/dashboard/organization/franchise-agreements', icon: FileText },
      { name: 'Assignments', href: '/dashboard/organization/assignments', icon: UserCog },
      { name: 'Regions', href: '/dashboard/organization/regions', icon: LayoutDashboard },
      { name: 'Standard services', href: '/dashboard/organization/services', icon: Scissors },
      { name: 'Service prices', href: '/dashboard/organization/pricing', icon: BadgePercent },
      { name: 'Shared brand', href: '/dashboard/organization/branding', icon: Palette },
      { name: 'Announcements', href: '/dashboard/organization/announcements', icon: Megaphone },
    ],
    CORPORATE_ADMIN: [
      { name: 'Locations overview', href: '/dashboard/organization', icon: Building2 },
      { name: 'Franchise agreements', href: '/dashboard/organization/franchise-agreements', icon: FileText },
      { name: 'Standard services', href: '/dashboard/organization/services', icon: Scissors },
      { name: 'Shared brand', href: '/dashboard/organization/branding', icon: Palette },
      { name: 'Announcements', href: '/dashboard/organization/announcements', icon: Megaphone },
    ],
    REGIONAL_MANAGER: [
      { name: 'Assigned locations', href: '/dashboard/organization', icon: Building2 },
      { name: 'Assignments', href: '/dashboard/organization/assignments', icon: UserCog },
      { name: 'Service prices', href: '/dashboard/organization/pricing', icon: BadgePercent },
      { name: 'Announcements', href: '/dashboard/organization/announcements', icon: Megaphone },
    ],
    FRANCHISE_OWNER: [
      { name: 'Locations overview', href: '/dashboard/organization', icon: Building2 },
      { name: 'Franchise agreements', href: '/dashboard/organization/franchise-agreements', icon: FileText },
      { name: 'Service prices', href: '/dashboard/organization/pricing', icon: BadgePercent },
      { name: 'Announcements', href: '/dashboard/organization/announcements', icon: Megaphone },
    ],
    LOCATION_MANAGER: [
      { name: 'Assigned locations', href: '/dashboard/organization', icon: Building2 },
      { name: 'Announcements', href: '/dashboard/organization/announcements', icon: Megaphone },
    ],
  }
  const organizationSections: NavSection[] = organizationRole && organizationNavigation[organizationRole]
    ? [{ label: 'organization', items: organizationNavigation[organizationRole] }]
    : []
  const baseSections = isOwner
    ? userRole === 'BUSINESS_ADMIN' ? coOwnerSections : ownerSections
    : barberSections
  const hasRoleScopedOrganizationNavigation = Boolean(organizationRole && organizationNavigation[organizationRole])
  const permittedOrganizationHrefs = new Set(organizationNavigation[organizationRole ?? '']?.map((item) => item.href) ?? [])
  const scopedBaseSections = hasRoleScopedOrganizationNavigation
    ? baseSections
        .map((section) => ({
          ...section,
          items: section.items?.filter((item) =>
            !item.href.startsWith('/dashboard/organization/') && item.href !== '/dashboard/organization'
              ? true
              : permittedOrganizationHrefs.has(item.href),
          ),
          groups: section.groups?.map((group) => ({
            ...group,
            items: group.items.filter((item) =>
              !item.href.startsWith('/dashboard/organization/') && item.href !== '/dashboard/organization'
                ? true
                : permittedOrganizationHrefs.has(item.href),
            ),
          })),
        }))
        .filter((section) => (section.items?.length ?? 0) > 0 || (section.groups?.length ?? 0) > 0)
    : baseSections
  const existingHrefs = new Set(scopedBaseSections.flatMap((section) => [
    ...(section.items ?? []).map((item) => item.href),
    ...(section.groups ?? []).flatMap((group) => group.items.map((item) => item.href)),
  ]))
  const additionalOrganizationSections = organizationSections
    .map((section) => ({ ...section, items: section.items?.filter((item) => !existingHrefs.has(item.href)) }))
    .filter((section) => (section.items?.length ?? 0) > 0)
  const sections = [...scopedBaseSections, ...additionalOrganizationSections]
  const displayedRole = dashboardRoleLabel(userRole, organizationRole)

  // Nav destinations that are a URL-prefix of ANOTHER nav destination
  // (e.g. /dashboard/ecommerce → /dashboard/ecommerce/orders) must match
  // EXACTLY, otherwise visiting the child also highlights the parent.
  const allNavHrefs = sections.flatMap((sec) => [
    ...(sec.items ?? []).map((i) => i.href),
    ...(sec.groups ?? []).flatMap((g) => g.items.map((i) => i.href)),
  ])
  const parentHrefs = new Set(
    allNavHrefs.filter(
      (h) => !h.includes('?') && allNavHrefs.some((o) => o !== h && o.startsWith(h + '/'))
    )
  )

  const closeMobile = () => setMobileOpen(false)

  const renderItem = (item: NavItem) => {
    const Icon = item.icon
    const isActive = isItemActive(item.href)
    const unreadCount = item.href === '/dashboard/organization/announcements'
      ? unreadAnnouncements?.unread
      : null
    const badgeText = typeof unreadCount === 'number' && unreadCount > 0
      ? unreadCount > 9 ? '9+' : String(unreadCount)
      : null
    return (
      <Link
        key={item.name}
        href={item.href}
        onClick={closeMobile}
        aria-label={badgeText ? `${item.name}, ${unreadCount} unread` : undefined}
        aria-current={isActive ? 'page' : undefined}
        className={cn(
          'flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors group relative border',
          isActive
            ? 'bg-[var(--dash-brand-soft)] text-foreground border-[var(--dash-brand-border)] shadow-sm'
            : 'text-muted-foreground hover:text-foreground hover:bg-[var(--dash-hover)] border-transparent'
        )}
      >
        <Icon
          className={cn(
            'w-4 h-4 shrink-0',
            isActive ? 'text-[var(--dash-brand)]' : 'text-muted-foreground group-hover:text-foreground'
          )}
        />
      <span className="flex-1">{item.name}</span>
      {badgeText && (
        <span
          aria-hidden="true"
          className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 py-0.5 text-[11px] font-semibold leading-none text-destructive-foreground"
        >
          {badgeText}
        </span>
      )}
      {isActive && (
          <>
            <span aria-hidden className="absolute left-0 top-1/2 -translate-y-1/2 h-5 w-0.5 rounded-r bg-[var(--dash-brand)]" />
            <ChevronRight className="w-3.5 h-3.5 text-[var(--dash-brand)]" />
          </>
        )}
      </Link>
    )
  }

  const renderGroup = (sectionLabel: string, group: NavGroup) => {
    const hasActive = group.items.some((item) => isItemActive(item.href))
    const key = `${sectionLabel}:${group.label}`
    const show = isExpanded(groupState, key, hasActive)
    return (
      <div key={key} className="mb-1.5">
        <button
          type="button"
          onClick={() => toggleExpanded(setGroupState, groupState, key, hasActive)}
          aria-expanded={show}
          aria-label={`${group.label} section ${show ? 'expanded' : 'collapsed'}`}
          className="w-full flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
        >
          <ChevronDown
            className={cn('w-3 h-3 transition-transform', show ? '' : '-rotate-90')}
          />
          {group.label}
        </button>
        {show && (
          <div className="space-y-0.5 mt-0.5 pl-2 border-l border-border/60 ml-1">
            {group.items.map(renderItem)}
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      {/* Mobile Top Bar */}
      <div className="lg:hidden flex items-center justify-between px-4 py-3 bg-[var(--dash-surface)] border-b border-border text-foreground sticky top-0 z-50">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[var(--dash-brand-soft)] border border-[var(--dash-brand-border)] text-[var(--dash-brand)] flex items-center justify-center">
            <Scissors className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-foreground leading-tight">{businessName}</h2>
            <p className="text-[10px] text-muted-foreground">                {displayedRole} portal
</p>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setMobileOpen(!mobileOpen)}
          aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
          className="text-muted-foreground hover:text-foreground hover:bg-[var(--dash-hover)]"
        >
          {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </Button>
      </div>

      {/* Mobile Overlay. The backdrop is decorative: keyboard users close the menu with the
          button below, so it does not need to be focusable and must not be announced. */}
      {mobileOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-black/70 backdrop-blur-sm z-40"
          onClick={closeMobile}
          aria-hidden="true"
        />
      )}

      {/* Sidebar Container */}
      <aside
        aria-label="Main navigation"
        className={cn(
          'fixed top-0 bottom-0 left-0 z-50 w-64 bg-[var(--dash-surface)] border-r border-border flex flex-col transition-transform duration-200 ease-in-out lg:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
      >
        {/* Brand Header */}
        <div className="p-5 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[var(--dash-brand-soft)] border border-[var(--dash-brand-border)] text-[var(--dash-brand)] flex items-center justify-center shrink-0 shadow-sm">
              <Scissors className="w-5 h-5" />
            </div>
            <div className="overflow-hidden">
              <h1 className="text-sm font-semibold tracking-tight text-foreground truncate [font-family:var(--dash-display-font)]">{businessName}</h1>
              <p className="text-xs text-[var(--dash-brand)] font-medium">
                {displayedRole} Dashboard
              </p>
              {organizationRole && (
                <p className="text-[10px] text-muted-foreground">
                  {organizationLocationCount} assigned {organizationLocationCount === 1 ? 'location' : 'locations'}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={closeMobile}
            aria-label="Close navigation menu"
            className="lg:hidden text-muted-foreground hover:text-foreground"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Navigation — Grouped Sections */}
        <nav className="flex-1 px-3 py-4 overflow-y-auto">
          {sections.map((section) => {
            const sectionItems = section.items ?? []
            const sectionGroups = section.groups ?? []
            const hasActive =
              sectionItems.some((item) => isItemActive(item.href)) ||
              sectionGroups.some((g) => g.items.some((item) => isItemActive(item.href)))
            const show = isExpanded(sectionState, section.label, hasActive)

            return (
              <div key={section.label} className="mb-1">
                {/* Section Header */}
                <button
                  type="button"
                  onClick={() => toggleExpanded(setSectionState, sectionState, section.label, hasActive)}
                  aria-expanded={show}
                  aria-label={`${section.label} section ${show ? 'expanded' : 'collapsed'}`}
                  className="w-full flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
                >
                  <ChevronDown
                    className={cn('w-3 h-3 transition-transform', show ? '' : '-rotate-90')}
                  />
                  {section.label}
                </button>

                {show && (
                  <div className="mt-0.5">
                    {/* Flat section items */}
                    {sectionItems.length > 0 && (
                      <div className="space-y-0.5 mb-1">
                        {sectionItems.map(renderItem)}
                      </div>
                    )}
                    {/* Collapsible sub-groups */}
                    {sectionGroups.map((group) => renderGroup(section.label, group))}
                  </div>
                )}
              </div>
            )
          })}
        </nav>

        {/* User Info & Logout Footer */}
        <div className="p-4 border-t border-border bg-[var(--dash-surface-2)]">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-9 h-9 rounded-full bg-muted border border-border flex items-center justify-center text-foreground text-sm font-semibold">
              {userName ? userName[0].toUpperCase() : 'U'}
            </div>
            <div className="flex-1 overflow-hidden">
              <div className="text-sm font-medium text-foreground truncate">{userName}</div>
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {isOwner ? (
                  <span className="inline-flex items-center gap-1 text-[var(--dash-brand)] font-medium">
                    <Shield className="w-3 h-3" /> {displayedRole}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-muted-foreground">
                    <User className="w-3 h-3" /> {displayedRole}
                  </span>
                )}
              </div>
            </div>
          </div>

          <Button
            variant="outline"
            onClick={() => signOut({ callbackUrl: '/login' })}
            className="w-full bg-muted hover:bg-red-950/30 text-foreground hover:text-red-400 border-border hover:border-red-900/50 justify-start gap-2 h-9 text-xs transition-colors"
          >
            <LogOut className="w-3.5 h-3.5 text-muted-foreground hover:text-red-400" />
            <span>Sign Out</span>
          </Button>
        </div>
      </aside>
    </>
  )
}
