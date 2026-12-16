export type OrgType = "PLATFORM_OPERATOR" | "VENDOR" | "CLIENT";

export interface QueryResultRow {
  [column: string]: unknown;
}

export interface QueryResult<T extends QueryResultRow = QueryResultRow> {
  rows: T[];
  rowCount: number;
}

export interface SqlClient {
  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
}

export interface TenantContext {
  tenantId: string;
  userId: string;
  orgType: OrgType;
  membershipId: string;
  roleSlugs: string[];
  permissions: Set<string>;
  scopedLocationIds: string[];
  traceId: string;
  ipAddress?: string;
  userAgent?: string;
}
