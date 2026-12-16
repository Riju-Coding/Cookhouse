import { phase3AddDoc, phase3DeleteDoc, phase3GetDoc, phase3GetDocs, phase3UpdateDoc } from "@/lib/legacy-phase3-client"

export interface Area {
  id: string;
  name: string;
  description?: string;
  parentAreaId?: string; // For nested areas
  companyId?: string;
  buildingId?: string;
  cafeteriaId?: string;
  type: 'company' | 'building' | 'cafeteria' | 'sub-area'; // Type of entity this area belongs to
  status: 'active' | 'inactive';
  createdAt?: any;
  updatedAt?: any;
}

export const areasService = {
  getAll: async (): Promise<Area[]> => {
    return phase3GetDocs<Area>("areas", undefined, { field: "name", dir: "asc" });
  },

  getById: async (id: string): Promise<Area | null> => {
    return phase3GetDoc<Area>("areas", id);
  },

  getByParentId: async (parentAreaId: string): Promise<Area[]> => {
    return phase3GetDocs<Area>("areas", [{ field: "parentAreaId", operator: "==", value: parentAreaId }], { field: "name", dir: "asc" });
  },

  getByType: async (type: string): Promise<Area[]> => {
    return phase3GetDocs<Area>("areas", [{ field: "type", operator: "==", value: type }], { field: "name", dir: "asc" });
  },

  getByCompanyId: async (companyId: string): Promise<Area[]> => {
    return phase3GetDocs<Area>("areas", [{ field: "companyId", operator: "==", value: companyId }], { field: "name", dir: "asc" });
  },

  add: async (data: Omit<Area, 'id' | 'createdAt' | 'updatedAt'>) => {
    const id = await phase3AddDoc("areas", {
      ...data,
      status: data.status || 'active',
    });
    return { id } as any;
  },

  update: async (id: string, data: Partial<Omit<Area, 'id'>>) => {
    return phase3UpdateDoc("areas", id, data);
  },

  delete: async (id: string) => {
    return phase3DeleteDoc("areas", id);
  },
}
