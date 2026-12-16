import { Timestamp } from 'firebase/firestore'
import { bestEffortMirror, legacyIamFetch } from '@/lib/legacy-iam-client'
import { doc, updateDoc, arrayUnion } from 'firebase/firestore'
import { db } from '../firebase'
import {
  phase5AddDoc,
  phase5GetDoc,
  phase5GetDocs,
  phase5UpdateDoc,
  toFirestoreTimestamp,
} from '@/lib/legacy-phase5-client'

export type DevTaskStatus = 'To Do' | 'In Progress' | 'Review' | 'Done'
export type DevTaskPriority = 'Low' | 'Medium' | 'High' | 'Urgent'

export interface TaskTimelineEvent {
  id: string;
  type: 'status_change' | 'comment' | 'review';
  userId: string;
  userName: string;
  text?: string;
  oldStatus?: DevTaskStatus;
  newStatus?: DevTaskStatus;
  rating?: number;
  createdAt: Timestamp;
}

export interface SystemTask {
  id: string
  title: string
  description: string
  assigneeId: string
  assigneeName: string
  creatorId: string
  creatorName: string
  status: DevTaskStatus
  priority: DevTaskPriority
  timeline: TaskTimelineEvent[]
  dueDate?: Timestamp
  createdAt: Timestamp
  updatedAt: Timestamp
}

const SYSTEM_TASKS_COLLECTION = 'system_tasks'

function hydrateTask(raw: any): SystemTask {
  const timeline = Array.isArray(raw.timeline)
    ? raw.timeline.map((ev: any) => ({
        ...ev,
        createdAt: toFirestoreTimestamp(ev.createdAt),
      }))
    : []

  return {
    ...raw,
    timeline,
    createdAt: toFirestoreTimestamp(raw.createdAt),
    updatedAt: toFirestoreTimestamp(raw.updatedAt || raw.createdAt),
    ...(raw.dueDate ? { dueDate: toFirestoreTimestamp(raw.dueDate) } : {}),
  } as SystemTask
}

export const taskManagerService = {
  async createTask(data: Omit<SystemTask, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'timeline'>): Promise<string> {
    const nowIso = new Date().toISOString()
    const initialEvent = {
      id: Math.random().toString(36).substr(2, 9),
      type: 'status_change' as const,
      userId: data.creatorId,
      userName: data.creatorName,
      newStatus: 'To Do' as const,
      createdAt: nowIso,
    }
    return phase5AddDoc(SYSTEM_TASKS_COLLECTION, {
      ...data,
      status: 'To Do',
      timeline: [initialEvent],
      createdAt: nowIso,
      updatedAt: nowIso,
    })
  },

  async updateTaskStatus(taskId: string, status: DevTaskStatus, oldStatus: DevTaskStatus, userId: string, userName: string): Promise<void> {
    const event = {
      id: Math.random().toString(36).substr(2, 9),
      type: 'status_change',
      userId,
      userName,
      oldStatus,
      newStatus: status,
      createdAt: new Date().toISOString(),
    }
    await legacyIamFetch(`/api/v1/phase5/legacy/system-tasks/${encodeURIComponent(taskId)}/timeline`, {
      method: 'POST',
      body: JSON.stringify({ event, status }),
    })
    await bestEffortMirror(() =>
      updateDoc(doc(db, SYSTEM_TASKS_COLLECTION, taskId), {
        status,
        updatedAt: Timestamp.now(),
        timeline: arrayUnion({ ...event, createdAt: Timestamp.now() }),
      })
    )
  },

  async addReviewOrComment(taskId: string, userId: string, userName: string, text: string, type: 'comment' | 'review', rating?: number): Promise<void> {
    const eventPayload: Record<string, any> = {
      id: Math.random().toString(36).substr(2, 9),
      type,
      userId,
      userName,
      text,
      createdAt: new Date().toISOString(),
    }
    if (rating !== undefined) eventPayload.rating = rating

    await legacyIamFetch(`/api/v1/phase5/legacy/system-tasks/${encodeURIComponent(taskId)}/timeline`, {
      method: 'POST',
      body: JSON.stringify({ event: eventPayload }),
    })
    await bestEffortMirror(() =>
      updateDoc(doc(db, SYSTEM_TASKS_COLLECTION, taskId), {
        updatedAt: Timestamp.now(),
        timeline: arrayUnion({ ...eventPayload, createdAt: Timestamp.now() }),
      })
    )
  },

  async deleteTimelineEvent(taskId: string, eventId: string): Promise<void> {
    const existing = await phase5GetDoc<any>(SYSTEM_TASKS_COLLECTION, taskId)
    if (!existing) return
    const timeline = Array.isArray(existing.timeline) ? existing.timeline : []
    const updatedTimeline = timeline.filter((e: any) => e.id !== eventId)
    await phase5UpdateDoc(SYSTEM_TASKS_COLLECTION, taskId, { timeline: updatedTimeline })
  },

  async getAllTasks(): Promise<SystemTask[]> {
    const items = await phase5GetDocs<any>(SYSTEM_TASKS_COLLECTION, undefined, { field: 'createdAt', dir: 'desc' })
    return items.map(hydrateTask)
  },

  async getTasksByAssignee(assigneeId: string): Promise<SystemTask[]> {
    const items = await phase5GetDocs<any>(
      SYSTEM_TASKS_COLLECTION,
      [{ field: 'assigneeId', operator: '==', value: assigneeId }],
      { field: 'createdAt', dir: 'desc' }
    )
    return items.map(hydrateTask)
  },
}
