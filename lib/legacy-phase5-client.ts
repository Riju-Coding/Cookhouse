import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit as fsLimit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type QueryConstraint,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { bestEffortMirror, legacyIamFetch } from "@/lib/legacy-iam-client";
import { phase3MatchesFilter, type Phase3Filter, type Phase3Sort } from "@/lib/legacy-phase3-client";
import { toSafeDate } from "@/lib/legacy-phase4-client";

export type Phase5Filter = Phase3Filter;
export type Phase5Sort = Phase3Sort;

export { toSafeDate };

export function toFirestoreTimestamp(val: any): Timestamp {
  if (val instanceof Timestamp) return val;
  if (typeof val?.toDate === "function" && typeof val?.toMillis === "function") return val as Timestamp;
  const d = toSafeDate(val) || new Date();
  return Timestamp.fromDate(d);
}

function getNested(obj: Record<string, any>, field: string): any {
  return field.split(".").reduce<any>((acc, k) => (acc != null ? acc[k] : undefined), obj);
}

function sortItems<T extends Record<string, any>>(items: T[], sort?: Phase5Sort): T[] {
  if (!sort) return items;
  const dir = sort.dir === "desc" ? -1 : 1;
  return [...items].sort((a, b) => {
    const va = getNested(a, sort.field);
    const vb = getNested(b, sort.field);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
    const da = toSafeDate(va);
    const dbDate = toSafeDate(vb);
    if (da && dbDate) return (da.getTime() - dbDate.getTime()) * dir;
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

export async function phase5GetDocs<T extends Record<string, any> = any>(
  collectionName: string,
  filters?: Phase5Filter[],
  sort?: Phase5Sort,
  opts?: { limit?: number }
): Promise<T[]> {
  if (typeof window !== "undefined") {
    try {
      const sp = new URLSearchParams({ collection: collectionName });
      if (opts?.limit) sp.set("limit", String(opts.limit));
      const res = await legacyIamFetch<{ items: T[] }>(`/api/v1/phase5/legacy?${sp.toString()}`);
      let items = Array.isArray(res?.items) ? res.items : [];
      if (filters && filters.length > 0) {
        items = items.filter((it) => filters.every((f) => phase3MatchesFilter(it, f)));
      }
      return sortItems(items, sort);
    } catch (err) {
      console.warn(`[Phase5 SQL] Falling back to Firestore for ${collectionName}.getDocs():`, err);
    }
  }

  const constraints: QueryConstraint[] = [];
  if (filters) {
    for (const f of filters) constraints.push(where(f.field, f.operator as any, f.value));
  }
  if (sort) constraints.push(orderBy(sort.field, sort.dir || "asc"));
  if (opts?.limit) constraints.push(fsLimit(opts.limit));
  const q = constraints.length ? query(collection(db, collectionName), ...constraints) : collection(db, collectionName);
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) }) as unknown as T);
}

export async function phase5GetDoc<T extends Record<string, any> = any>(
  collectionName: string,
  id: string
): Promise<T | null> {
  if (typeof window !== "undefined") {
    try {
      const res = await legacyIamFetch<{ item: T }>(
        `/api/v1/phase5/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`
      );
      return res?.item ?? null;
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.toLowerCase().includes("not found")) return null;
      console.warn(`[Phase5 SQL] Falling back to Firestore for ${collectionName}/${id}:`, err);
    }
  }

  const snap = await getDoc(doc(db, collectionName, id));
  return snap.exists() ? ({ id: snap.id, ...(snap.data() as Record<string, any>) } as unknown as T) : null;
}

export async function phase5AddDoc<T extends Record<string, any> = Record<string, any>>(
  collectionName: string,
  data: T,
  explicitId?: string
): Promise<string> {
  const cleaned = stripUndefinedDeep(data) || {};
  const res = await legacyIamFetch<{ id: string }>("/api/v1/phase5/legacy", {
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

export async function phase5SetDoc<T extends Record<string, any> = Record<string, any>>(
  collectionName: string,
  id: string,
  data: T,
  options?: { merge?: boolean }
): Promise<void> {
  const cleaned = stripUndefinedDeep(data) || {};
  const merge = Boolean(options?.merge);
  await legacyIamFetch(`/api/v1/phase5/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ data: cleaned, merge }),
  });
  await bestEffortMirror(() => {
    const ref = doc(db, collectionName, id);
    const payload = { ...cleaned, updatedAt: serverTimestamp() };
    return merge ? setDoc(ref, payload, { merge: true }) : setDoc(ref, payload);
  });
}

export async function phase5UpdateDoc<T extends Record<string, any> = Record<string, any>>(
  collectionName: string,
  id: string,
  data: Partial<T>
): Promise<void> {
  const cleaned = stripUndefinedDeep(data) || {};
  await legacyIamFetch(`/api/v1/phase5/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ data: cleaned }),
  });
  await bestEffortMirror(() =>
    updateDoc(doc(db, collectionName, id), { ...cleaned, updatedAt: serverTimestamp() })
  );
}

export async function phase5DeleteDoc(collectionName: string, id: string): Promise<void> {
  await legacyIamFetch(`/api/v1/phase5/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await bestEffortMirror(() => deleteDoc(doc(db, collectionName, id)));
}
