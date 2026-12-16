import { phase3AddDoc, phase3DeleteDoc, phase3GetDocs, phase3UpdateDoc } from "@/lib/legacy-phase3-client"

export interface Cafeteria {
  id: string;
  name: string;
  companyId: string;
  buildingId: string;
  vendorId: string;
  status: 'active' | 'inactive';
  expectedManpower?: number;
  // Geo-fence fields for attendance
  latitude?: number;
  longitude?: number;
  radius?: number;           // metres (default 100)
  address?: string;          // reverse-geocoded or manually entered
  geoSetAt?: any;            // timestamp when location was set
  geoSetBy?: string;         // userId of who set it (admin or KAM)
  shifts?: {
    id: string;
    name: string;
    startTime: string; // e.g. "09:00"
    endTime: string;   // e.g. "18:00"
    breaks: {
      name: string;
      maxMinutes: number;
    }[];
  }[];
  createdAt?: any;
  updatedAt?: any;
}

export const cafeteriasService = {
  getAll: async (): Promise<Cafeteria[]> => {
    return phase3GetDocs<Cafeteria>("cafetarias", undefined, { field: "name", dir: "asc" });
  },

  add: async (data: Omit<Cafeteria, 'id' | 'createdAt' | 'updatedAt'>) => {
    const id = await phase3AddDoc("cafetarias", {
      ...data,
      status: data.status || 'active',
    });
    return { id } as any;
  },

  update: async (id: string, data: Partial<Omit<Cafeteria, 'id'>>) => {
    return phase3UpdateDoc("cafetarias", id, data);
  },

  delete: async (id: string) => {
    return phase3DeleteDoc("cafetarias", id);
  },
}