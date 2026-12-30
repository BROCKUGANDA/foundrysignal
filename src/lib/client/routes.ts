// URL <-> section mapping. Every product view lives at a real, shareable,
// refreshable URL. Unknown paths resolve to null and render the branded
// NotFound view instead of the framework 404.
import { safeNextPath } from "@/lib/contracts/redirect";

export type Section =
  | "home" | "product" | "methodology" | "evidence-explainer" | "ecosystem" | "api"
  | "pricing" | "about" | "contact" | "legal" | "privacy" | "security-disclosure" | "faq"
  | "legal-terms" | "security" | "accessibility"
  | "auth"
  | "dashboard" | "discover" | "compare" | "dossier" | "research" | "watchlists" | "markets" | "entitlements" | "settings" | "admin" | "issuer" | "rooms" | "notifications"
  | "design-system";

export interface RouteMatch {
  section: Section;
  params: Record<string, string>;
}

const MARKETING_PATHS: Record<string, Section> = {
  "": "home",
  product: "product",
  methodology: "methodology",
  evidence: "evidence-explainer",
  ecosystem: "ecosystem",
  "api-docs": "api",
  pricing: "pricing",
  about: "about",
  contact: "contact",
  legal: "legal",
  privacy: "privacy",
  "security-disclosure": "security-disclosure",
  faq: "faq",
  terms: "legal-terms",
  security: "security",
  accessibility: "accessibility",
  auth: "auth",
  dashboard: "dashboard",
  discover: "discover",
  compare: "compare",
  research: "research",
  watchlists: "watchlists",
  markets: "markets",
  entitlements: "entitlements",
  issuer: "issuer",
  rooms: "rooms",
  notifications: "notifications",
  settings: "settings",
  admin: "admin",
  "design-system": "design-system",
};

const SECTION_PATHS: Partial<Record<Section, string>> = {
  home: "/",
  product: "/product",
  methodology: "/methodology",
  "evidence-explainer": "/evidence",
  ecosystem: "/ecosystem",
  api: "/api-docs",
  pricing: "/pricing",
  about: "/about",
  contact: "/contact",
  legal: "/legal",
  privacy: "/privacy",
  "security-disclosure": "/security-disclosure",
  faq: "/faq",
  "legal-terms": "/terms",
  security: "/security",
  accessibility: "/accessibility",
  auth: "/auth",
  dashboard: "/dashboard",
  discover: "/discover",
  compare: "/compare",
  research: "/research",
  watchlists: "/watchlists",
  markets: "/markets",
  entitlements: "/entitlements",
  issuer: "/issuer",
  rooms: "/rooms",
  notifications: "/notifications",
  settings: "/settings",
  admin: "/admin",
  "design-system": "/design-system",
};

/** Builds a canonical URL for a section. Missing dossier slugs fall back to /discover. */
export function sectionToPath(section: Section, params: Record<string, string> = {}): string {
  if (section === "dossier") {
    const slug = params.slug?.trim();
    if (!slug) return "/discover";
    return `/ventures/${encodeURIComponent(slug)}${params.tab ? `?tab=${encodeURIComponent(params.tab)}` : ""}`;
  }
  const base = SECTION_PATHS[section] ?? "/";
  if (section === "research") {
    const qs = new URLSearchParams();
    if (params.venture) qs.set("venture", params.venture);
    if (params.run) qs.set("run", params.run);
    const s = qs.toString();
    return s ? `${base}?${s}` : base;
  }
  if (section === "settings") {
    const qs = new URLSearchParams();
    if (params.checkout) qs.set("checkout", params.checkout);
    if (params.billing) qs.set("billing", params.billing);
    if (params.reference) qs.set("reference", params.reference);
    const s = qs.toString();
    return s ? `${base}?${s}` : base;
  }
  if (section === "compare") {
    const qs = new URLSearchParams();
    if (params.slugs) qs.set("slugs", params.slugs);
    const s = qs.toString();
    return s ? `${base}?${s}` : base;
  }
  // Preserve a carried-over search query for the discover view
  if (section === "discover" && params.q) {
    return `${base}?q=${encodeURIComponent(params.q)}`;
  }
  return base;
}

