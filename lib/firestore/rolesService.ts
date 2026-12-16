import { db } from "@/lib/firebase"
import {
  collection,
  getDocs,
  getDoc,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  query,
  where,
} from "firebase/firestore"
import { bestEffortMirror, legacyIamFetch } from "@/lib/legacy-iam-client"

export type UserType = "super_admin" | "vendor_staff" | "company_user" | "employee"

export interface Role {
  id: string;
  name: string;
  key: string;
  userType: UserType;
  permissions: { [key: string]: boolean };
  status: 'active' | 'inactive';
  isSystem: boolean;
  entityId?: string | null;
  createdAt: any;
  updatedAt: any;
}

const rolesCollection = collection(db, 'roles')

export const rolesService = {
  getAll: async (): Promise<Role[]> => {
    try {
      const res = await legacyIamFetch<{ roles: Role[] }>("/api/v1/iam/legacy/roles");
      return res.roles;
    } catch {
      const snapshot = await getDocs(rolesCollection);
      return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Role));
    }
  },

  getByUserType: async (userType: UserType): Promise<Role[]> => {
    try {
      const res = await legacyIamFetch<{ roles: Role[] }>(
        `/api/v1/iam/legacy/roles?userType=${encodeURIComponent(userType)}`
      );
      return res.roles;
    } catch {
      const q = query(rolesCollection, where("userType", "==", userType));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Role));
    }
  },

  getByEntity: async (entityId: string | null): Promise<Role[]> => {
    try {
      const param = entityId === null ? "__null__" : entityId;
      const res = await legacyIamFetch<{ roles: Role[] }>(
        `/api/v1/iam/legacy/roles?entityId=${encodeURIComponent(param)}`
      );
      return res.roles;
    } catch {
      const q = query(rolesCollection, where("entityId", "==", entityId));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Role));
    }
  },

  getScopedRoles: async (userType: UserType, entityId: string | null): Promise<Role[]> => {
    try {
      const param = entityId === null ? "__null__" : entityId;
      const res = await legacyIamFetch<{ roles: Role[] }>(
        `/api/v1/iam/legacy/roles?userType=${encodeURIComponent(userType)}&entityId=${encodeURIComponent(param)}`
      );
      return res.roles;
    } catch {
      const q = query(
        rolesCollection,
        where("userType", "==", userType),
        where("entityId", "==", entityId)
      );
      const snapshot = await getDocs(q);
      return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Role));
    }
  },

  add: async (data: Omit<Role, 'id' | 'createdAt' | 'updatedAt'>) => {
    const payload = {
      ...data,
      userType: data.userType || 'super_admin',
      isSystem: data.isSystem || false,
      status: data.status || 'active',
    };
    const created = await legacyIamFetch<{ role: Role; id: string }>("/api/v1/iam/legacy/roles", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await bestEffortMirror(() =>
      setDoc(doc(db, 'roles', created.id), {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    return { id: created.id };
  },

  update: async (id: string, data: Partial<Omit<Role, 'id'>>) => {
    await legacyIamFetch(`/api/v1/iam/legacy/roles/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    await bestEffortMirror(() =>
      updateDoc(doc(db, 'roles', id), {
        ...data,
        updatedAt: serverTimestamp(),
      })
    );
  },

  delete: async (id: string) => {
    await legacyIamFetch(`/api/v1/iam/legacy/roles/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await bestEffortMirror(async () => {
      const docRef = doc(db, 'roles', id);
      const roleDoc = await getDoc(docRef);
      if (roleDoc.exists() && !roleDoc.data()?.isSystem) {
        await deleteDoc(docRef);
      }
    });
  },
}
