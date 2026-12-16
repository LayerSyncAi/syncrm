/**
 * Front-end registry of SyncEstate modules: names, colours, home routes and
 * navigation. Which modules a user may open comes from the server
 * (api.hub.getContext); this file only describes how each one looks.
 *
 * Adding a module: add its key in convex/lib/modules.ts, an entry here, and
 * its pages under src/app/app/<route>. Nothing in the Hub changes.
 */
import type { LucideIcon } from "lucide-react";
import {
  BarChart3,
  ArrowLeftRight,
  Banknote,
  Building2,
  CalendarClock,
  Upload,
  ClipboardCheck,
  ClipboardList,
  FileBarChart,
  FileSignature,
  FileText,
  Gauge,
  HandCoins,
  KeyRound,
  Landmark,
  Map as MapIcon,
  Percent,
  LayoutDashboard,
  Megaphone,
  Palette,
  Receipt,
  Settings,
  TriangleAlert,
  Users,
  UsersRound,
  Wallet,
  Waypoints,
  Wrench,
} from "lucide-react";
import type { ModuleKey } from "../../convex/lib/modules";
import {
  SynCrmIcon,
  SyncDevIcon,
  SyncFinanceIcon,
  SyncHrIcon,
  SyncMediaIcon,
  SyncStayIcon,
  SyncWorthIcon,
} from "../components/brand/product-icons";

export type { ModuleKey };

export type ModuleNavItem = { label: string; href: string; icon: LucideIcon };

export type ModuleDef = {
  key: ModuleKey;
  name: string;
  tagline: string;
  description: string;
  icon: LucideIcon;
  /** Tailwind classes for the module's icon tile. Product icons are
   *  monochrome on a soft tile, so every module shares one style. */
  accent: string;
  homeHref: string;
  /** Route prefixes that belong to this module (longest match wins). */
  routes: string[];
  nav: ModuleNavItem[];
  /** Shown to admins only. */
  adminNav?: ModuleNavItem[];
};

const TILE = "bg-surface-2 text-text ring-1 ring-inset ring-border";

