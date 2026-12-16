import { describe, it, expect } from "vitest";
import {
  ADMIN_CATEGORIES,
  ADMIN_NAVIGATION,
  ECOSYSTEM_TABS,
  UI_MODE_STORAGE_KEY,
  parseUiMode,
} from "@/components/admin/nav-registry";

describe("Stage 8 — Dual-Shell Enterprise UI Registry & Classic Toggle Integrity", () => {
  it("1. Preserves every Classic Cookhouse route and includes all 6 INhouseFM v2 workspaces cleanly", () => {
    const categoryKeys = new Set(ADMIN_CATEGORIES.map((c) => c.key));
    const ecoKeys = new Set(ECOSYSTEM_TABS.map((t) => t.key));
    const hrefSet = new Set<string>();

    for (const item of ADMIN_NAVIGATION) {
      expect(categoryKeys.has(item.category)).toBe(true);
      expect(item.ecosystem === "command" || ecoKeys.has(item.ecosystem)).toBe(true);
      expect(hrefSet.has(item.href)).toBe(false);
      hrefSet.add(item.href);
    }

    const requiredInhouseRoutes = [
      "/admin/inhouse-core",
      "/admin/inhouse-vendor-erp",
      "/admin/inhouse-client-portal",
      "/admin/inhouse-workplace",
      "/admin/inhouse-devops-pm",
      "/admin/inhouse-automation-bi",
    ];
    for (const r of requiredInhouseRoutes) {
      const found = ADMIN_NAVIGATION.find((n) => n.href === r);
      expect(found?.engine).toBe("INHOUSE_V2");
    }

    const preservedClassicRoutes = [
      "/admin/ingredients",
      "/admin/recipes",
      "/admin/company-menus",
      "/admin/combined-menu",
      "/admin/meal-plan-structure",
      "/admin/attendance",
      "/admin/compliances",
    ];
    for (const r of preservedClassicRoutes) {
      const found = ADMIN_NAVIGATION.find((n) => n.href === r);
      expect(found?.engine).toBe("FIRESTORE_LIVE");
    }
  });

  it("2. Resolves UI Version Toggle state safely between INhouseFM OS ('new') and Classic UI ('classic')", () => {
    expect(UI_MODE_STORAGE_KEY).toBe("inhousefm_ui_mode");
    expect(parseUiMode("classic")).toBe("classic");
    expect(parseUiMode("new")).toBe("new");
    expect(parseUiMode(undefined)).toBe("new");
    expect(parseUiMode(null)).toBe("new");
    expect(parseUiMode("invalid-mode")).toBe("new");
  });
});
