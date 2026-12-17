import { describe, it, expect, vi } from "vitest";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Users } from "lucide-react";
import {
  EmptyStatePanel,
  FilterToolbar,
  KpiMetricStrip,
  StatusPill,
  WorkspaceHeader,
  WorkspaceSkeleton,
  WorkspaceTableCard,
  describeCacheStatus,
  readCacheMetaFromHeaders,
  resolveWorkspaceBreadcrumbs,
  runGuardedAction,
  statusTone,
} from "@/components/admin/workspace";
import { CrudTable } from "@/components/admin/crud-table";

describe("Stage 4A-1 — workspace kit helpers", () => {
  it("1. describes every cache source with the same wording as the Stock workspace", () => {
    expect(describeCacheStatus({ source: "redis", latencyMs: 12.4 })).toMatchObject({ label: "Redis Cached · 12ms", tone: "indigo" });
    expect(describeCacheStatus({ source: "memory", latencyMs: 3 })).toMatchObject({ label: "Cache Ready · 3ms", tone: "sky" });
    expect(describeCacheStatus({ source: "miss", latencyMs: 240 })).toMatchObject({ label: "Direct Sync · 240ms", tone: "neutral" });
    expect(describeCacheStatus({ source: "redis", live: true })).toMatchObject({ label: "Live", tone: "emerald" });
    expect(describeCacheStatus({ source: "unknown" })).toBeNull();
    expect(describeCacheStatus(null)).toBeNull();
  });

  it("2. reads X-Cache headers and ignores junk values", () => {
    const headers = new Headers({ "X-Cache": "REDIS", "X-Cache-Latency-Ms": "7" });
    expect(readCacheMetaFromHeaders(headers)).toEqual({ source: "redis", latencyMs: 7 });
    expect(readCacheMetaFromHeaders(new Headers({ "X-Cache": "bogus", "X-Cache-Latency-Ms": "abc" }))).toEqual({ source: "unknown", latencyMs: null });
    expect(readCacheMetaFromHeaders(null)).toEqual({ source: "unknown", latencyMs: null });
  });

  it("3. builds breadcrumbs from the nav registry, preferring the longest matching route", () => {
    expect(resolveWorkspaceBreadcrumbs("/admin")).toEqual([{ label: "Admin", href: "/admin" }]);
    expect(resolveWorkspaceBreadcrumbs("/admin/suppliers").map((c) => c.label)).toEqual(["Admin", "Vendor ERP", "Suppliers"]);
    const excel = resolveWorkspaceBreadcrumbs("/admin/company-menus/excel-upload/");
    expect(excel[excel.length - 1].label).toBe("Excel Company Menu Upload");
    const unknown = resolveWorkspaceBreadcrumbs("/admin/some-new_page");
    expect(unknown.map((c) => c.label)).toEqual(["Admin", "Some New Page"]);
  });

  it("4. maps status words to shared tones, case-insensitively", () => {
    expect(statusTone("Approved")).toBe("emerald");
    expect(statusTone(" OVERDUE ")).toBe("rose");
    expect(statusTone("pending")).toBe("amber");
    expect(statusTone("In Progress")).toBe("indigo");
    expect(statusTone("something odd")).toBe("neutral");
    expect(statusTone(undefined)).toBe("neutral");
  });

  it("5. runGuardedAction always clears pending, even when the task throws", async () => {
    let pending = false;
    const setPending = vi.fn((v: boolean) => {
      pending = v;
    });
    const hooks = { isPending: () => pending, setPending };

    await expect(runGuardedAction(async () => 42, hooks)).resolves.toBe(42);
    expect(pending).toBe(false);

    await expect(
      runGuardedAction(async () => {
        throw new Error("boom");
      }, hooks)
    ).rejects.toThrow("boom");
    expect(pending).toBe(false);

    const onError = vi.fn();
    await expect(
      runGuardedAction(async () => {
        throw new Error("handled");
      }, { ...hooks, onError })
    ).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledOnce();
    expect(pending).toBe(false);
    expect(setPending.mock.calls.map((c) => c[0])).toEqual([true, false, true, false, true, false]);
  });

  it("6. runGuardedAction ignores a second run while the first is in flight", async () => {
    let pending = false;
    let release: () => void = () => {};
    const task = vi.fn(() => new Promise<string>((resolve) => (release = () => resolve("done"))));
    const hooks = { isPending: () => pending, setPending: (v: boolean) => (pending = v) };

    const first = runGuardedAction(task, hooks);
    const second = await runGuardedAction(task, hooks);
    expect(second).toBeUndefined();
    expect(task).toHaveBeenCalledOnce();
    release();
    await expect(first).resolves.toBe("done");
    expect(pending).toBe(false);
  });
});

