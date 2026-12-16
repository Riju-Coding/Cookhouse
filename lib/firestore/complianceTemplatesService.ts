import {
  phase5AddDoc,
  phase5DeleteDoc,
  phase5GetDoc,
  phase5GetDocs,
  phase5SetDoc,
} from "@/lib/legacy-phase5-client"

// ─── Template Types ─────────────────────────────────────────────
export type ComplianceTemplateType = 
  | 'kitchen_readiness'   // Batch-wise temp recording when food leaves kitchen
  | 'dispatch'            // Vehicle condition + qty + temp at dispatch
  | 'service_point'       // Temp recording when food service starts at company
  | 'general_checklist'   // Classic yes/no, text, photo questions

export type ComplianceFrequency = 
  | 'per_batch' 
  | 'per_dispatch' 
  | 'per_service' 
  | 'daily' 
  | 'weekly' 
  | 'monthly' 
  | 'custom'

// ─── Vehicle Condition Check (configurable per vendor) ──────────
export interface VehicleCheckField {
  id: string               // e.g. 'hygiene', 'fuel_level', 'tire_condition'
  label: string            // e.g. 'Vehicle Hygiene'
  type: 'yes_no' | 'rating' | 'text'  // How supervisor answers
  isRequired: boolean
}

// ─── Main Template Interface ────────────────────────────────────
export interface ComplianceTemplate {
  id: string
  name: string
  type: ComplianceTemplateType
  vendorId: string
  companyId?: string        // Optional for kitchen_readiness (applies to all companies)
  buildingId?: string
  cafetariaId?: string
  areaId?: string
  frequency: ComplianceFrequency
  assignedRole: string      // roleId
  menuSourceType?: 'combined' | 'company'   // Which menu to pull items from
  serviceId?: string                        // Filter menu items by service
  subServiceId?: string                     // Filter menu items by sub-service
  scopeMode?: 'food_service' | 'hotel_facility' // Food Service vs Hotel/Facility/Housekeeping
  department?: string                       // Hotel Department (e.g. Housekeeping, Front Office)
  category?: string                         // Inspection Category / Area
  vehicleCheckFields?: VehicleCheckField[]  // For dispatch type only
  status: 'active' | 'inactive'
  createdAt?: any
  updatedAt?: any
}

const COLLECTION_NAME = 'complianceTemplates'

export const complianceTemplatesService = {
  getAll: async (): Promise<ComplianceTemplate[]> => {
    return phase5GetDocs<ComplianceTemplate>(COLLECTION_NAME, undefined, { field: 'name', dir: 'asc' })
  },

  getById: async (id: string): Promise<ComplianceTemplate | null> => {
    return phase5GetDoc<ComplianceTemplate>(COLLECTION_NAME, id)
  },

  getByType: async (type: ComplianceTemplateType): Promise<ComplianceTemplate[]> => {
    return phase5GetDocs<ComplianceTemplate>(
      COLLECTION_NAME,
      [{ field: 'type', operator: '==', value: type }],
      { field: 'name', dir: 'asc' }
    )
  },

  getByVendor: async (vendorId: string): Promise<ComplianceTemplate[]> => {
    return phase5GetDocs<ComplianceTemplate>(
      COLLECTION_NAME,
      [{ field: 'vendorId', operator: '==', value: vendorId }],
      { field: 'name', dir: 'asc' }
    )
  },

  add: async (data: Omit<ComplianceTemplate, 'id' | 'createdAt' | 'updatedAt'>) => {
    const id = await phase5AddDoc(COLLECTION_NAME, {
      ...data,
      status: data.status || 'active',
    })
    return { id }
  },

  update: async (id: string, data: Partial<Omit<ComplianceTemplate, 'id'>>) => {
    await phase5SetDoc(COLLECTION_NAME, id, data as Record<string, any>, { merge: true })
  },

  delete: async (id: string) => {
    await phase5DeleteDoc(COLLECTION_NAME, id)
  },
}
