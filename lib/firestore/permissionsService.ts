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
  orderBy
} from "firebase/firestore"
import { bestEffortMirror, legacyIamFetch } from "@/lib/legacy-iam-client"

export interface Permission {
  id: string;
  name: string;
  key: string;
  description: string;
  pageName: string;
  status: 'active' | 'inactive';
  createdAt: any;
  updatedAt: any;
}

const permissionsCollection = collection(db, 'permissions')

export const permissionsService = {
  getAll: async (): Promise<Permission[]> => {
    try {
      const res = await legacyIamFetch<{ permissions: Permission[] }>("/api/v1/iam/legacy/permissions");
      return res.permissions;
    } catch {
      const q = query(permissionsCollection, orderBy("pageName"), orderBy("name"));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Permission));
    }
  },

  add: async (data: Omit<Permission, 'id' | 'createdAt' | 'updatedAt'>) => {
    const payload = { ...data, status: data.status || 'active' };
    const created = await legacyIamFetch<{ permission: Permission; id: string }>("/api/v1/iam/legacy/permissions", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await bestEffortMirror(() =>
      setDoc(doc(db, 'permissions', created.id), {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    return { id: created.id };
  },

  update: async (id: string, data: Partial<Omit<Permission, 'id'>>) => {
    await legacyIamFetch(`/api/v1/iam/legacy/permissions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    await bestEffortMirror(() =>
      updateDoc(doc(db, 'permissions', id), {
        ...data,
        updatedAt: serverTimestamp(),
      })
    );
  },

  delete: async (id: string) => {
    await legacyIamFetch(`/api/v1/iam/legacy/permissions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await bestEffortMirror(() => deleteDoc(doc(db, 'permissions', id)));
  },
}
