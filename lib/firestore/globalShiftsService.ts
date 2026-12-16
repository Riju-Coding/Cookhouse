import { phase4AddDoc, phase4DeleteDoc, phase4GetDocs, phase4UpdateDoc } from "@/lib/legacy-phase4-client"

export interface GlobalShift {
  id: string;
  name: string;
  startTime: string; // e.g. "09:00"
  endTime: string;   // e.g. "18:00"
  createdAt?: any;
  updatedAt?: any;
}

export const globalShiftsService = {
  getAll: async (): Promise<GlobalShift[]> => {
    return phase4GetDocs<GlobalShift>("global_shifts", undefined, { field: "name", dir: "asc" });
  },

  add: async (data: Omit<GlobalShift, 'id' | 'createdAt' | 'updatedAt'>) => {
    const id = await phase4AddDoc("global_shifts", data as Record<string, any>);
    return { id };
  },

  update: async (id: string, data: Partial<Omit<GlobalShift, 'id'>>) => {
    await phase4UpdateDoc("global_shifts", id, data as Record<string, any>);
  },

  delete: async (id: string) => {
    await phase4DeleteDoc("global_shifts", id);
  },
}
