/**
 * INhouseFM workspace kit — the shared building blocks every admin page uses,
 * so Stock, Compliances, Ticketing, etc. look like one platform.
 *
 *   <WorkspacePageShell>
 *     <WorkspaceHeader title="Suppliers" icon={Users} recordCount={rows.length} cache={cacheMeta}
 *       onRefresh={reload} refreshing={refreshing} onCreate={openNew} createLabel="New Supplier" />
 *     <KpiMetricStrip metrics={[...]} />
 *     <FilterToolbar search={q} onSearchChange={setQ} activeFilters={chips} onClearAll={reset} />
 *     <WorkspaceTableCard loading={loading} refreshing={refreshing} isEmpty={!rows.length}>
 *       <table className={WORKSPACE_TABLE_CLASSES.table}>…</table>
 *     </WorkspaceTableCard>
 *   </WorkspacePageShell>
 *
 * First load: render <WorkspaceSkeleton /> instead of a "Loading..." text.
 */
export { WorkspacePageShell, WorkspaceHeader, type WorkspaceHeaderProps } from "./workspace-page-shell"
export { KpiMetricStrip, type KpiMetric } from "./kpi-metric-strip"
export { FilterToolbar, type ActiveFilterChip } from "./filter-toolbar"
export { WorkspaceTableCard, WORKSPACE_TABLE_CLASSES } from "./workspace-table-card"
export { EmptyStatePanel } from "./empty-state-panel"
export { StatusPill } from "./status-pill"
export {
  ShimmerBlock,
  WorkspaceSkeleton,
  WorkspaceHeaderSkeleton,
  KpiStripSkeleton,
  FilterToolbarSkeleton,
  TableRowsSkeleton,
} from "./skeletons"
export { TopFetchProgressBar } from "./top-fetch-progress-bar"
export { useAsyncAction, runGuardedAction, type AsyncActionState } from "./use-async-action"
export { useLegacyCacheMeta } from "./use-legacy-cache-meta"
export { describeCacheStatus, readCacheMetaFromHeaders, type WorkspaceCacheMeta, type WorkspaceDataSource, type CacheBadgeView } from "./cache-status"
export { resolveWorkspaceBreadcrumbs, resolveWorkspaceNavItem, type WorkspaceCrumb } from "./breadcrumbs"
export { TONE_CLASSES, statusTone, type WorkspaceTone } from "./tones"
