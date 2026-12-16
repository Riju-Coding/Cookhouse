import { phase3AddDoc, phase3DeleteDoc, phase3GetDoc, phase3GetDocs, phase3UpdateDoc } from "@/lib/legacy-phase3-client";

export type VendorLocationType =
  | "base_kitchen"
  | "head_office"
  | "commissary"
  | "warehouse"
  | "bakery_unit";

export interface VendorLocation {
  id: string;
  vendorId: string;
  vendorName: string;
  name: string;
  locationType: VendorLocationType;
  address: string;
  latitude: number;
  longitude: number;
  radius: number; // in meters (for geofence verification)
  fssaiLicenseNumber?: string;
  departments: string[];
  contactPerson?: string;
  contactPhone?: string;
  isPrimaryHq: boolean;
  status: "active" | "inactive";
  createdAt?: any;
  updatedAt?: any;
}

const COLLECTION_NAME = "vendorLocations";

export const DEFAULT_DEPARTMENTS = [
  "Main Kitchen",
  "Cutting Section",
  "Dry Stores",
  "Walk-in Chiller / Cold Room",
  "Deep Freeze Storage",
  "Pot Wash & Dishwashing",
  "Packaging & Dispatch",
  "Staff Changing / Locker Room",
  "Gas Bank (PNG / LPG)",
  "ETP & RO Plant",
];

export const vendorLocationsService = {
  getAll: async (): Promise<VendorLocation[]> => {
    return phase3GetDocs<VendorLocation>(COLLECTION_NAME, undefined, { field: "name", dir: "asc" });
  },

  getByVendorId: async (vendorId: string): Promise<VendorLocation[]> => {
    return phase3GetDocs<VendorLocation>(COLLECTION_NAME, [{ field: "vendorId", operator: "==", value: vendorId }]);
  },

  getById: async (id: string): Promise<VendorLocation | null> => {
    return phase3GetDoc<VendorLocation>(COLLECTION_NAME, id);
  },

  add: async (data: Omit<VendorLocation, "id" | "createdAt" | "updatedAt">) => {
    const payload = {
      ...data,
      radius: Number(data.radius) || 150,
      departments: data.departments?.length ? data.departments : DEFAULT_DEPARTMENTS,
      status: data.status || "active",
    };
    return phase3AddDoc(COLLECTION_NAME, payload);
  },

  update: async (id: string, data: Partial<Omit<VendorLocation, "id">>) => {
    return phase3UpdateDoc(COLLECTION_NAME, id, data);
  },

  delete: async (id: string) => {
    return phase3DeleteDoc(COLLECTION_NAME, id);
  },

  /**
   * Automatically ensures at least one primary location exists for a vendor
   * based on the vendor's primary HQ fields.
   */
  ensurePrimaryLocationForVendor: async (
    vendorId: string,
    vendorData: {
      name: string;
      address?: string;
      hqAddress?: string;
      hqLatitude?: number | null;
      hqLongitude?: number | null;
      hqRadius?: number;
      phone?: string;
      contactPerson?: string;
    }
  ): Promise<VendorLocation | null> => {
    const existing = await vendorLocationsService.getByVendorId(vendorId);
    if (existing.length > 0) {
      return existing[0];
    }

    const lat = vendorData.hqLatitude || 28.4986; // Default to Gurgaon if unset
    const lng = vendorData.hqLongitude || 77.0878;
    const addr =
      vendorData.hqAddress ||
      vendorData.address ||
      "Plot No 30, Sector 18 HSIIDC, Udyog Vihar, Gurugram, Haryana 122008";

    const newLocPayload: Omit<VendorLocation, "id" | "createdAt" | "updatedAt"> = {
      vendorId,
      vendorName: vendorData.name,
      name: `${vendorData.name} - Central Base Kitchen & HO`,
      locationType: "base_kitchen",
      address: addr,
      latitude: lat,
      longitude: lng,
      radius: vendorData.hqRadius || 150,
      departments: DEFAULT_DEPARTMENTS,
      contactPerson: vendorData.contactPerson || "",
      contactPhone: vendorData.phone || "",
      isPrimaryHq: true,
      status: "active",
    };

    const newId = await vendorLocationsService.add(newLocPayload);
    return { id: newId, ...newLocPayload };
  },
};
