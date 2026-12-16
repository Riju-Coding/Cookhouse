import { Timestamp } from 'firebase/firestore'
import {
  phase5AddDoc,
  phase5GetDoc,
  phase5GetDocs,
  phase5UpdateDoc,
  toFirestoreTimestamp,
} from '@/lib/legacy-phase5-client'

export type TicketPriority = 'Low' | 'Medium' | 'High' | 'Critical'
export type TicketStatus = 'Open' | 'In Progress' | 'Resolved' | 'Closed'

export interface Ticket {
  id: string
  title: string
  description: string
  creatorId: string
  creatorName: string
  companyId: string
  companyName: string
  priority: TicketPriority
  status: TicketStatus
  photos: string[]
  createdAt: Timestamp
  updatedAt: Timestamp
  assigneeId?: string
  assigneeName?: string
  slaBreachAt: Timestamp
  category?: string
  buildingId?: string
  buildingName?: string
  cafeId?: string
  cafeName?: string
  resolutionPhotoUrl?: string
  resolutionPhotos?: string[]
  resolutionNotes?: string
  resolvedBy?: string
  resolvedByName?: string
  resolvedAt?: Timestamp
}

export interface TicketComment {
  id: string
  ticketId: string
  userId: string
  userName: string
  userRole?: string
  text: string
  photos?: string[]
  timestamp: Timestamp
}

const TICKETS_COLLECTION = 'tickets'
const COMMENTS_COLLECTION = 'ticket_comments'

const SLA_HOURS: Record<TicketPriority, number> = {
  Low: 72,
  Medium: 48,
  High: 24,
  Critical: 4,
}

function hydrateTicket(raw: any): Ticket {
  return {
    ...raw,
    createdAt: toFirestoreTimestamp(raw.createdAt),
    updatedAt: toFirestoreTimestamp(raw.updatedAt || raw.createdAt),
    slaBreachAt: toFirestoreTimestamp(raw.slaBreachAt || raw.createdAt),
    ...(raw.resolvedAt ? { resolvedAt: toFirestoreTimestamp(raw.resolvedAt) } : {}),
  } as Ticket
}

function hydrateComment(raw: any): TicketComment {
  return {
    ...raw,
    timestamp: toFirestoreTimestamp(raw.timestamp || raw.createdAt),
  } as TicketComment
}

