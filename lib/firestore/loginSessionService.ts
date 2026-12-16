import { Timestamp } from 'firebase/firestore'
import { UAParser } from 'ua-parser-js'
import {
  phase4AddDoc,
  phase4AddLoginSessionLog,
  phase4AppendLoginSessionArrays,
  phase4GetDocs,
  phase4UpdateDoc,
  toSafeDate,
} from '@/lib/legacy-phase4-client'

export interface LoginSession {
  id: string
  userId: string
  userName: string
  roleKey: string
  loginAt: Timestamp | string | any
  logoutAt: Timestamp | string | null | any
  status: 'active' | 'idle' | 'ended'
  totalActiveMinutes: number
  totalIdleMinutes: number
  browserInfo: {
    browser: string
    os: string
    device: string
  }
  lastHeartbeat: Timestamp | string | any

  // Anti-fraud / Activity metrics
  activityScore: number // 0-100
  mouseMovements: number
  keystrokes: number
  tabFocusChanges: number
  idlePeriods: { start: Timestamp | string | any; end: Timestamp | string | null | any }[]
  selfies: { url: string; timestamp: Timestamp | string | any; verified: boolean }[]
  permissionStatus: {
    notification: 'granted' | 'denied' | 'default' | 'unsupported'
    camera: 'granted' | 'denied' | 'prompt' | 'unsupported'
    microphone: 'granted' | 'denied' | 'prompt' | 'unsupported'
    location: 'granted' | 'denied' | 'prompt' | 'unsupported'
  }
  permissionDenials: { permission: string; deniedAt: Timestamp | string | any }[]
  activeOsApp?: { title: string; ownerName: string } | null

  // Breaks
  activeBreak?: { name: string; startedAt: Timestamp | string | any; durationMinutes: number } | null
  completedBreaks?: { name: string; durationMinutes: number; actualMinutes: number }[]
}

const COLLECTION_NAME = 'login_sessions'