/** Parses a location into a route match; null means "unknown route" (branded 404). */
export function pathToSection(pathname: string, search: string): RouteMatch | null {
  let path = pathname;
  try {
    path = decodeURI(pathname);
  } catch {
    // malformed percent-encoding — fall back to raw pathname
  }
  path = path.replace(/\/+$/, "") || "/";
  const segs = path.split("/").filter(Boolean);

  // /ventures/[slug] → dossier
  if (segs[0] === "ventures") {
    const slug = segs[1];
    if (!slug) return null; // /ventures alone is not a route
    if (segs.length > 2) return null;
    const params: Record<string, string> = { slug };
    if (search) {
      const tab = new URLSearchParams(search).get("tab");
      if (tab) params.tab = tab;
    }
    return { section: "dossier", params };
  }

  if (segs.length > 1) return null; // all other routes are single-segment

  const section = MARKETING_PATHS[segs[0] ?? ""];
  if (!section) return null;

  const params: Record<string, string> = {};
  if (search) {
    const qs = new URLSearchParams(search);
    if (section === "research") {
      const venture = qs.get("venture");
      const run = qs.get("run");
      if (venture) params.venture = venture;
      if (run) params.run = run;
    }
    if (section === "discover") {
      const q = qs.get("q");
      if (q) params.q = q;
    }
    if (section === "compare") {
      const slugs = qs.get("slugs");
      if (slugs) params.slugs = slugs;
    }
    if (section === "auth") {
      for (const key of ["invite", "verify", "reset", "mode", "oauth", "sso"] as const) {
        const value = qs.get(key);
        if (value) params[key] = value;
      }
      const next = safeNextPath(qs.get("next"));
      if (next) params.next = next;
    }
    if (section === "settings") {
      for (const key of ["checkout", "billing", "reference"] as const) {
        const value = qs.get(key);
        if (value) params[key] = value;
      }
    }
  }
  return { section, params };
}

/** Sitemap entries for public marketing routes. */
export const PUBLIC_ROUTES: Array<{ path: string; priority: number }> = [
  { path: "/", priority: 1 },
  { path: "/product", priority: 0.8 },
  { path: "/methodology", priority: 0.8 },
  { path: "/evidence", priority: 0.7 },
  { path: "/ecosystem", priority: 0.6 },
  { path: "/api-docs", priority: 0.6 },
  { path: "/pricing", priority: 0.9 },
  { path: "/about", priority: 0.5 },
  { path: "/contact", priority: 0.5 },
  { path: "/legal", priority: 0.3 },
  { path: "/terms", priority: 0.3 },
  { path: "/privacy", priority: 0.3 },
  { path: "/security", priority: 0.4 },
  { path: "/security-disclosure", priority: 0.4 },
  { path: "/accessibility", priority: 0.3 },
  { path: "/faq", priority: 0.7 },
];

const SECTION_TITLES: Record<Section, string> = {
  home: "See the builders. Verify the work. Understand the market.",
  product: "Product",
  methodology: "Methodology",
  "evidence-explainer": "Evidence system",
  ecosystem: "Ecosystem",
  api: "API",
  pricing: "Pricing",
  about: "About",
  contact: "Contact",
  legal: "Legal",
  privacy: "Privacy",
  "security-disclosure": "Security disclosure",
  faq: "FAQ",
  "legal-terms": "Terms of Service",
  security: "Security",
  accessibility: "Accessibility",
  auth: "Sign in",
  dashboard: "Workspace",
  discover: "Discover",
  compare: "Compare ventures",
  dossier: "Venture dossier",
  research: "AI analyst",
  watchlists: "Watchlists",
  markets: "Markets",
  entitlements: "Entitlements",
  issuer: "Issuer portal",
  rooms: "Research rooms",
  notifications: "Notifications",
  settings: "Settings",
  admin: "Administration",
  "design-system": "Design system",
};

export function titleForSection(section: Section): string {
  return SECTION_TITLES[section] ?? "FoundrySignal";
}
