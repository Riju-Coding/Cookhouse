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
  orderBy,
  where
} from "firebase/firestore"
import { bestEffortMirror, legacyIamFetch } from "@/lib/legacy-iam-client"

export type UserType = "super_admin" | "vendor_staff" | "company_user" | "employee"

export interface User {
  id: string;
  name: string;
  email: string;
  phone: string;
  userType: UserType;
  roleId: string;
  roleKey: string;
  vendorId: string;
  canApproveRequests?: boolean;
  canApproveStructureRequests?: boolean;
  canRequestChanges?: boolean;
  canRequestMealPlanAssignment?: boolean;
  canRequestStructureUpdates?: boolean;
  canCutStructureItems?: boolean;
  allowHoAttendance?: boolean;
  canViewTickets?: boolean;
  canResolveTickets?: boolean;
  requirePhotoForTicketResolution?: boolean;
  canManageQRLinks?: boolean;
  departments?: string[];
  receiveFeedbackEmails?: boolean;
  canAccessVendorSOP?: boolean;
  canAccessTemperature?: boolean;
  canAccessFefo?: boolean;
  canSetSiteLocation?: boolean;
  companyIds: string[];
  buildingIds: string[];
  cafeteriaIds: string[];
  officeLocation?: {
    address: string;
    latitude: number;
    longitude: number;
    radius: number;
  };
  assignedShifts?: {
    cafeteriaId: string;
    shiftId: string;
    workDays: string[];
    workType: 'Remote' | 'On-site' | 'Hybrid';
  }[];
  assignedBreaks?: {
    name: string;
    durationMinutes: number;
  }[];
  complianceDocuments?: {
    type: 'Police Verification' | 'Medical Certificate' | 'Other';
    url: string;
    issueDate?: any;
    expiryDate?: any;
    status: 'valid' | 'expired' | 'pending';
  }[];
  managerId: string;
  status: 'active' | 'inactive';
  registeredDeviceId?: string;
  registeredDeviceModel?: string;
  registeredDeviceAt?: any;
  devices?: Record<string, {
    pushToken: string;
    deviceModel: string;
    platform: string;
    updatedAt: any;
  }>;
  fcmToken?: string;
  tokenUpdatedAt?: any;
  createdAt?: any;
  updatedAt?: any;
}

const usersCollection = collection(db, 'users')

export const usersService = {
  getAll: async (): Promise<User[]> => {
    try {
      const res = await legacyIamFetch<{ users: User[] }>("/api/v1/iam/legacy/users");
      return res.users;
    } catch {
      const q = query(usersCollection, orderBy("name"));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as User));
    }
  },

  getByVendor: async (vendorId: string): Promise<User[]> => {
    try {
      const res = await legacyIamFetch<{ users: User[] }>(
        `/api/v1/iam/legacy/users?vendorId=${encodeURIComponent(vendorId)}`
      );
      return res.users;
    } catch {
      const q = query(usersCollection, where("vendorId", "==", vendorId), orderBy("name"));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as User));
    }
  },

  getByCompany: async (companyId: string): Promise<User[]> => {
    try {
      const res = await legacyIamFetch<{ users: User[] }>(
        `/api/v1/iam/legacy/users?companyId=${encodeURIComponent(companyId)}`
      );
      return res.users;
    } catch {
      const q = query(usersCollection, where("companyIds", "array-contains", companyId), orderBy("name"));
      const snapshot = await getDocs(q);
      return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as User));
    }
  },

  add: async (data: Omit<User, 'id' | 'createdAt' | 'updatedAt'>) => {
    const payload = { ...data, status: data.status || 'active' };
    const created = await legacyIamFetch<{ user: User; id: string }>("/api/v1/iam/legacy/users", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await bestEffortMirror(() =>
      setDoc(doc(db, 'users', created.id), {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    return { id: created.id };
  },

  update: async (id: string, data: Partial<Omit<User, 'id'>>) => {
    await legacyIamFetch(`/api/v1/iam/legacy/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    await bestEffortMirror(() =>
      updateDoc(doc(db, 'users', id), {
        ...data,
        updatedAt: serverTimestamp(),
      })
    );
  },

  delete: async (id: string) => {
    await legacyIamFetch(`/api/v1/iam/legacy/users/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await bestEffortMirror(() => deleteDoc(doc(db, 'users', id)));
  },
}