export const loginSessionService = {
  /**
   * Start a new login session
   */
  async startSession(userId: string, userName: string, roleKey: string): Promise<string> {
    const startOfDay = new Date()
    startOfDay.setHours(0, 0, 0, 0)

    try {
      const recentSessions = await phase4GetDocs<LoginSession>(
        COLLECTION_NAME,
        [{ field: 'userId', operator: '==', value: userId }],
        { field: 'loginAt', dir: 'desc' },
        { limit: 15 }
      )
      const activeSessions = recentSessions.filter((data) => {
        if (data.status === 'ended') return false
        const loginDate = toSafeDate(data.loginAt) || new Date(0)
        return loginDate >= startOfDay
      })
      if (activeSessions.length > 0) {
        return activeSessions[0].id
      }
    } catch (err) {
      console.warn("Failed to query existing sessions:", err)
    }

    const parser = new UAParser(typeof window !== 'undefined' ? window.navigator.userAgent : '')
    const browserInfo = {
      browser: `${parser.getBrowser().name || 'Unknown'} ${parser.getBrowser().version || ''}`.trim(),
      os: `${parser.getOS().name || 'Unknown'} ${parser.getOS().version || ''}`.trim(),
      device: `${parser.getDevice().vendor || ''} ${parser.getDevice().model || 'Desktop'}`.trim(),
    }

    const nowIso = new Date().toISOString()
    const newSession: Omit<LoginSession, 'id'> = {
      userId,
      userName,
      roleKey,
      loginAt: nowIso,
      logoutAt: null,
      status: 'active',
      totalActiveMinutes: 0,
      totalIdleMinutes: 0,
      browserInfo,
      lastHeartbeat: nowIso,
      activityScore: 100,
      mouseMovements: 0,
      keystrokes: 0,
      tabFocusChanges: 0,
      idlePeriods: [],
      selfies: [],
      permissionStatus: {
        notification: 'default',
        camera: 'prompt',
        microphone: 'prompt',
        location: 'prompt',
      },
      permissionDenials: [],
      activeOsApp: null,
      activeBreak: null,
      completedBreaks: [],
    }

    return phase4AddDoc(COLLECTION_NAME, newSession as Record<string, any>)
  },

  /**
   * End an active session
   */
  async endSession(sessionId: string, finalMetrics?: Partial<LoginSession>) {
    if (!sessionId) return
    const nowIso = new Date().toISOString()
    await phase4UpdateDoc(COLLECTION_NAME, sessionId, {
      ...finalMetrics,
      status: 'ended',
      logoutAt: nowIso,
      lastHeartbeat: nowIso,
    })
  },

  /**
   * Send periodic heartbeat with activity metrics
   */
  async heartbeat(sessionId: string, metrics: {
    status: 'active' | 'idle'
    mouseMovements: number
    keystrokes: number
    tabFocusChanges: number
    totalActiveMinutes: number
    totalIdleMinutes: number
    activityScore: number
    idlePeriods: { start: any; end: any | null }[]
    activeOsApp?: { title: string; ownerName: string } | null
  }) {
    if (!sessionId) return
    const updateData: Record<string, any> = {
      status: metrics.status,
      mouseMovements: metrics.mouseMovements,
      keystrokes: metrics.keystrokes,
      tabFocusChanges: metrics.tabFocusChanges,
      totalActiveMinutes: metrics.totalActiveMinutes,
      totalIdleMinutes: metrics.totalIdleMinutes,
      activityScore: metrics.activityScore,
      idlePeriods: metrics.idlePeriods,
      lastHeartbeat: new Date().toISOString(),
    }
    if (metrics.activeOsApp !== undefined) {
      updateData.activeOsApp = metrics.activeOsApp
    }
    await phase4UpdateDoc(COLLECTION_NAME, sessionId, updateData)
  },

  /**
   * Add a selfie to the session
   */
  async submitSelfie(sessionId: string, photoUrl: string) {
    if (!sessionId) return
    await phase4AppendLoginSessionArrays(sessionId, {
      selfies: [
        {
          url: photoUrl,
          timestamp: new Date().toISOString(),
          verified: true,
        },
      ],
    })
  },

  /**
   * Start a break for the current session
   */
  async startBreak(sessionId: string, breakName: string, durationMinutes: number) {
    if (!sessionId) return
    await phase4UpdateDoc(COLLECTION_NAME, sessionId, {
      activeBreak: {
        name: breakName,
        startedAt: new Date().toISOString(),
        durationMinutes,
      },
    })
  },

  /**
   * End the current break
   */
  async endBreak(sessionId: string, breakData: { name: string; startedAt: any; durationMinutes: number }) {
    if (!sessionId) return
    const startedDate = toSafeDate(breakData.startedAt) || new Date()
    const actualMinutes = Math.round((Date.now() - startedDate.getTime()) / 60000)

    await phase4AppendLoginSessionArrays(sessionId, {
      currentBreak: null,
      completedBreaks: [
        {
          name: breakData.name,
          durationMinutes: breakData.durationMinutes,
          actualMinutes,
        },
      ],
    })
    // Also clear activeBreak for backwards compatibility with legacy docs
    await phase4UpdateDoc(COLLECTION_NAME, sessionId, { activeBreak: null })
  },

  /**
   * Get active sessions today
   */
  async getActiveSessionsToday(): Promise<LoginSession[]> {
    const startOfDay = new Date()
    startOfDay.setHours(0, 0, 0, 0)

    const sessions = await phase4GetDocs<LoginSession>(
      COLLECTION_NAME,
      [{ field: 'loginAt', operator: '>=', value: startOfDay.toISOString() }],
      { field: 'loginAt', dir: 'desc' },
      { limit: 150 }
    )
    return sessions.filter((s) => {
      const d = toSafeDate(s.loginAt)
      return d ? d >= startOfDay : false
    })
  },

  /**
   * Get sessions by user
   */
  async getSessionsByUser(userId: string, limitCount = 30): Promise<LoginSession[]> {
    const items = await phase4GetDocs<LoginSession>(
      COLLECTION_NAME,
      [{ field: 'userId', operator: '==', value: userId }],
      { field: 'loginAt', dir: 'desc' }
    )
    return items.slice(0, limitCount)
  },

  /**
   * Update browser permission status for a session
   */
  async updatePermissionStatus(
    sessionId: string,
    permissionStatus: LoginSession['permissionStatus'],
    denials: { permission: string; deniedAt: any }[]
  ) {
    if (!sessionId) return
    await phase4UpdateDoc(COLLECTION_NAME, sessionId, {
      permissionStatus,
      ...(denials.length > 0 ? { permissionDenials: denials } : {}),
    })
  },

  /**
   * Record deep OS activity (Electron desktop agent)
   */
  async recordDeepActivity(sessionId: string, data: { keystrokes: number; mouseClicks: number; timestamp: string; appInfo?: any }) {
    if (!sessionId) return
    await phase4AddLoginSessionLog(sessionId, 'activity_logs', {
      ...data,
      serverTime: new Date().toISOString(),
    })
  },

  /**
   * Save a compressed screenshot (Electron desktop agent)
   */
  async saveScreenshot(sessionId: string, base64Image: string, timestamp: string) {
    if (!sessionId) return
    await phase4AddLoginSessionLog(sessionId, 'screenshots', {
      image: base64Image,
      timestamp,
      serverTime: new Date().toISOString(),
    })
  },
}
