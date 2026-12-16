import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type QueryConstraint,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { bestEffortMirror, legacyIamFetch } from "@/lib/legacy-iam-client";

export interface Phase3Filter {
  field: string;
  operator: "==" | "!=" | "in" | "not-in" | "array-contains" | "array-contains-any" | ">" | ">=" | "<" | "<=";
  value: any;
}

export interface Phase3Sort {
  field: string;
  dir?: "asc" | "desc";
}

function getNested(obj: Record<string, any>, field: string): any {
  return field.split(".").reduce<any>((acc, k) => (acc != null ? acc[k] : undefined), obj);
}

export function phase3MatchesFilter(item: Record<string, any>, filter: Phase3Filter): boolean {
  const actual = getNested(item, filter.field);
  switch (filter.operator) {
    case "==":
      return actual === filter.value;
    case "!=":
      return actual !== filter.value;
    case "in":
      return Array.isArray(filter.value) && filter.value.includes(actual);
    case "not-in":
      return Array.isArray(filter.value) && !filter.value.includes(actual);
    case "array-contains":
      return Array.isArray(actual) && actual.includes(filter.value);
    case "array-contains-any":
      return Array.isArray(actual) && Array.isArray(filter.value) && filter.value.some((v) => actual.includes(v));
    case ">":
      return actual > filter.value;
    case ">=":
      return actual >= filter.value;
    case "<":
      return actual < filter.value;
    case "<=":
      return actual <= filter.value;
    default:
      return true;
  }
}

function sortItems<T extends Record<string, any>>(items: T[], sort?: Phase3Sort): T[] {
  if (!sort) return items;
  const dir = sort.dir === "desc" ? -1 : 1;
  return [...items].sort((a, b) => {
    const va = getNested(a, sort.field);
    const vb = getNested(b, sort.field);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
    return String(va).localeCompare(String(vb)) * dir;
  });
}

function stripUndefinedDeep(val: any): any {
  if (val === undefined) return undefined;
  if (val === null || typeof val !== "object") return val;
  if (val instanceof Date || typeof val?.toDate === "function") return val;
  if (Array.isArray(val)) return val.map(stripUndefinedDeep).filter((v) => v !== undefined);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(val)) {
    if (v !== undefined) {
      const cleaned = stripUndefinedDeep(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
  }
  return out;
}

export async function phase3GetDocs<T extends Record<string, any> = any>(
  collectionName: string,
  filters?: Phase3Filter[],
  sort?: Phase3Sort
): Promise<T[]> {
  if (typeof window !== "undefined") {
    try {
      const res = await legacyIamFetch<{ items: T[] }>(
        `/api/v1/phase3/legacy?collection=${encodeURIComponent(collectionName)}`
      );
      let items = Array.isArray(res?.items) ? res.items : [];
      if (filters && filters.length > 0) {
        items = items.filter((it) => filters.every((f) => phase3MatchesFilter(it, f)));
      }
      return sortItems(items, sort);
    } catch (err) {
      console.warn(`[Phase3 SQL] Falling back to Firestore for ${collectionName}.getDocs():`, err);
    }
  }

  const constraints: QueryConstraint[] = [];
  if (filters) {
    for (const f of filters) constraints.push(where(f.field, f.operator as any, f.value));
  }
  if (sort) constraints.push(orderBy(sort.field, sort.dir || "asc"));
  const q = constraints.length ? query(collection(db, collectionName), ...constraints) : collection(db, collectionName);
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) }) as unknown as T);
}

export async function phase3GetDoc<T extends Record<string, any> = any>(
  collectionName: string,
  id: string
): Promise<T | null> {
  if (typeof window !== "undefined") {
    try {
      const res = await legacyIamFetch<{ item: T }>(
        `/api/v1/phase3/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`
      );
      return res?.item ?? null;
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.toLowerCase().includes("not found")) return null;
      console.warn(`[Phase3 SQL] Falling back to Firestore for ${collectionName}/${id}:`, err);
    }
  }

  const snap = await getDoc(doc(db, collectionName, id));
  return snap.exists() ? ({ id: snap.id, ...(snap.data() as Record<string, any>) } as unknown as T) : null;
}

export async function phase3AddDoc<T extends Record<string, any> = Record<string, any>>(
  collectionName: string,
  data: T,
  explicitId?: string
): Promise<string> {
  const cleaned = stripUndefinedDeep(data) || {};
  const res = await legacyIamFetch<{ id: string }>("/api/v1/phase3/legacy", {
    method: "POST",
    body: JSON.stringify({ collection: collectionName, data: cleaned, ...(explicitId ? { id: explicitId } : {}) }),
  });
  await bestEffortMirror(() =>
    setDoc(doc(db, collectionName, res.id), {
      ...cleaned,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
  );
  return res.id;
}

export async function phase3SetDoc<T extends Record<string, any> = Record<string, any>>(
  collectionName: string,
  id: string,
  data: T,
  options?: { merge?: boolean }
): Promise<void> {
  const cleaned = stripUndefinedDeep(data) || {};
  const merge = Boolean(options?.merge);
  await legacyIamFetch(`/api/v1/phase3/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ data: cleaned, merge }),
  });
  await bestEffortMirror(() => {
    const ref = doc(db, collectionName, id);
    const payload = { ...cleaned, updatedAt: serverTimestamp() };
    return merge ? setDoc(ref, payload, { merge: true }) : setDoc(ref, payload);
  });
}

export async function phase3UpdateDoc<T extends Record<string, any> = Record<string, any>>(
  collectionName: string,
  id: string,
  data: Partial<T>
): Promise<void> {
  const cleaned = stripUndefinedDeep(data) || {};
  await legacyIamFetch(`/api/v1/phase3/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ data: cleaned }),
  });
  await bestEffortMirror(() =>
    updateDoc(doc(db, collectionName, id), { ...cleaned, updatedAt: serverTimestamp() })
  );
}

export async function phase3DeleteDoc(collectionName: string, id: string): Promise<void> {
  await legacyIamFetch(`/api/v1/phase3/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await bestEffortMirror(() => deleteDoc(doc(db, collectionName, id)));
}

export interface Phase3BatchWriteOp {
  op: "set" | "update" | "delete";
  collection: string;
  id: string;
  data?: Record<string, any>;
  merge?: boolean;
}

export async function phase3BatchCommit(ops: Phase3BatchWriteOp[]): Promise<void> {
  if (!ops.length) return;
  const sanitizedOps = ops.map((o) => ({
    ...o,
    ...(o.data ? { data: stripUndefinedDeep(o.data) } : {}),
  }));
  await legacyIamFetch("/api/v1/phase3/legacy/batch", {
    method: "POST",
    body: JSON.stringify({ ops: sanitizedOps }),
  });

  await bestEffortMirror(async () => {
    for (let i = 0; i < sanitizedOps.length; i += 400) {
      const chunk = sanitizedOps.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const op of chunk) {
        const ref = doc(db, op.collection, op.id);
        if (op.op === "delete") batch.delete(ref);
        else if (op.op === "update") batch.update(ref, { ...(op.data || {}), updatedAt: serverTimestamp() });
        else if (op.merge) batch.set(ref, { ...(op.data || {}), updatedAt: serverTimestamp() }, { merge: true });
        else batch.set(ref, { ...(op.data || {}), updatedAt: serverTimestamp() });
      }
      await batch.commit();
    }
  });
}
