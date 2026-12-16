import { Timestamp } from 'firebase/firestore'
import { phase4AddDoc, phase4GetDocs } from '@/lib/legacy-phase4-client'

export interface VisitLog {
  id: string
  kamId: string
  kamName: string
  companyId: string
  companyName: string
  notes: string
  photos: string[]
  timestamp: Timestamp | string
  location?: { lat: number, lng: number }
}

const COLLECTION_NAME = 'visit_logs'

export const visitLogService = {
  async logVisit(data: Omit<VisitLog, 'id' | 'timestamp'>): Promise<string> {
    return phase4AddDoc(COLLECTION_NAME, {
      ...data,
      timestamp: new Date().toISOString(),
    })
  },

  async getVisitLogsByKAM(kamId: string): Promise<VisitLog[]> {
    return phase4GetDocs<VisitLog>(
      COLLECTION_NAME,
      [{ field: 'kamId', operator: '==', value: kamId }],
      { field: 'timestamp', dir: 'desc' }
    )
  },

  async getAllVisitLogs(): Promise<VisitLog[]> {
    return phase4GetDocs<VisitLog>(COLLECTION_NAME, undefined, { field: 'timestamp', dir: 'desc' })
  }
}
