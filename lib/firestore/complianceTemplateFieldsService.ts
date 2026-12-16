import {
  phase5AddDoc,
  phase5DeleteDoc,
  phase5GetDocs,
  phase5SetDoc,
} from "@/lib/legacy-phase5-client"

export type TemplateFieldType =
  | 'yes_no'
  | 'text'
  | 'number'
  | 'photo'
  | 'temperature'
  | 'quantity'
  | 'vehicle_select'
  | 'batch_number'
  | 'employee_select'
  | 'rating'
  | 'dropdown'

export type MeasurementUnit = '°C' | '°F' | 'kg' | 'g' | 'pcs' | 'litres' | 'ml' | 'plates' | 'portions'

export interface ComplianceTemplateField {
  id: string
  templateId: string
  question: string
  type: TemplateFieldType
  isRequired: boolean
  isPhotoRequired: boolean
  unit?: MeasurementUnit
  minValue?: number
  maxValue?: number
  options?: string[]
  order: number
  servicePhase?: 'before_service' | 'during_service' | 'after_service' | 'none'
  createdAt?: any
}

const COLLECTION_NAME = 'complianceTemplateFields'

export const complianceTemplateFieldsService = {
  getByTemplateId: async (templateId: string): Promise<ComplianceTemplateField[]> => {
    return phase5GetDocs<ComplianceTemplateField>(
      COLLECTION_NAME,
      [{ field: 'templateId', operator: '==', value: templateId }],
      { field: 'order', dir: 'asc' }
    )
  },

  add: async (data: Omit<ComplianceTemplateField, 'id' | 'createdAt'>) => {
    const id = await phase5AddDoc(COLLECTION_NAME, data as Record<string, any>)
    return { id }
  },

  update: async (id: string, data: Partial<Omit<ComplianceTemplateField, 'id'>>) => {
    await phase5SetDoc(COLLECTION_NAME, id, data as Record<string, any>, { merge: true })
  },

  delete: async (id: string) => {
    await phase5DeleteDoc(COLLECTION_NAME, id)
  },

  deleteByTemplateId: async (templateId: string) => {
    const fields = await complianceTemplateFieldsService.getByTemplateId(templateId)
    await Promise.all(fields.map(f => complianceTemplateFieldsService.delete(f.id)))
  },
}
