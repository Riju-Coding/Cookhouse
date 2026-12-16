import { Timestamp } from "firebase/firestore"
import { phase5AddDoc, phase5GetDocs, toFirestoreTimestamp } from "@/lib/legacy-phase5-client"
import { subscribeSseTopics } from "@/lib/realtime-sse-client"

export interface LiveNotificationPayload {
  ticketId: string
  title: string
  description?: string
  companyId: string
  companyName: string
  buildingId?: string
  buildingName?: string
  cafeId?: string
  cafeName?: string
  category?: string
  priority?: string
  creatorName?: string
}

export interface LiveNotificationItem {
  id: string
  type: string
  ticketId: string
  title: string
  body: string
  companyId: string
  companyName: string
  buildingName?: string
  cafeId?: string
  cafeName?: string
  category?: string
  priority?: string
  creatorName?: string
  createdAt?: Timestamp
  targetUserIds?: string[]
}

export const liveNotificationService = {
  /**
   * Shoot a live notification across mobile devices (Expo Push) and Cloud SQL live_notifications.
   */
  async shootTicketNotification(data: LiveNotificationPayload): Promise<{ success: boolean; notificationId?: string }> {
    try {
      const res = await fetch("/api/notifications/shoot", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(data),
      })

      if (res.ok) {
        const json = await res.json()
        return { success: true, notificationId: json.notificationId }
      } else {
        console.warn("API route shoot failed, falling back to Phase 5 SQL save:", await res.text())
      }
    } catch (apiErr) {
      console.warn("Network error reaching /api/notifications/shoot:", apiErr)
    }

    try {
      const id = await phase5AddDoc("live_notifications", {
        type: "feedback_ticket",
        ticketId: data.ticketId,
        title: `🎫 New Feedback: ${data.category || "General"}`,
        body: `${data.cafeName ? data.cafeName + " · " : ""}${data.companyName}: ${data.title || (data.description || "").substring(0, 100)}`,
        companyId: data.companyId,
        companyName: data.companyName,
        buildingId: data.buildingId || "",
        buildingName: data.buildingName || "",
        cafeId: data.cafeId || "",
        cafeName: data.cafeName || "",
        category: data.category || "General",
        priority: data.priority || "Medium",
        creatorName: data.creatorName || "Public Guest",
        createdAt: new Date().toISOString(),
        readBy: [],
      })
      return { success: true, notificationId: id }
    } catch (fallbackErr) {
      console.error("Failed to save live notification:", fallbackErr)
      return { success: false }
    }
  },

  /**
   * Subscribe to recent live notifications via SSE push + 60s Cloud SQL fallback sync.
   */
  subscribe(callback: (notifications: LiveNotificationItem[]) => void) {
    let active = true

    const poll = async () => {
      try {
        const rows = await phase5GetDocs<any>(
          "live_notifications",
          undefined,
          { field: "createdAt", dir: "desc" },
          { limit: 20 }
        )
        if (!active) return
        callback(
          rows.map((d) => ({
            ...d,
            createdAt: toFirestoreTimestamp(d.createdAt),
          })) as LiveNotificationItem[]
        )
      } catch (err) {
        console.warn("[Phase5 SQL] Failed to load live_notifications:", err)
      }
    }

    poll()
    const unsubSse = subscribeSseTopics(["notification", "ticket"], poll)
    const timer = setInterval(poll, 60000)
    return () => {
      active = false
      unsubSse()
      clearInterval(timer)
    }
  },
}
