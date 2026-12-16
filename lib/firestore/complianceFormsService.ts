import {
  phase5AddDoc,
  phase5DeleteDoc,
  phase5GetDoc,
  phase5GetDocs,
  phase5UpdateDoc,
} from "@/lib/legacy-phase5-client"

export interface ComplianceForm {
  id: string;
  name: string;
  vendorId: string;
  companyId: string;
  buildingId: string;
  cafetariaId: string;
  areaId?: string;
  frequency: 'daily' | 'weekly' | 'monthly' | 'custom';
  assignedRole: string;
  status: 'active' | 'inactive';
  createdAt?: any;
  updatedAt?: any;
}

export const complianceFormsService = {
  getAll: async (): Promise<ComplianceForm[]> => {
    return phase5GetDocs<ComplianceForm>('complianceForms', undefined, { field: 'name', dir: 'asc' });
  },

  getById: async (id: string): Promise<ComplianceForm | null> => {
    return phase5GetDoc<ComplianceForm>('complianceForms', id);
  },

  add: async (data: Omit<ComplianceForm, 'id' | 'createdAt' | 'updatedAt'>) => {
    const id = await phase5AddDoc('complianceForms', {
      ...data,
      status: data.status || 'active',
    });
    return { id };
  },

  update: async (id: string, data: Partial<Omit<ComplianceForm, 'id'>>) => {
    await phase5UpdateDoc('complianceForms', id, data as Record<string, any>);
  },

  delete: async (id: string) => {
    await phase5DeleteDoc('complianceForms', id);
  },
}