export const ticketService = {
  async createTicket(data: Omit<Ticket, 'id' | 'createdAt' | 'updatedAt' | 'slaBreachAt' | 'status'>): Promise<string> {
    const now = new Date()
    const slaMs = SLA_HOURS[data.priority] * 60 * 60 * 1000
    const slaBreachAtIso = new Date(now.getTime() + slaMs).toISOString()

    const payload = {
      ...data,
      status: 'Open',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      slaBreachAt: slaBreachAtIso,
    }

    let ticketId = ''
    try {
      ticketId = await phase5AddDoc(TICKETS_COLLECTION, payload)
    } catch {
      // Public diner QR route (`/report/[id]`) has no admin session; use scoped public report endpoint
      const pubRes = await fetch('/api/v1/phase5/public/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create_ticket', data: payload }),
      })
      if (!pubRes.ok) {
        const errBody = await pubRes.json().catch(() => ({}))
        throw new Error(errBody.error || 'Failed to create ticket')
      }
      const pubJson = await pubRes.json()
      ticketId = pubJson.id
    }

    // Sync to Google Sheets asynchronously (fire-and-forget)
    try {
      fetch('/api/tickets/sync-to-sheets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticketId,
          date: now.toISOString(),
          priority: data.priority,
          category: data.category || '',
          status: 'Open',
          companyName: data.companyName,
          buildingName: data.buildingName || '',
          creatorName: data.creatorName,
          title: data.title,
          description: data.description,
          photos: data.photos || [],
        }),
      }).catch(err => console.error('Failed to sync ticket to sheets:', err))
    } catch (err) {
      console.error('Error initiating sync to sheets:', err)
    }

    // Trigger Live Notification Shoot (Expo push + live_notifications stream)
    try {
      fetch('/api/notifications/shoot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticketId,
          title: data.title,
          description: data.description,
          companyId: data.companyId,
          companyName: data.companyName,
          buildingId: data.buildingId || '',
          buildingName: data.buildingName || '',
          cafeId: data.cafeId || '',
          cafeName: data.cafeName || '',
          category: data.category || 'General',
          priority: data.priority,
          creatorName: data.creatorName || 'Public Guest',
        }),
      }).catch(err => console.error('Failed to shoot live notification:', err))
    } catch (err) {
      console.error('Error initiating live notification shoot:', err)
    }

    // Trigger Department Feedback Email Shoot via operational SMTP
    try {
      fetch('/api/feedback/shoot-mail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticketId,
          title: data.title,
          description: data.description,
          category: data.category || 'General Feedback',
          companyId: data.companyId,
          companyName: data.companyName,
          buildingName: data.buildingName || '',
          cafeName: data.cafeName || '',
          priority: data.priority,
          creatorName: data.creatorName || 'Public Guest',
          photos: data.photos || [],
        }),
      }).catch(err => console.error('Failed to shoot feedback email:', err))
    } catch (err) {
      console.error('Error initiating feedback email shoot:', err)
    }

    return ticketId
  },

  async updateTicketStatus(
    ticketId: string,
    status: TicketStatus,
    assigneeId?: string,
    assigneeName?: string,
    resolutionData?: {
      resolutionNotes?: string
      resolutionPhotoUrl?: string
      resolutionPhotos?: string[]
      resolvedBy?: string
      resolvedByName?: string
    }
  ): Promise<void> {
    const nowIso = new Date().toISOString()
    const updateData: any = { status, updatedAt: nowIso }
    if (assigneeId && assigneeName) {
      updateData.assigneeId = assigneeId
      updateData.assigneeName = assigneeName
    }
    if (status === 'Resolved' || status === 'Closed') {
      updateData.resolvedAt = nowIso
      if (resolutionData) {
        if (resolutionData.resolutionNotes) updateData.resolutionNotes = resolutionData.resolutionNotes
        if (resolutionData.resolutionPhotoUrl) updateData.resolutionPhotoUrl = resolutionData.resolutionPhotoUrl
        if (resolutionData.resolutionPhotos) updateData.resolutionPhotos = resolutionData.resolutionPhotos
        if (resolutionData.resolvedBy) updateData.resolvedBy = resolutionData.resolvedBy
        if (resolutionData.resolvedByName) updateData.resolvedByName = resolutionData.resolvedByName
      }
    }
    await phase5UpdateDoc(TICKETS_COLLECTION, ticketId, updateData)
  },

  async addTicketComment(
    ticketId: string,
    userId: string,
    userName: string,
    text: string,
    photos: string[] = [],
    userRole?: string
  ): Promise<string> {
    const nowIso = new Date().toISOString()
    try {
      const id = await phase5AddDoc(COMMENTS_COLLECTION, {
        ticketId,
        userId,
        userName,
        userRole: userRole || null,
        text,
        photos,
        timestamp: nowIso,
      })
      await phase5UpdateDoc(TICKETS_COLLECTION, ticketId, { updatedAt: nowIso })
      return id
    } catch {
      const pubRes = await fetch('/api/v1/phase5/public/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add_comment',
          ticketId,
          userId,
          userName,
          userRole,
          text,
          photos,
        }),
      })
      if (!pubRes.ok) throw new Error('Failed to add ticket comment')
      const pubJson = await pubRes.json()
      return pubJson.id
    }
  },

  async getTickets(companyId?: string): Promise<Ticket[]> {
    const filters = companyId ? [{ field: 'companyId' as const, operator: '==' as const, value: companyId }] : undefined
    const items = await phase5GetDocs<any>(TICKETS_COLLECTION, filters, { field: 'createdAt', dir: 'desc' })
    return items.map(hydrateTicket)
  },

  async getAssignedTickets(assigneeId: string): Promise<Ticket[]> {
    const items = await phase5GetDocs<any>(
      TICKETS_COLLECTION,
      [{ field: 'assigneeId', operator: '==', value: assigneeId }],
      { field: 'createdAt', dir: 'desc' }
    )
    return items.map(hydrateTicket)
  },

  async getTicketComments(ticketId: string): Promise<TicketComment[]> {
    try {
      const items = await phase5GetDocs<any>(
        COMMENTS_COLLECTION,
        [{ field: 'ticketId', operator: '==', value: ticketId }],
        { field: 'timestamp', dir: 'asc' }
      )
      return items.map(hydrateComment)
    } catch {
      if (typeof window !== 'undefined') {
        const res = await fetch(`/api/v1/phase5/public/report?ticketId=${encodeURIComponent(ticketId)}`)
        if (res.ok) {
          const json = await res.json()
          return (json.comments || []).map(hydrateComment)
        }
      }
      return []
    }
  },

  async getTicketById(ticketId: string): Promise<Ticket | null> {
    try {
      const item = await phase5GetDoc<any>(TICKETS_COLLECTION, ticketId)
      return item ? hydrateTicket(item) : null
    } catch {
      if (typeof window !== 'undefined') {
        const res = await fetch(`/api/v1/phase5/public/report?ticketId=${encodeURIComponent(ticketId)}`)
        if (res.ok) {
          const json = await res.json()
          return json.ticket ? hydrateTicket(json.ticket) : null
        }
      }
      return null
    }
  },
}
