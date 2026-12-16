import {
  phase5AddDoc,
  phase5DeleteDoc,
  phase5GetDocs,
  phase5UpdateDoc,
} from "@/lib/legacy-phase5-client"

export type QuestionType = 'yes_no' | 'text' | 'number' | 'photo';

export interface ComplianceSubForm {
  id: string;
  formId: string;
  question: string;
  type: QuestionType;
  isRequired: boolean;
  isPhotoRequired: boolean;
  order: number;
  createdAt?: any;
}

export const complianceSubFormsService = {
  getByFormId: async (formId: string): Promise<ComplianceSubForm[]> => {
    return phase5GetDocs<ComplianceSubForm>(
      'complianceSubForms',
      [{ field: 'formId', operator: '==', value: formId }],
      { field: 'order', dir: 'asc' }
    );
  },

  add: async (data: Omit<ComplianceSubForm, 'id' | 'createdAt'>) => {
    const id = await phase5AddDoc('complianceSubForms', data as Record<string, any>);
    return { id };
  },

  update: async (id: string, data: Partial<Omit<ComplianceSubForm, 'id'>>) => {
    await phase5UpdateDoc('complianceSubForms', id, data as Record<string, any>);
  },

  delete: async (id: string) => {
    await phase5DeleteDoc('complianceSubForms', id);
  },
}
