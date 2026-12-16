import { NextRequest, NextResponse } from "next/server"
import { db } from "@/lib/firebase"
import {
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
  query,
  orderBy,
  limit,
  serverTimestamp,
} from "firebase/firestore"
import { DEFAULT_ATTENDANCE_SMTP_CONFIG } from "@/lib/attendance-email"
import {
  systemGetPhase4Setting,
  systemListPhase4Docs,
  systemSetPhase4Setting,
} from "@/src/modules/workforce/legacy-phase4.service"

export const runtime = "nodejs"

export async function GET() {
  try {
    let data: any = null
    try {
      data = await systemGetPhase4Setting("attendance_email_settings")
    } catch (sqlErr) {
      console.warn("[Phase4 SQL] smtp-settings GET fallback to Firestore:", sqlErr)
    }
    if (!data) {
      const snap = await getDoc(doc(db, "settings", "attendance_email_settings"))
      if (snap.exists()) data = snap.data()
    }

    let settings = { ...DEFAULT_ATTENDANCE_SMTP_CONFIG, pass: "" }
    let hasPassword = Boolean(process.env.ATTENDANCE_SMTP_PASS)
    let lastShotDate = null
    let lastShotTimestamp = null
    let lastShotStatus = null

    if (data) {
      hasPassword = Boolean(data.smtpPass || process.env.ATTENDANCE_SMTP_PASS)
      settings = {
        host: data.smtpHost || DEFAULT_ATTENDANCE_SMTP_CONFIG.host,
        port: Number(data.smtpPort) || DEFAULT_ATTENDANCE_SMTP_CONFIG.port,
        secure: data.smtpSecure !== undefined ? Boolean(data.smtpSecure) : DEFAULT_ATTENDANCE_SMTP_CONFIG.secure,
        user: data.smtpUser || DEFAULT_ATTENDANCE_SMTP_CONFIG.user,
        pass: "",
        fromName: data.fromName || DEFAULT_ATTENDANCE_SMTP_CONFIG.fromName,
        fromEmail: data.fromEmail || DEFAULT_ATTENDANCE_SMTP_CONFIG.fromEmail,
        to: data.toEmails || DEFAULT_ATTENDANCE_SMTP_CONFIG.to,
        cc: data.ccEmails || DEFAULT_ATTENDANCE_SMTP_CONFIG.cc,
        autoShootEnabled: data.autoShootEnabled !== undefined ? Boolean(data.autoShootEnabled) : DEFAULT_ATTENDANCE_SMTP_CONFIG.autoShootEnabled,
        autoShootTime: data.autoShootTime || DEFAULT_ATTENDANCE_SMTP_CONFIG.autoShootTime,
      }
      lastShotDate = data.lastShotDate || null
      lastShotTimestamp = data.lastShotTimestamp || null
      lastShotStatus = data.lastShotStatus || null
    }

    // Fetch recent logs (SQL primary, Firestore fallback)
    let logs: any[] = []
    try {
      const sqlLogs = await systemListPhase4Docs("attendanceEmailLogs", { limit: 15 })
      if (sqlLogs.length > 0) {
        logs = sqlLogs.map((d) => ({
          ...d,
          timestamp: d.timestamp || d.createdAt || null,
        }))
      }
    } catch (logSqlErr) {
      console.warn("[Phase4 SQL] Could not query attendanceEmailLogs from SQL:", logSqlErr)
    }
    if (logs.length === 0) {
      try {
        const logsSnap = await getDocs(
          query(collection(db, "attendanceEmailLogs"), orderBy("timestamp", "desc"), limit(15))
        )
        logs = logsSnap.docs.map(d => ({
          id: d.id,
          ...d.data(),
          timestamp: d.data().timestamp?.toDate ? d.data().timestamp.toDate().toISOString() : null,
        }))
      } catch (logErr) {
        console.warn("Could not query logs:", logErr)
      }
    }

    return NextResponse.json({
      settings,
      hasPassword,
      lastShotDate,
      lastShotTimestamp,
      lastShotStatus,
      logs,
    })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to load SMTP settings" }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const {
      host,
      port,
      secure,
      user,
      pass,
      fromName,
      fromEmail,
      to,
      cc,
      autoShootEnabled,
      autoShootTime,
    } = body

    const trimmedPass = typeof pass === "string" ? pass.trim() : ""
    const payload: Record<string, any> = {
      smtpHost: host || DEFAULT_ATTENDANCE_SMTP_CONFIG.host,
      smtpPort: Number(port) || DEFAULT_ATTENDANCE_SMTP_CONFIG.port,
      smtpSecure: secure !== undefined ? Boolean(secure) : DEFAULT_ATTENDANCE_SMTP_CONFIG.secure,
      smtpUser: user || DEFAULT_ATTENDANCE_SMTP_CONFIG.user,
      ...(trimmedPass ? { smtpPass: trimmedPass } : {}),
      fromName: fromName || DEFAULT_ATTENDANCE_SMTP_CONFIG.fromName,
      fromEmail: fromEmail || DEFAULT_ATTENDANCE_SMTP_CONFIG.fromEmail,
      toEmails: to || DEFAULT_ATTENDANCE_SMTP_CONFIG.to,
      ccEmails: cc || DEFAULT_ATTENDANCE_SMTP_CONFIG.cc,
      autoShootEnabled: autoShootEnabled !== undefined ? Boolean(autoShootEnabled) : DEFAULT_ATTENDANCE_SMTP_CONFIG.autoShootEnabled,
      autoShootTime: autoShootTime || DEFAULT_ATTENDANCE_SMTP_CONFIG.autoShootTime,
    }

    await systemSetPhase4Setting("attendance_email_settings", payload, true)

    try {
      await setDoc(
        doc(db, "settings", "attendance_email_settings"),
        { ...payload, updatedAt: serverTimestamp() },
        { merge: true }
      )
    } catch (fsErr) {
      console.warn("[Phase4] Best-effort Firestore mirror failed for smtp-settings:", fsErr)
    }

    return NextResponse.json({ success: true, message: "Settings saved successfully" })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to save SMTP settings" }, { status: 500 })
  }
}