describe("Stage 4A-1 — workspace kit rendering", () => {
  it("7. header renders breadcrumb, count pill, cache badge and the standard toolbar", () => {
    const html = renderToStaticMarkup(
      h(WorkspaceHeader, {
        title: "Suppliers",
        icon: Users,
        breadcrumbs: [{ label: "Admin", href: "/admin" }, { label: "Vendor ERP" }, { label: "Suppliers" }],
        recordCount: 1234,
        cache: { source: "redis", latencyMs: 9 },
        onRefresh: () => {},
        onExport: () => {},
        onToggleFilters: () => {},
        onCreate: () => {},
        createLabel: "New Supplier",
      })
    );
    expect(html).toContain('aria-label="Breadcrumb"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("1,234 records");
    expect(html).toContain("Redis Cached · 9ms");
    for (const label of ["Refresh", "Filters", "Export", "New Supplier"]) expect(html).toContain(label);
  });

  it("8. header leaves out buttons that have no handler", () => {
    const html = renderToStaticMarkup(h(WorkspaceHeader, { title: "Read Only", breadcrumbs: [{ label: "Admin" }] }));
    expect(html).toContain("Read Only");
    expect(html).not.toContain("Refresh");
    expect(html).not.toContain("Export");
    expect(html).not.toContain('aria-label="Breadcrumb"');
  });

  it("9. KPI strip renders values, delta direction colours, and skeleton while loading", () => {
    const html = renderToStaticMarkup(
      h(KpiMetricStrip, {
        metrics: [
          { key: "a", label: "Open Tickets", value: "42", delta: 10, tone: "sky" },
          { key: "b", label: "Overdue", value: "3", delta: 10, lowerIsBetter: true, tone: "rose", onClick: () => {} },
        ],
      })
    );
    expect(html).toContain("Open Tickets");
    expect(html).toContain("text-emerald-600");
    expect(html).toContain("text-rose-600");
    expect(html).toContain('aria-pressed="false"');

    const loading = renderToStaticMarkup(h(KpiMetricStrip, { metrics: [], loading: true }));
    expect(loading).toContain("inhouse-shimmer");
    expect(loading).not.toContain("Open Tickets");
  });

  it("10. filter toolbar shows chips and Clear all only when something is applied", () => {
    const idle = renderToStaticMarkup(h(FilterToolbar, { search: "", onSearchChange: () => {}, onClearAll: () => {} }));
    expect(idle).not.toContain("Clear all");

    const applied = renderToStaticMarkup(
      h(FilterToolbar, {
        search: "rice",
        onSearchChange: () => {},
        onClearAll: () => {},
        activeFilters: [{ key: "status", label: "Status: Active", onRemove: () => {} }],
        resultCount: "Showing 4 of 310",
      })
    );
    expect(applied).toContain("Status: Active");
    expect(applied).toContain("Clear all");
    expect(applied).toContain('aria-label="Clear search"');
    expect(applied).toContain("Showing 4 of 310");
  });

  it("11. table card switches between skeleton, empty state and rows", () => {
    const loading = renderToStaticMarkup(h(WorkspaceTableCard, { loading: true }, h("table", null, h("tbody", null, h("tr", null, h("td", null, "ROW"))))));
    expect(loading).toContain('aria-label="Loading rows"');
    expect(loading).not.toContain("ROW");

    const empty = renderToStaticMarkup(h(WorkspaceTableCard, { isEmpty: true }, "ROW"));
    expect(empty).toContain("Nothing here yet");
    expect(empty).not.toContain("ROW");

    const rows = renderToStaticMarkup(h(WorkspaceTableCard, { title: "Ledger" }, "ROW"));
    expect(rows).toContain("Ledger");
    expect(rows).toContain("ROW");
  });

  it("12. empty state, status pill and full skeleton render accessible markup", () => {
    const noResults = renderToStaticMarkup(h(EmptyStatePanel, { variant: "no-results", actionLabel: "Clear filters", onAction: () => {} }));
    expect(noResults).toContain("No matching records");
    expect(noResults).toContain("Clear filters");

    expect(renderToStaticMarkup(h(StatusPill, { status: "Overdue" }))).toContain("bg-rose-50");
    expect(renderToStaticMarkup(h(StatusPill, { status: "Overdue", tone: "emerald" }))).toContain("bg-emerald-50");

    const skeleton = renderToStaticMarkup(h(WorkspaceSkeleton, { kpis: 5 }));
    expect(skeleton).toContain('aria-busy="true"');
    expect(skeleton).toContain("lg:grid-cols-5");
  });
});

describe("Stage 4A-3 — CrudTable on the workspace kit", () => {
  const base = {
    title: "Suppliers",
    columns: [
      { key: "name", label: "Name" },
      { key: "phone", label: "Phone" },
    ],
    formFields: [{ name: "name", label: "Name", type: "text" as const, required: true }],
    onAdd: async () => {},
    onEdit: async () => {},
    onDelete: async () => {},
  };

  it("13. first load shows shimmer rows, not 'No data'", () => {
    const html = renderToStaticMarkup(h(CrudTable, { ...base, data: [], initialLoading: true }));
    expect(html).toContain('aria-label="Loading rows"');
    expect(html).not.toContain("No suppliers yet");
    expect(html).not.toContain(" records");
  });

  it("14. rows render with count, refresh button and row actions", () => {
    const html = renderToStaticMarkup(
      h(CrudTable, {
        ...base,
        data: [
          { id: "s1", name: "Fresh Farms", phone: "98000" },
          { id: "s2", name: "Agro Mart", phone: "97000" },
        ],
        onRefresh: async () => {},
        description: "Manage supplier information",
      })
    );
    expect(html).toContain("Fresh Farms");
    expect(html).toContain("2 records");
    expect(html).toContain("2 total");
    expect(html).toContain("Refresh");
    expect(html).toContain("Manage supplier information");
    expect(html).toContain('aria-label="Edit Fresh Farms"');
    expect(html).toContain('aria-label="Delete Agro Mart"');
  });

  it("15. empty collection offers Add New; embedded variant has no page header", () => {
    const empty = renderToStaticMarkup(h(CrudTable, { ...base, data: [] }));
    expect(empty).toContain("No suppliers yet");
    expect(empty).toContain("Add the first supplier");

    const embedded = renderToStaticMarkup(h(CrudTable, { ...base, title: "Entity Users", data: [{ id: "u1", name: "Asha" }], variant: "embedded" }));
    expect(embedded).toContain("Entity Users");
    expect(embedded).toContain("Asha");
    expect(embedded).not.toContain("<header");
    expect(embedded).not.toContain('aria-label="Breadcrumb"');
  });
});
