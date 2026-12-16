import { db } from "@/lib/firebase"
import {
  collection,
  getDocs,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  query,
  where,
  type Unsubscribe,
} from "firebase/firestore"
import { bestEffortMirror, legacyIamFetch } from "@/lib/legacy-iam-client"

export type UserType = "super_admin" | "vendor_staff" | "company_user" | "employee"

export interface AccessPath {
  id: string
  userType: UserType
  roleId?: string
  entityId?: string
  entityName?: string
  allowedRoutes: string[]
  deniedRoutes: string[]
  label: string
  status: "active" | "inactive"
  updatedAt: any
  updatedBy: string
  createdAt: any
}

const accessPathsCollection = collection(db, "access_paths")

function pollAccessPaths(
  fetcher: () => Promise<AccessPath[]>,
  callback: (paths: AccessPath[]) => void
): Unsubscribe {
  let cancelled = false
  const run = async () => {
    try {
      const data = await fetcher()
      if (!cancelled) callback(data)
    } catch {
      // Keep previous paths on transient poll error
    }
  }
  void run()
  const timer = setInterval(() => void run(), 30_000)
  return () => {
    cancelled = true
    clearInterval(timer)
  }
}

export const accessPathsService = {
  getAll: async (): Promise<AccessPath[]> => {
    try {
      const res = await legacyIamFetch<{ accessPaths: AccessPath[] }>("/api/v1/iam/legacy/access-paths")
      return res.accessPaths
    } catch {
      const snapshot = await getDocs(accessPathsCollection)
      return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }) as AccessPath)
    }
  },

  getByUserType: async (userType: UserType): Promise<AccessPath[]> => {
    try {
      const res = await legacyIamFetch<{ accessPaths: AccessPath[] }>(
        `/api/v1/iam/legacy/access-paths?userType=${encodeURIComponent(userType)}&status=active`
      )
      return res.accessPaths
    } catch {
      const q = query(accessPathsCollection, where("userType", "==", userType), where("status", "==", "active"))
      const snapshot = await getDocs(q)
      return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }) as AccessPath)
    }
  },

  getByEntity: async (userType: UserType, entityId: string): Promise<AccessPath[]> => {
    try {
      const res = await legacyIamFetch<{ accessPaths: AccessPath[] }>(
        `/api/v1/iam/legacy/access-paths?userType=${encodeURIComponent(userType)}&entityId=${encodeURIComponent(entityId)}&status=active`
      )
      return res.accessPaths
    } catch {
      const q = query(
        accessPathsCollection,
        where("userType", "==", userType),
        where("entityId", "==", entityId),
        where("status", "==", "active")
      )
      const snapshot = await getDocs(q)
      return snapshot.docs.map((d) => ({ id: d.id, ...d.data() }) as AccessPath)
    }
  },

  subscribe: (
    userType: UserType,
    entityId: string,
    callback: (paths: AccessPath[]) => void
  ): Unsubscribe => {
    return pollAccessPaths(() => accessPathsService.getByEntity(userType, entityId), callback)
  },

  subscribeByUserType: (
    userType: UserType,
    callback: (paths: AccessPath[]) => void
  ): Unsubscribe => {
    return pollAccessPaths(() => accessPathsService.getByUserType(userType), callback)
  },

  subscribeByRole: (
    roleId: string,
    callback: (paths: AccessPath[]) => void
  ): Unsubscribe => {
    return pollAccessPaths(async () => {
      const all = await accessPathsService.getAll()
      return all.filter((p) => p.status === "active" && (p as any).roleId === roleId)
    }, callback)
  },

  add: async (data: Omit<AccessPath, "id" | "createdAt" | "updatedAt">) => {
    const payload = { ...data, status: data.status || "active" }
    const created = await legacyIamFetch<{ accessPath: AccessPath; id: string }>("/api/v1/iam/legacy/access-paths", {
      method: "POST",
      body: JSON.stringify(payload),
    })
    await bestEffortMirror(() =>
      setDoc(doc(db, "access_paths", created.id), {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    )
    return { id: created.id }
  },

  update: async (id: string, data: Partial<Omit<AccessPath, "id">>) => {
    await legacyIamFetch(`/api/v1/iam/legacy/access-paths/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    })
    await bestEffortMirror(() =>
      updateDoc(doc(db, "access_paths", id), {
        ...data,
        updatedAt: serverTimestamp(),
      })
    )
  },

  delete: async (id: string) => {
    await legacyIamFetch(`/api/v1/iam/legacy/access-paths/${encodeURIComponent(id)}`, {
      method: "DELETE",
    })
    await bestEffortMirror(() => deleteDoc(doc(db, "access_paths", id)))
  },
}
