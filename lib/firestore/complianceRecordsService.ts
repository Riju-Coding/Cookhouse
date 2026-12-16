import {
  phase5AddDoc,
  phase5DeleteDoc,
  phase5GetDoc,
  phase5GetDocs,
  phase5UpdateDoc,
} from "@/lib/legacy-phase5-client"
import type { ComplianceTemplateType } from "./complianceTemplatesService"

export interface ComplianceRecordItem {
  menuItemId: string
  menuItemName: string
  mealPlanId?: string
  mealPlanName?: string
  subMealPlanId?: string
  subMealPlanName?: string
  temperature?: number
  temperatureUnit?: '°C' | '°F'
  quantity?: number
  quantityUnit?: string
  receivingQty?: number
  receivingTemp?: number
  receivedBy?: string
  receivedByEmployeeId?: string
  photoUrl?: string
  notes?: string
}

export interface VehicleConditionSnapshot {
  hygiene: 'hygienic' | 'unhygienic'
  fuelSufficient: boolean
  checks: Record<string, boolean | string | number>
  notes?: string
  photoUrls?: string[]
}

export interface ComplianceAnswer {
  fieldId: string
  value: string | number | boolean
  photoUrl?: string
}

export type ComplianceRecordStatus = 'draft' | 'submitted' | 'approved' | 'flagged' | 'rejected'

export interface ComplianceRecord {
  id: string
  templateId: string
  templateName?: string
  templateType: ComplianceTemplateType
  vendorId: string
  vendorName?: string
  companyId?: string
  companyName?: string
  buildingId?: string
  buildingName?: string
  cafetariaId?: string
  areaId?: string
  date: string
  shift?: 'morning' | 'afternoon' | 'evening'
  batchNumber?: string
  vehicleId?: string
  vehicleNumber?: string
  vehicleCondition?: VehicleConditionSnapshot
  items: ComplianceRecordItem[]
  answers: ComplianceAnswer[]
  status: ComplianceRecordStatus
  submittedBy?: string
  submittedByName?: string
  approvedBy?: string
  approvedByName?: string
  approvalNotes?: string
  geoLocation?: { lat: number; lng: number }
  createdAt?: any
  updatedAt?: any
}

const COLLECTION_NAME = 'complianceRecords'

export const complianceRecordsService = {
  getAll: async (): Promise<ComplianceRecord[]> => {
    return phase5GetDocs<ComplianceRecord>(COLLECTION_NAME, undefined, { field: 'date', dir: 'desc' })
  },

  getById: async (id: string): Promise<ComplianceRecord | null> => {
    return phase5GetDoc<ComplianceRecord>(COLLECTION_NAME, id)
  },

  getByDateRange: async (
    vendorId: string,
    startDate: string,
    endDate: string
  ): Promise<ComplianceRecord[]> => {
    return phase5GetDocs<ComplianceRecord>(
      COLLECTION_NAME,
      [
        { field: 'vendorId', operator: '==', value: vendorId },
        { field: 'date', operator: '>=', value: startDate },
        { field: 'date', operator: '<=', value: endDate },
      ],
      { field: 'date', dir: 'desc' }
    )
  },

  getByCompanyBuilding: async (
    companyId: string,
    buildingId: string,
    date?: string
  ): Promise<ComplianceRecord[]> => {
    const filters: any[] = [
      { field: 'companyId', operator: '==', value: companyId },
      { field: 'buildingId', operator: '==', value: buildingId },
    ]
    if (date) filters.push({ field: 'date', operator: '==', value: date })
    const items = await phase5GetDocs<ComplianceRecord>(
      COLLECTION_NAME,
      filters,
      { field: 'date', dir: 'desc' }
    )
    return date ? items : items.slice(0, 50)
  },

  getByTemplate: async (templateId: string): Promise<ComplianceRecord[]> => {
    const items = await phase5GetDocs<ComplianceRecord>(
      COLLECTION_NAME,
      [{ field: 'templateId', operator: '==', value: templateId }],
      { field: 'date', dir: 'desc' }
    )
    return items.slice(0, 100)
  },

  getRecent: async (count: number = 50): Promise<ComplianceRecord[]> => {
    return phase5GetDocs<ComplianceRecord>(
      COLLECTION_NAME,
      undefined,
      { field: 'date', dir: 'desc' },
      { limit: count }
    )
  },

  getPending: async (): Promise<ComplianceRecord[]> => {
    const all = await phase5GetDocs<ComplianceRecord>(COLLECTION_NAME, undefined, { field: 'date', dir: 'desc' })
    const records = all.filter(r => r.status === 'submitted' || r.status === 'flagged')
    return records.sort((a, b) => {
      const timeA = a.date ? new Date(a.date).getTime() : 0
      const timeB = b.date ? new Date(b.date).getTime() : 0
      return timeB - timeA
    })
  },

  updateStatus: async (
    id: string,
    status: ComplianceRecordStatus,
    approvedBy?: string,
    approvedByName?: string,
    approvalNotes?: string
  ) => {
    await phase5UpdateDoc(COLLECTION_NAME, id, {
      status,
      ...(approvedBy ? { approvedBy } : {}),
      ...(approvedByName ? { approvedByName } : {}),
      ...(approvalNotes ? { approvalNotes } : {}),
    })
  },

  add: async (data: Omit<ComplianceRecord, 'id' | 'createdAt' | 'updatedAt'>) => {
    const id = await phase5AddDoc(COLLECTION_NAME, {
      ...data,
      status: data.status || 'submitted',
    })
    return { id }
  },

  update: async (id: string, data: Partial<Omit<ComplianceRecord, 'id'>>) => {
    await phase5UpdateDoc(COLLECTION_NAME, id, data as Record<string, any>)
  },

  delete: async (id: string) => {
    await phase5DeleteDoc(COLLECTION_NAME, id)
  },
}

export function generateBatchNumber(
  companyName: string,
  buildingName: string,
  mealPlanName: string,
  subMealPlanName: string
): string {
  const shortCompany = companyName.replace(/[^a-zA-Z0-9]/g, '').substring(0, 4).toUpperCase()
  const shortBuilding = buildingName.replace(/[^a-zA-Z0-9]/g, '').substring(0, 3).toUpperCase()
  const shortMP = mealPlanName.replace(/[^a-zA-Z0-9]/g, '').substring(0, 3).toUpperCase()
  const shortSMP = subMealPlanName.replace(/[^a-zA-Z0-9]/g, '').substring(0, 3).toUpperCase()
  const random = Math.random().toString(36).substring(2, 6).toUpperCase()
  const dateStr = new Date().toISOString().slice(2, 10).replace(/-/g, '')

  return `${shortCompany}-${shortBuilding}-${shortMP}-${shortSMP}-${dateStr}-${random}`
}
