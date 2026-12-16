import { phase3AddDoc, phase3DeleteDoc, phase3GetDocs, phase3UpdateDoc } from "@/lib/legacy-phase3-client"

export interface Assignment {
  id: string;
  vendorId: string;
  companyId: string;
  buildingId: string;
  cafetariaId: string;
  kamId: string;
  supervisorIds: string[];
  staffIds: string[];
  expectedManpower?: number; // How many staff the vendor is expected to provide
  status: 'active' | 'inactive';
  createdAt?: any;
  updatedAt?: any;
}

export const assignmentsService = {
  getAll: async (): Promise<Assignment[]> => {
    return phase3GetDocs<Assignment>("assignments");
  },

  add: async (data: Omit<Assignment, 'id' | 'createdAt' | 'updatedAt'>) => {
    const id = await phase3AddDoc("assignments", {
      ...data,
      status: data.status || 'active',
    });
    return { id } as any;
  },

  update: async (id: string, data: Partial<Omit<Assignment, 'id'>>) => {
    return phase3UpdateDoc("assignments", id, data);
  },

  delete: async (id: string) => {
    return phase3DeleteDoc("assignments", id);
  },
}