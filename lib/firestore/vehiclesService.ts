import {
  phase5AddDoc,
  phase5DeleteDoc,
  phase5GetDoc,
  phase5GetDocs,
  phase5UpdateDoc,
} from "@/lib/legacy-phase5-client"

export type VehicleType = 'van' | 'truck' | 'bike' | 'car' | 'tempo' | 'other'
export type VehicleStatus = 'active' | 'maintenance' | 'inactive'

export interface Vehicle {
  id: string
  vehicleNumber: string
  vendorId: string
  type: VehicleType
  capacity?: string
  driverName?: string
  driverPhone?: string
  status: VehicleStatus
  lastInspectionDate?: string
  notes?: string
  createdAt?: any
  updatedAt?: any
}

const COLLECTION_NAME = 'vehicles'

export const vehiclesService = {
  getAll: async (): Promise<Vehicle[]> => {
    return phase5GetDocs<Vehicle>(COLLECTION_NAME, undefined, { field: 'vehicleNumber', dir: 'asc' })
  },

  getById: async (id: string): Promise<Vehicle | null> => {
    return phase5GetDoc<Vehicle>(COLLECTION_NAME, id)
  },

  getByVendor: async (vendorId: string): Promise<Vehicle[]> => {
    return phase5GetDocs<Vehicle>(
      COLLECTION_NAME,
      [{ field: 'vendorId', operator: '==', value: vendorId }],
      { field: 'vehicleNumber', dir: 'asc' }
    )
  },

  getActive: async (): Promise<Vehicle[]> => {
    const all = await vehiclesService.getAll()
    return all.filter(v => v.status === 'active')
  },

  getActiveByVendor: async (vendorId: string): Promise<Vehicle[]> => {
    const all = await vehiclesService.getByVendor(vendorId)
    return all.filter(v => v.status === 'active')
  },

  add: async (data: Omit<Vehicle, 'id' | 'createdAt' | 'updatedAt'>) => {
    const id = await phase5AddDoc(COLLECTION_NAME, {
      ...data,
      vehicleNumber: data.vehicleNumber.toUpperCase().replace(/\s/g, ''),
      status: data.status || 'active',
    })
    return { id }
  },

  update: async (id: string, data: Partial<Omit<Vehicle, 'id'>>) => {
    await phase5UpdateDoc(COLLECTION_NAME, id, {
      ...data,
      ...(data.vehicleNumber ? { vehicleNumber: data.vehicleNumber.toUpperCase().replace(/\s/g, '') } : {}),
    })
  },

  delete: async (id: string) => {
    await phase5DeleteDoc(COLLECTION_NAME, id)
  },
}