export const MODULES: Record<ModuleKey, ModuleDef> = {
  crm: {
    key: "crm",
    name: "SynCRM",
    tagline: "Leads, listings and deals",
    description: "Capture leads, match them to listings, run viewings and close deals with commission tracked.",
    icon: SynCrmIcon,
    accent: TILE,
    homeHref: "/app/dashboard",
    // The CRM predates the Hub and keeps its original routes; it is the
    // fallback module for any /app path not claimed by another.
    routes: [
      "/app/dashboard",
      "/app/leads",
      "/app/contacts",
      "/app/owners",
      "/app/properties",
      "/app/viewings",
      "/app/tasks",
      "/app/commission",
      "/app/reports",
      "/app/admin/stages",
      "/app/admin/lead-scoring",
      "/app/admin/commissions",
    ],
    nav: [
      { label: "Dashboard", href: "/app/dashboard", icon: LayoutDashboard },
      { label: "Leads", href: "/app/leads", icon: Waypoints },
      { label: "Contacts", href: "/app/contacts", icon: Users },
      { label: "Owners", href: "/app/owners", icon: KeyRound },
      { label: "Properties", href: "/app/properties", icon: Building2 },
      { label: "Viewings", href: "/app/viewings", icon: FileSignature },
      { label: "Tasks", href: "/app/tasks", icon: ClipboardList },
      { label: "My commission", href: "/app/commission", icon: HandCoins },
      { label: "Reports", href: "/app/reports", icon: BarChart3 },
    ],
  },
  stay: {
    key: "stay",
    name: "SyncStay",
    tagline: "Leases, rent and arrears",
    description: "Manage let properties from lease to landlord statement: rent, receipts, arrears, deposits, maintenance and inspections.",
    icon: SyncStayIcon,
    accent: TILE,
    homeHref: "/app/stay",
    routes: ["/app/stay"],
    nav: [
      { label: "Dashboard", href: "/app/stay", icon: Gauge },
      { label: "Properties", href: "/app/stay/properties", icon: Building2 },
      { label: "Tenants", href: "/app/stay/tenants", icon: UsersRound },
      { label: "Leases", href: "/app/stay/leases", icon: FileSignature },
      { label: "Upcoming invoices", href: "/app/stay/invoices", icon: CalendarClock },
      { label: "Payments", href: "/app/stay/payments", icon: Receipt },
      { label: "Arrears", href: "/app/stay/arrears", icon: TriangleAlert },
      { label: "Deposits", href: "/app/stay/deposits", icon: Wallet },
      { label: "Maintenance", href: "/app/stay/maintenance", icon: Wrench },
      { label: "Inspections", href: "/app/stay/inspections", icon: ClipboardCheck },
      { label: "Statements", href: "/app/stay/statements", icon: FileText },
      { label: "Reports", href: "/app/stay/reports", icon: FileBarChart },
    ],
    adminNav: [{ label: "Stay settings", href: "/app/stay/settings", icon: Settings }],
  },
  worth: {
    key: "worth",
    name: "SyncWorth",
    tagline: "Valuations to signed report",
    description: "Log instructions, track every valuation to sign-off, reuse comparables and issue branded reports.",
    icon: SyncWorthIcon,
    accent: TILE,
    homeHref: "/app/worth",
    routes: ["/app/worth"],
    nav: [
      { label: "Dashboard", href: "/app/worth", icon: Gauge },
      { label: "Jobs", href: "/app/worth/jobs", icon: ClipboardList },
      { label: "Comparables", href: "/app/worth/comparables", icon: Landmark },
      { label: "Archive", href: "/app/worth/archive", icon: FileText },
      { label: "Reports", href: "/app/worth/reports", icon: FileBarChart },
    ],
    adminNav: [{ label: "Worth settings", href: "/app/worth/settings", icon: Settings }],
  },
  finance: {
    key: "finance",
    name: "SyncFinance",
    tagline: "Trust money, payouts and statements",
    description: "One record of client money and agency income: receipts, trust balances, landlord payouts, commission, instalments and the statements that prove them.",
    icon: SyncFinanceIcon,
    accent: TILE,
    homeHref: "/app/finance",
    routes: ["/app/finance"],
    nav: [
      { label: "Dashboard", href: "/app/finance", icon: Gauge },
      { label: "Money in and out", href: "/app/finance/money", icon: ArrowLeftRight },
      { label: "Trust and landlords", href: "/app/finance/trust", icon: Landmark },
      { label: "Payouts", href: "/app/finance/payouts", icon: Banknote },
      { label: "Invoices", href: "/app/finance/invoices", icon: Receipt },
      { label: "Commissions", href: "/app/finance/commissions", icon: Percent },
      { label: "Instalments", href: "/app/finance/instalments", icon: CalendarClock },
      { label: "Reports", href: "/app/finance/reports", icon: FileBarChart },
    ],
    adminNav: [
      { label: "Finance settings", href: "/app/finance/settings", icon: Settings },
      { label: "Import and migrate", href: "/app/finance/import", icon: Upload },
    ],
  },
  dev: {
    key: "dev",
    name: "SyncDev",
    tagline: "Developments, stands and sales",
    description: "Every stand in every development at a glance: reserve and sell in a few taps, and see what each buyer has paid and still owes.",
    icon: SyncDevIcon,
    accent: TILE,
    homeHref: "/app/dev",
    routes: ["/app/dev"],
    nav: [
      { label: "Dashboard", href: "/app/dev", icon: Gauge },
      { label: "Developments", href: "/app/dev/developments", icon: MapIcon },
      { label: "Buyers", href: "/app/dev/buyers", icon: UsersRound },
    ],
    adminNav: [{ label: "Import buyers", href: "/app/dev/import", icon: Upload }],
  },
  media: {
    key: "media",
    name: "SyncMedia",
    tagline: "Posts and flyers from listings",
    description: "Turn listings into branded social posts, flyers and banners in your agency's brand kit.",
    icon: SyncMediaIcon,
    accent: TILE,
    homeHref: "/app/syncmedia",
    routes: ["/app/syncmedia", "/app/admin/branding"],
    nav: [{ label: "Studio", href: "/app/syncmedia", icon: Megaphone }],
    adminNav: [{ label: "Brand kit", href: "/app/admin/branding", icon: Palette }],
  },
};

export const MODULE_ORDER: ModuleKey[] = ["crm", "stay", "worth", "finance", "dev", "media"];

/** Modules on the roadmap, shown on the Hub as coming soon. */
export const UPCOMING_MODULES: Array<{ name: string; tagline: string; icon: LucideIcon }> = [
  { name: "SyncHR", tagline: "People, leave and payroll", icon: SyncHrIcon },
];

/** Routes that belong to the Hub itself rather than any module. */
export const HUB_ROUTES = ["/app/hub", "/app/notify", "/app/settings", "/app/admin/users", "/app/admin/roles", "/app/admin/logs", "/app/platform", "/app/force-change-password"];

/** The module a path belongs to, or "hub". Unclaimed /app paths are CRM. */
export function moduleForPath(pathname: string): ModuleKey | "hub" {
  if (HUB_ROUTES.some((r) => pathname === r || pathname.startsWith(r + "/"))) return "hub";
  let best: { key: ModuleKey; len: number } | null = null;
  for (const key of MODULE_ORDER) {
    for (const r of MODULES[key].routes) {
      if ((pathname === r || pathname.startsWith(r + "/")) && (!best || r.length > best.len)) {
        best = { key, len: r.length };
      }
    }
  }
  return best?.key ?? "crm";
}
