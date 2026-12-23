import { describe, expect, it } from "vitest"
import {
  ENVIRONMENTS,
  environmentEcosystemTabs,
  environmentFor,
  environmentHomeRedirect,
  roleLabel,
} from "@/components/admin/environments"
import { ADMIN_NAVIGATION, ECOSYSTEM_TABS } from "@/components/admin/nav-registry"

describe("three environments", () => {
  it("maps each org type to one environment with a real home page", () => {
    expect(environmentFor("PLATFORM_OPERATOR")?.key).toBe("platform")
    expect(environmentFor("VENDOR")?.key).toBe("vendor")
    expect(environmentFor("CLIENT")?.key).toBe("client")
    expect(environmentFor("SOMETHING")).toBeNull()
    expect(environmentFor(undefined)).toBeNull()
    const hrefs = new Set(ADMIN_NAVIGATION.map((i) => i.href))
    for (const env of Object.values(ENVIRONMENTS)) expect(hrefs.has(env.home)).toBe(true)
  })

  it("shows each environment only its own workspace tabs", () => {
    expect(environmentEcosystemTabs("PLATFORM_OPERATOR")).toEqual(ECOSYSTEM_TABS)
    expect(environmentEcosystemTabs(null)).toEqual(ECOSYSTEM_TABS)
    expect(environmentEcosystemTabs("VENDOR").map((t) => t.key)).toEqual(["all", "vendor_erp", "client_portal", "workplace"])
    expect(environmentEcosystemTabs("CLIENT").map((t) => t.key)).toEqual(["all", "client_portal", "workplace"])
  })

  it("sends vendor and company users from the dashboard to their own home, never the platform", () => {
    expect(environmentHomeRedirect("VENDOR", "/admin")).toBe("/admin/inhouse-vendor-erp")
    expect(environmentHomeRedirect("CLIENT", "/admin")).toBe("/admin/inhouse-client-portal")
    expect(environmentHomeRedirect("PLATFORM_OPERATOR", "/admin")).toBeNull()
    expect(environmentHomeRedirect("VENDOR", "/admin/stock-management")).toBeNull()
    expect(environmentHomeRedirect(undefined, "/admin")).toBeNull()
  })

  it("turns role slugs into readable labels", () => {
    expect(roleLabel("vendor_kitchen_manager")).toBe("Kitchen manager")
    expect(roleLabel("platform_super_admin")).toBe("Super admin")
    expect(roleLabel("client_corp_admin")).toBe("Corp admin")
    expect(roleLabel("")).toBe("")
  })
})
