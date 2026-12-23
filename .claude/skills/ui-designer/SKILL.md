---
name: ui-designer
description: INhouseFM product UI system. Use BEFORE building or restyling any screen, dialog, tab, table, form or dashboard inside the app (app/admin/**, components/**), so every page looks like one platform with fewer tokens. Covers the page recipe, the workspace kit, tones, dialogs, forms, tables, empty/loading/error states, copy rules, the three environments (platform, vendor, client) and a finish checklist. For marketing or landing pages outside the app use frontend-design instead.
---

# INhouseFM UI designer

The product is an enterprise operations platform (catering vendors, corporate clients, platform operators). The look is **calm, dense, precise**: white surfaces on slate-50, slate text, one indigo accent, colour only where it carries meaning. Think ServiceNow/Linear, not a landing page. Reuse before you invent: if a block below fits, use it as written.

## 1. Page recipe (every list/workspace page)

```tsx
import { WorkspacePageShell, WorkspaceHeader, KpiMetricStrip, FilterToolbar,
  WorkspaceTableCard, WORKSPACE_TABLE_CLASSES, EmptyStatePanel, StatusPill,
  WorkspaceSkeleton, statusTone } from "@/components/admin/workspace"

if (firstLoad) return <WorkspaceSkeleton />          // never a "Loading..." text
<WorkspacePageShell>
  <WorkspaceHeader title="Suppliers" recordCount={rows.length}
    onRefresh={reload} refreshing={busy} onCreate={openNew} createLabel="New supplier" />
  <KpiMetricStrip metrics={[{ key, label, value, tone, hint, onClick }]} />   // 3–5 cards, optional
  <FilterToolbar search={q} onSearchChange={setQ} activeFilters={chips} onClearAll={reset} />
  <WorkspaceTableCard loading={busy} isEmpty={!rows.length}>
    <table className={WORKSPACE_TABLE_CLASSES.table}>…</table>
  </WorkspaceTableCard>
</WorkspacePageShell>
```

- The icon and breadcrumbs come from `components/admin/nav-registry.ts`. A new page = a new nav entry there (name, href, icon, category, ecosystem).
- Detail pages (one record): use the same header, then a two-column body: main content in `lg:grid-cols-[minmax(0,1fr)_320px]`, with facts or a side panel on the right. Sections are `Card`s with a small header row. Use tabs only when there are more than 3 sections.
- Settings pages: left a vertical list of sections, right a form. Save per section, not one global save.

## 2. Tokens (do not invent new ones)

| Use | Class |
|---|---|
| Page background | `bg-slate-50` (the shell sets it) |
| Surface | `bg-white border border-slate-200 rounded-xl shadow-sm` |
| Nested surface | `rounded-lg border border-slate-200 bg-slate-50/60` |
| Title / body / muted / faint | `text-slate-900` / `text-slate-700` / `text-slate-500` / `text-slate-400` |
| Accent (links, focus, active, primary icon) | `indigo-600`, hover `indigo-700`, tint `indigo-50` |
| Primary button | `<Button>` default (zinc-900). Only one primary per view |
| Sizes | page title `text-xl md:text-2xl font-bold`; section `text-sm font-semibold`; label `text-xs font-medium text-slate-600`; meta `text-[11px] text-slate-500` |
| Numbers | `tabular-nums`, money `toLocaleString("en-IN")` with ₹, dates `dd MMM yyyy`, IST |
| Spacing | `space-y-5` between page blocks, `gap-3` inside grids, `p-4` cards, `p-5` dialogs |

**Tones carry meaning** — import `TONE_CLASSES` / `statusTone` from the kit, never hand-pick a colour:
emerald = done/healthy, sky = new/open, indigo = in progress/selected, amber = pending/needs attention, rose = failed/overdue/negative, violet = system/automation, neutral = inactive. Status words go through `<StatusPill status="…" />`.

## 3. Components to reach for

- Primitives: `components/ui/*` (shadcn). Prefer `Button, Input, Select, Switch, Checkbox, Tabs, Dialog, Sheet, Popover, Command, Tooltip, Badge, Card, ScrollArea, Skeleton, AlertDialog`.
- Workspace kit: `components/admin/workspace` (header, KPI strip, filter toolbar, table card, empty state, skeletons, status pill, `useAsyncAction`).
- People picker with chips and typed emails: `RecipientField` from `components/mail/page-mail-button.tsx`.
- Email from any page: `<PageMailButton page="…" />` (register the page in `src/core/notify/mail-pages.ts`).
- Calling the API from the browser: `platformFetch<T>(url, { method, body })` from `lib/platform-fetch.ts` (session cookie, CSRF on writes, server message as the error). Never copy a local `api()` helper into a page.
- Environment badge and labels: `ENVIRONMENTS`, `roleLabel` from `components/admin/environments.ts`. Reference page built on this skill: `components/people/people-360.tsx`.
- Icons: `lucide-react`, `h-4 w-4` in buttons (`mr-1.5`), `h-3.5 w-3.5` in pills, `aria-hidden`.

## 4. Dialogs, sheets, confirmations

- Small form (≤ 6 fields): `Dialog` with `max-w-lg`.
- Medium (a table or two columns): `className="max-w-3xl sm:max-w-3xl"`.
- Work surface (preview + form, editors): full screen `flex h-[96vh] max-h-[96vh] w-[98vw] max-w-[98vw] sm:max-w-[98vw] flex-col overflow-hidden p-5`, the body `min-h-0 flex-1 overflow-y-auto`, the footer pinned.
- **Always pair `max-w-*` with the same `sm:max-w-*`** — the base DialogContent has `sm:max-w-lg`, which otherwise wins.
- Record details opened from a list: a right `Sheet` (`sm:max-w-xl`), so the list keeps its place.
- Destructive actions: `AlertDialog` that names the thing ("Delete supplier Agarwal Traders?") with a rose confirm button. Never delete on one click.

## 5. Forms

- Label above the field, `space-y-1.5` per field, `grid gap-4 sm:grid-cols-2` for short fields.
- Required: validate on submit, show the message under the field in `text-xs text-rose-600`. Disable submit only while saving.
- Buttons at the bottom right: secondary `variant="outline"` "Cancel", primary named by the result ("Save supplier", "Send email", "Request schedule").
- Saving: the button shows `<Loader2 className="h-4 w-4 mr-1.5 animate-spin" />` and the same label; on success `toast({ title: "Supplier saved" })` (same verb as the button).

## 6. Tables

- `WORKSPACE_TABLE_CLASSES` for head, row, cell. Numbers right-aligned. First column is the record's name, as a link or the row click.
- Row actions: an icon button with `DropdownMenu` at the end of the row, not a row of buttons.
- More than 50 rows: paginate or virtualise. Sticky header inside the table card.
- Empty: `<EmptyStatePanel>` with one sentence on what goes here and the create button.

## 7. States

| State | Show |
|---|---|
| First load | `WorkspaceSkeleton` / `TableRowsSkeleton` — same shape as the content |
| Refresh | the header progress bar (`fetching`), content stays |
| Empty | `EmptyStatePanel` + the one action |
| Error | inline `Alert` with what failed and what to do ("Could not load suppliers. Check your connection and press Refresh.") |
| No permission | a calm panel naming the permission ("You need Stock: view. Ask your admin.") — never a blank page |

## 8. Three environments

The session's `orgType` decides the environment. Same components, a different home and menu:

| Environment | orgType | Home | Badge tone |
|---|---|---|---|
| Platform (super admin) | `PLATFORM_OPERATOR` | `/admin/inhouse-core` | violet |
| Vendor / corporate catering | `VENDOR` | `/admin/inhouse-vendor-erp` | indigo |
| Company / client | `CLIENT` | `/admin/inhouse-client-portal` | sky |

Show the environment as a small pill in the shell, never by recolouring whole pages. Data shown must already be scoped by the server; the UI only hides actions the user cannot perform.

## 9. Copy

Sentence case. Plain verbs ("Add supplier", not "Submit"). Name things as users know them (Stock card, not stock_daily_card). Errors say what happened and the fix; no apologies. No ALL-CAPS labels, no "→" on buttons, no emoji in the product UI. Indian English, ₹, lakh/crore formatting via `en-IN`.

## 10. Finish checklist (run before saying done)

1. Recipe and kit used; no new colours, radii or shadows.
2. Loading, empty, error and no-permission states exist.
3. Works at 1280 px and on a phone (≥ 360 px): no horizontal page scroll, tables scroll inside their card.
4. Keyboard: every action reachable, visible focus, dialogs trap focus, Esc closes.
5. One primary button per view; destructive actions confirmed.
6. Numbers `tabular-nums` and `en-IN`; dates IST.
7. The Daily Dispatch workflow and UX are untouched.
