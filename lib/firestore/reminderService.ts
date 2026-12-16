import { Timestamp } from 'firebase/firestore'
import {
  phase5AddDoc,
  phase5GetDocs,
  phase5UpdateDoc,
  toFirestoreTimestamp,
} from '@/lib/legacy-phase5-client'

export interface Reminder {
  id: string
  userId: string
  title: string
  description?: string
  dueDate: Timestamp
  completed: boolean
  createdAt: Timestamp
  targetCompanyId?: string
}

const COLLECTION_NAME = 'reminders'

function mapReminder(r: any): Reminder {
  return {
    ...r,
    dueDate: toFirestoreTimestamp(r.dueDate),
    createdAt: toFirestoreTimestamp(r.createdAt),
  } as Reminder
}

export const reminderService = {
  async createReminder(data: Omit<Reminder, 'id' | 'createdAt' | 'completed'>): Promise<string> {
    return phase5AddDoc(COLLECTION_NAME, {
      ...data,
      completed: false,
      createdAt: new Date().toISOString(),
    })
  },

  async getReminders(userId: string, includeCompleted = false): Promise<Reminder[]> {
    const filters: any[] = [{ field: 'userId', operator: '==', value: userId }]
    if (!includeCompleted) {
      filters.push({ field: 'completed', operator: '==', value: false })
    }
    const items = await phase5GetDocs<any>(COLLECTION_NAME, filters)
    const reminders = items.map(mapReminder)
    return reminders.sort((a, b) => a.dueDate.seconds - b.dueDate.seconds)
  },

  async markCompleted(reminderId: string): Promise<void> {
    await phase5UpdateDoc(COLLECTION_NAME, reminderId, { completed: true })
  },
}
