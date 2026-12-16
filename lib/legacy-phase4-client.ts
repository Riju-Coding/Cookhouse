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
  arrayUnion,
  type QueryConstraint,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { bestEffortMirror, legacyIamFetch } from "@/lib/legacy-iam-client";
import { phase3MatchesFilter, type Phase3Filter, type Phase3Sort } from "@/lib/legacy-phase3-client";

export type Phase4Filter = Phase3Filter;
export type Phase4Sort = Phase3Sort;

export function toSafeDate(val: any): Date | null {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  if (typeof val?.toDate === "function") {
    const d = val.toDate();
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof val?.seconds === "number") {
    const d = new Date(val.seconds * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

function getNested(obj: Record<string, any>, field: string): any {
  return field.split(".").reduce<any>((acc, k) => (acc != null ? acc[k] : undefined), obj);
}

function sortItems<T extends Record<string, any>>(items: T[], sort?: Phase4Sort): T[] {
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

export async function phase4GetDocs<T extends Record<string, any> = any>(
  collectionName: string,
  filters?: Phase4Filter[],
  sort?: Phase4Sort,
  opts?: { limit?: number; sinceIso?: string; untilIso?: string }
): Promise<T[]> {
  if (typeof window !== "undefined") {
    try {
      const sp = new URLSearchParams({ collection: collectionName });
      if (opts?.limit) sp.set("limit", String(opts.limit));
      if (opts?.sinceIso) sp.set("sinceIso", opts.sinceIso);
      if (opts?.untilIso) sp.set("untilIso", opts.untilIso);

      const res = await legacyIamFetch<{ items: T[] }>(`/api/v1/phase4/legacy?${sp.toString()}`);
      let items = Array.isArray(res?.items) ? res.items : [];
      if (filters && filters.length > 0) {
        items = items.filter((it) => filters.every((f) => phase3MatchesFilter(it, f)));
      }
      return sortItems(items, sort);
    } catch (err) {
      console.warn(`[Phase4 SQL] Falling back to Firestore for ${collectionName}.getDocs():`, err);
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

export async function phase4GetDoc<T extends Record<string, any> = any>(
  collectionName: string,
  id: string
): Promise<T | null> {
  if (typeof window !== "undefined") {
    try {
      const res = await legacyIamFetch<{ item: T }>(
        `/api/v1/phase4/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`
      );
      return res?.item ?? null;
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.toLowerCase().includes("not found")) return null;
      console.warn(`[Phase4 SQL] Falling back to Firestore for ${collectionName}/${id}:`, err);
    }
  }

  const snap = await getDoc(doc(db, collectionName, id));
  return snap.exists() ? ({ id: snap.id, ...(snap.data() as Record<string, any>) } as unknown as T) : null;
}

export async function phase4AddDoc<T extends Record<string, any> = Record<string, any>>(
  collectionName: string,
  data: T,
  explicitId?: string
): Promise<string> {
  const cleaned = stripUndefinedDeep(data) || {};
  const res = await legacyIamFetch<{ id: string }>("/api/v1/phase4/legacy", {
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

export async function phase4SetDoc<T extends Record<string, any> = Record<string, any>>(
  collectionName: string,
  id: string,
  data: T,
  options?: { merge?: boolean }
): Promise<void> {
  const cleaned = stripUndefinedDeep(data) || {};
  const merge = Boolean(options?.merge);
  await legacyIamFetch(`/api/v1/phase4/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify({ data: cleaned, merge }),
  });
  await bestEffortMirror(() => {
    const ref = doc(db, collectionName, id);
    const payload = { ...cleaned, updatedAt: serverTimestamp() };
    return merge ? setDoc(ref, payload, { merge: true }) : setDoc(ref, payload);
  });
}

export async function phase4UpdateDoc<T extends Record<string, any> = Record<string, any>>(
  collectionName: string,
  id: string,
  data: Partial<T>
): Promise<void> {
  const cleaned = stripUndefinedDeep(data) || {};
  await legacyIamFetch(`/api/v1/phase4/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ data: cleaned }),
  });
  await bestEffortMirror(() =>
    updateDoc(doc(db, collectionName, id), { ...cleaned, updatedAt: serverTimestamp() })
  );
}

export async function phase4DeleteDoc(collectionName: string, id: string): Promise<void> {
  await legacyIamFetch(`/api/v1/phase4/legacy/${encodeURIComponent(collectionName)}/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  await bestEffortMirror(() => deleteDoc(doc(db, collectionName, id)));
}

export async function phase4AppendLoginSessionArrays(
  sessionId: string,
  payload: {
    selfies?: unknown[];
    completedBreaks?: unknown[];
    status?: string;
    currentBreak?: unknown;
  }
): Promise<void> {
  await legacyIamFetch(`/api/v1/phase4/legacy/login-sessions/${encodeURIComponent(sessionId)}/append`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  await bestEffortMirror(() => {
    const fsPatch: Record<string, any> = { lastHeartbeat: serverTimestamp() };
    if (payload.status !== undefined) fsPatch.status = payload.status;
    if (payload.currentBreak !== undefined) fsPatch.currentBreak = payload.currentBreak;
    if (payload.selfies?.length) fsPatch.selfies = arrayUnion(...payload.selfies);
    if (payload.completedBreaks?.length) fsPatch.completedBreaks = arrayUnion(...payload.completedBreaks);
    return updateDoc(doc(db, "login_sessions", sessionId), fsPatch);
  });
}

export async function phase4GetLoginSessionLogs<T = any>(
  sessionId: string,
  logType: "activity_logs" | "screenshots",
  limit = 200
): Promise<T[]> {
  if (typeof window !== "undefined") {
    try {
      const res = await legacyIamFetch<{ items: T[] }>(
        `/api/v1/phase4/legacy/login-sessions/${encodeURIComponent(sessionId)}/logs?type=${encodeURIComponent(logType)}&limit=${limit}`
      );
      return Array.isArray(res?.items) ? res.items : [];
    } catch (err) {
      console.warn(`[Phase4 SQL] Falling back to Firestore for login_sessions/${sessionId}/${logType}:`, err);
    }
  }
  const snap = await getDocs(
    query(collection(db, "login_sessions", sessionId, logType), orderBy("serverTime", "desc"), fsLimit(limit))
  );
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>) }) as unknown as T);
}

export async function phase4AddLoginSessionLog(
  sessionId: string,
  logType: "activity_logs" | "screenshots",
  data: Record<string, any>
): Promise<string> {
  const cleaned = stripUndefinedDeep(data) || {};
  const res = await legacyIamFetch<{ id: string }>(
    `/api/v1/phase4/legacy/login-sessions/${encodeURIComponent(sessionId)}/logs`,
    {
      method: "POST",
      body: JSON.stringify({ type: logType, data: cleaned }),
    }
  );
  await bestEffortMirror(() =>
    setDoc(doc(db, "login_sessions", sessionId, logType, res.id), {
      ...cleaned,
      serverTime: serverTimestamp(),
    })
  );
  return res.id;
}
