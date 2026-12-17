"use client"

import { useState, useEffect, createContext, useContext, useCallback, useRef, type ReactNode } from "react"
import { type User as FirebaseUser, signInWithEmailAndPassword, signOut as firebaseSignOut, onAuthStateChanged } from "firebase/auth"
import { collection, query, where, getDocs, onSnapshot, or, type Unsubscribe } from "firebase/firestore"
import { auth, db } from "@/lib/firebase"
import { loginSessionService } from "@/lib/firestore/loginSessionService"
import { checkLegacyAccount, legacyIamFetch, syncFirebaseSessionToSql } from "@/lib/legacy-iam-client"
import { useDesktopAgent } from "./useDesktopAgent"

// ─── TYPES ──────────────────────────────────────────────────────────────────────

export type UserType = "super_admin" | "vendor_staff" | "company_user" | "employee"

export interface UserProfile {
  id: string
  name: string
  email: string
  phone: string
  userType: UserType
  roleId: string
  roleKey: string
  permissions?: Record<string, boolean>
  vendorId: string
  companyIds: string[]
  buildingIds: string[]
  cafeteriaIds: string[]
  officeLocation?: {
    address: string;
    latitude: number;
    longitude: number;
    radius: number;
  }
  assignedShifts: { 
    cafeteriaId: string; 
    shiftId: string;
    workDays: string[];
    workType: 'Remote' | 'On-site' | 'Hybrid';
  }[]
  assignedBreaks?: {
    name: string;
    durationMinutes: number;
  }[]
  managerId: string
  canAccessVendorSOP?: boolean
  canAccessTemperature?: boolean
  canAccessFefo?: boolean
  canViewTickets?: boolean
  canResolveTickets?: boolean
  canManageQRLinks?: boolean
  canSetSiteLocation?: boolean
  departments?: string[]
  receiveFeedbackEmails?: boolean
  status: "active" | "inactive"
}

export type SignInNextStep = "MFA_REQUIRED" | "PASSWORD_CHANGE_REQUIRED"

export interface SignInResult {
  success: boolean
  error?: string
  /** Set when the server needs one more step before it opens a session. */
  next?: SignInNextStep
  userType?: UserType
}

interface AuthContextType {
  user: FirebaseUser | null
  userProfile: UserProfile | null
  userType: UserType | null
  allowedRoutes: Set<string>
  loading: boolean
  signIn: (email: string, password: string, totpCode?: string) => Promise<SignInResult>
  changePassword: (email: string, currentPassword: string, newPassword: string, totpCode?: string) => Promise<SignInResult>
  signOut: () => Promise<void>
  hasRouteAccess: (path: string) => boolean
  hasPermission: (permissionKey: string) => boolean
  isSuperAdmin: boolean
  loginSessionId: string | null
  loginSessionError: string | null
}

// ─── CONTEXT ────────────────────────────────────────────────────────────────────

const AuthContext = createContext<AuthContextType | undefined>(undefined)

// ─── SUPER ADMIN EMAIL ──────────────────────────────────────────────────────────
const SUPER_ADMIN_EMAIL = "it-team@cookhouse.in"

// ─── PROVIDER ───────────────────────────────────────────────────────────────────

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<FirebaseUser | null>(null)
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null)
  const [allowedRoutes, setAllowedRoutes] = useState<Set<string>>(new Set())
  const [loginSessionId, setLoginSessionId] = useState<string | null>(null)
  const [loginSessionError, setLoginSessionError] = useState<string | null>(null)
  
  // Initialize Desktop Agent Deep Tracking (No-op if running in browser)
  const { isDesktop, currentApp } = useDesktopAgent(loginSessionId);

  const [authLoading, setAuthLoading] = useState(true)     // Firebase Auth resolving
  const [accessLoading, setAccessLoading] = useState(true)  // Access paths resolving
  const loginSessionIdRef = useRef<string | null>(null)

  // Combined loading — both must be resolved before anything renders
  const loading = authLoading || accessLoading

  // Ref to track the active access_paths unsubscribe
  const accessUnsubRef = useRef<Unsubscribe | null>(null)

  // Derived states
  const userType = userProfile?.userType || null
  const isSuperAdmin = userProfile?.userType === "super_admin" || userProfile?.email === SUPER_ADMIN_EMAIL

  // ─── Resolve user profile from Firestore ──────────────────────────────────────
  const resolveUserProfile = useCallback(async (firebaseUser: FirebaseUser): Promise<UserProfile | null> => {
    try {
      const usersQuery = query(collection(db, "users"), where("email", "==", firebaseUser.email))
      const querySnapshot = await getDocs(usersQuery)

      if (querySnapshot.empty) return null

      const userDoc = querySnapshot.docs[0]
      const data = userDoc.data()

      let permissions: Record<string, boolean> = {};

      if (data.roleId) {
        try {
          const { doc, getDoc } = await import("firebase/firestore");
          const roleDoc = await getDoc(doc(db, "roles", data.roleId));
          if (roleDoc.exists()) {
             permissions = roleDoc.data().permissions || {};
          }
        } catch (e) {
          console.error("Failed to fetch role permissions", e);
        }
      }

      // Explicit user-level overrides
      if (data.canRequestChanges === true) {
        permissions['CAN_REQUEST_CHANGES'] = true;
      }
      if (data.canRequestMealPlanAssignment === true) {
        permissions['CAN_REQUEST_MEAL_PLAN_ASSIGNMENT'] = true;
      }
      if (data.canRequestStructureUpdates === true) {
        permissions['CAN_REQUEST_STRUCTURE_CHANGES'] = true;
      }
      if (data.canCutStructureItems === true) {
        permissions['CAN_CUT_STRUCTURE_ITEMS'] = true;
      }
      if (data.canApproveStructureRequests === true) {
        permissions['CAN_APPROVE_STRUCTURE_REQUESTS'] = true;
      }
      if (data.canApproveRequests === true) {
        permissions['CAN_APPROVE_REQUESTS'] = true;
      }

      return {
        id: userDoc.id,
        name: data.name || "",
        email: data.email || "",
        phone: data.phone || "",
        userType: data.userType || (data.email === SUPER_ADMIN_EMAIL ? "super_admin" : "company_user"),
        roleId: data.roleId || "",
        roleKey: data.roleKey || "",
        permissions,
        vendorId: data.vendorId || "",
        companyIds: data.companyIds || [],
        buildingIds: data.buildingIds || [],
        cafeteriaIds: data.cafeteriaIds || [],
        officeLocation: data.officeLocation || undefined,
        assignedShifts: data.assignedShifts || [],
        managerId: data.managerId || "",
        canAccessVendorSOP: !!data.canAccessVendorSOP,
        canAccessTemperature: !!data.canAccessTemperature,
        canAccessFefo: !!data.canAccessFefo,
        canViewTickets: !!data.canViewTickets,
        canResolveTickets: !!data.canResolveTickets,
        requirePhotoForTicketResolution: !!data.requirePhotoForTicketResolution,
        canManageQRLinks: !!data.canManageQRLinks,
        canSetSiteLocation: !!data.canSetSiteLocation,
        status: data.status || "active",
      } as UserProfile
    } catch (error) {
      console.error("Error resolving user profile:", error)
      return null
    }
  }, [])

  // ─── Setup access_paths listener for a given profile ──────────────────────────
  const setupAccessListener = useCallback((profile: UserProfile) => {
    // Tear down any previous listener
    if (accessUnsubRef.current) {
      accessUnsubRef.current()
      accessUnsubRef.current = null
    }

    // Super Admin — instant resolution, bypass all checks
    const profileIsSuperAdmin = profile.userType === "super_admin" || profile.email === SUPER_ADMIN_EMAIL
    if (profileIsSuperAdmin) {
      setAllowedRoutes(new Set(["__ALL__"]))
      setAccessLoading(false)
      return
    }

    // Developer Role — bypass entity checks, grant specific routes
    if (profile.roleKey === "DEVELOPER") {
      setAllowedRoutes(new Set([
        "/admin",
        "/admin/task-manager",
        "/admin/ticketing"
      ]))
      setAccessLoading(false)
      return
    }

    // Employee Type — bypass entity checks, grant employee routes
    if (profile.userType === "employee") {
      setAllowedRoutes(new Set([
        "/admin",
        "/admin/task-manager",
      ]))
      setAccessLoading(false)
      return
    }

    // Determine entityId
    let entityId: string | null = null
    if (profile.userType === "vendor_staff" && profile.vendorId) {
      entityId = profile.vendorId
    } else if (profile.userType === "company_user" && profile.companyIds?.length > 0) {
      entityId = profile.companyIds[0]
    }

    // No entity and no role mapped — deny everything except dashboard
    if (!entityId && !profile.roleId) {
      setAllowedRoutes(new Set(["/admin"]))
      setAccessLoading(false)
      return
    }

    // Build query conditions
    // To avoid complex composite index requirements from Firestore OR queries,
    // we fetch all active paths and rely on our robust client-side filtering in onSnapshot.
    const q = query(
      collection(db, "access_paths"),
      where("status", "==", "active")
    )

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const routes = new Set<string>()
      const denied = new Set<string>()

      snapshot.docs.forEach((doc) => {
        const data = doc.data()
        
        // Match conditions: 
        // 1. Matches user specifically
        // 2. Matches role specifically
        // 3. Matches user type globally (only if no role is defined)
        const matchesUser = data.userId === profile.id
        const matchesRole = profile.roleId ? (data.roleId === profile.roleId) : false
        // If the user has a specific role, they should NOT inherit generic userType paths.
        const matchesType = !profile.roleId && (data.userType === profile.userType && !data.userId && !data.roleId)
        const matchesEntity = data.entityId ? data.entityId === entityId : true;
        
        console.log("DEBUG: access_paths doc:", data.id, "matchesRole:", matchesRole, "matchesType:", matchesType, "matchesUser:", matchesUser, "matchesEntity:", matchesEntity)

        if (!matchesEntity) return;
        if (!matchesUser && !matchesType && !matchesRole) return

        if (data.allowedRoutes) {
          data.allowedRoutes.forEach((r: string) => routes.add(r))
        }
        if (data.deniedRoutes) {
          data.deniedRoutes.forEach((r: string) => denied.add(r))
        }
      })

      // Remove denied routes
      denied.forEach((r) => routes.delete(r))

      // Always allow dashboard
      routes.add("/admin")

      console.log("DEBUG: Final allowed routes for profile:", profile.email, "roleId:", profile.roleId, "routes:", Array.from(routes))

      setAllowedRoutes(routes)
      setAccessLoading(false)  // Access is resolved
    }, (error) => {
      console.error("Error subscribing to access_paths:", error)
      // On error, allow only dashboard
      setAllowedRoutes(new Set(["/admin"]))
      setAccessLoading(false)
    })

    accessUnsubRef.current = unsubscribe
  }, [])

  const startSessionForProfile = useCallback((profile: UserProfile) => {
    if (loginSessionIdRef.current) return
    setLoginSessionError(null)
    const storedSessionStr = localStorage.getItem('cookhouse_session')
    let storedSessionId = null
    if (storedSessionStr) {
      try {
        const stored = JSON.parse(storedSessionStr)
        const today = new Date().toDateString()
        if (stored.userId === profile.id && stored.date === today) {
          storedSessionId = stored.id
        }
      } catch {}
    }

    if (storedSessionId) {
      setLoginSessionId(storedSessionId)
      loginSessionIdRef.current = storedSessionId
    } else {
      loginSessionService.startSession(profile.id, profile.name, profile.roleKey || profile.userType).then(id => {
        setLoginSessionId(id)
        loginSessionIdRef.current = id
        localStorage.setItem('cookhouse_session', JSON.stringify({
          id,
          userId: profile.id,
          date: new Date().toDateString()
        }))
      }).catch(err => {
        console.error("Login session failed:", err)
        setLoginSessionError(err.message || "Failed to start session")
      })
    }
  }, [])

  // ─── Cloud SQL session (primary) ──────────────────────────────────────────────
  const loadSqlSession = useCallback(async (): Promise<boolean> => {
    try {
      const sqlSession = await legacyIamFetch<{
        profile: UserProfile
        allowedRoutes: string[]
      }>("/api/v1/iam/legacy/session")
      setUserProfile(sqlSession.profile)
      setAllowedRoutes(new Set(sqlSession.allowedRoutes))
      setAccessLoading(false)
      setAuthLoading(false)
      startSessionForProfile(sqlSession.profile)
      return true
    } catch {
      return false
    }
  }, [startSessionForProfile])

  // ─── Firebase Auth state listener (+ Cloud SQL primary profile/access) ───────
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser)

      if (firebaseUser) {
        setAccessLoading(true)

        try {
          const idToken = await firebaseUser.getIdToken()
          if (idToken) {
            await syncFirebaseSessionToSql(idToken)
          }
          const sqlSession = await legacyIamFetch<{
            profile: UserProfile
            allowedRoutes: string[]
            isSuperAdmin: boolean
          }>("/api/v1/iam/legacy/session")

          setUserProfile(sqlSession.profile)
          setAllowedRoutes(new Set(sqlSession.allowedRoutes))
          setAccessLoading(false)
          startSessionForProfile(sqlSession.profile)
          setAuthLoading(false)
          return
        } catch {
          // Fallback to Firestore profile + access listener if Cloud SQL lookup isn't provisioned yet
        }

        const profile = await resolveUserProfile(firebaseUser)
        setUserProfile(profile)

        if (profile) {
          setupAccessListener(profile)
          startSessionForProfile(profile)
        } else {
          setAllowedRoutes(new Set())
          setAccessLoading(false)
        }
      } else {
        if (accessUnsubRef.current) {
          accessUnsubRef.current()
          accessUnsubRef.current = null
        }

        // Native INhouseFM Cloud SQL cookie session (primary sign-in) without Firebase
        if (await loadSqlSession()) return

        if (loginSessionIdRef.current) {
          loginSessionService.endSession(loginSessionIdRef.current).catch(console.error)
          setLoginSessionId(null)
          loginSessionIdRef.current = null
          localStorage.removeItem('cookhouse_session');
        }
        setUserProfile(null)
        setAllowedRoutes(new Set())
        setAccessLoading(false)
      }

      setAuthLoading(false)
    })

    return () => {
      unsubscribe()
      if (accessUnsubRef.current) {
        accessUnsubRef.current()
      }
    }
  }, [resolveUserProfile, setupAccessListener, startSessionForProfile, loadSqlSession])

  // ─── Route access check ───────────────────────────────────────────────────────
  
  const hasPermission = useCallback((permissionKey: string): boolean => {
    if (isSuperAdmin) return true; // Super admins can do everything
    if (!userProfile || !userProfile.permissions) return false;
    return !!userProfile.permissions[permissionKey];
  }, [userProfile, isSuperAdmin])

  const hasRouteAccess = useCallback(
    (path: string): boolean => {
      // Still loading — deny (loading UI shown by RouteGuard/ProtectedRoute)
      if (loading) return false

      // No profile — deny
      if (!userProfile) return false

      // Super Admin — always allow
      if (isSuperAdmin) return true

      // Vendor HO SOPs route requires explicit permission
      if (path.startsWith("/admin/vendor-ho-templates")) {
        return !!userProfile.canAccessVendorSOP
      }

      // Dashboard is always accessible for any authenticated user
      if (path === "/admin") return true

      // Check exact match in allowed routes
      if (allowedRoutes.has(path)) return true

      // Check parent route match for sub-pages only
      // e.g., if "/admin/companies" is allowed, then "/admin/companies/[id]" is also allowed
      // BUT skip "/admin" itself — it must NOT act as a wildcard for all sub-routes
      for (const route of allowedRoutes) {
        if (route === "/admin") continue  // Skip — dashboard is not a wildcard
        if (path.startsWith(route + "/")) return true
      }

      return false
    },
    [loading, userProfile, isSuperAdmin, allowedRoutes]
  )

  /** Turns a /login or /change-password response into a SignInResult and loads the session. */
  const completeSqlAuth = useCallback(
    async (res: Response, accountUserType?: UserType): Promise<SignInResult> => {
      const data = await res.json().catch(() => ({} as Record<string, any>))
      if (res.status === 202 && (data.status === "MFA_REQUIRED" || data.status === "PASSWORD_CHANGE_REQUIRED")) {
        return { success: false, next: data.status as SignInNextStep }
      }
      if (res.status === 429) {
        return { success: false, error: "Too many attempts. Wait 15 minutes and try again." }
      }
      if (!res.ok) {
        return { success: false, error: data.detail || data.title || "Sign in failed." }
      }
      // One identity at a time: drop any Firebase session so API calls use the SQL cookie.
      if (auth.currentUser) await firebaseSignOut(auth).catch(() => {})
      const loaded = await loadSqlSession()
      if (!loaded) return { success: false, error: "Signed in, but your access profile could not be loaded." }
      return { success: true, userType: accountUserType }
    },
    [loadSqlSession]
  )

  // ─── Keep SQL sessions alive (access token lives 15 min; refresh token 14 days) ─
  useEffect(() => {
    if (!userProfile || user) return
    const KEY = "inhousefm_last_refresh"
    const EVERY_MS = 10 * 60 * 1000
    const refresh = async () => {
      const last = Number(localStorage.getItem(KEY) || "0")
      if (Date.now() - last < EVERY_MS) return
      const run = async () => {
        // Re-check inside the lock: another tab may have just rotated the token.
        if (Date.now() - Number(localStorage.getItem(KEY) || "0") < EVERY_MS) return
        const res = await fetch("/api/v1/auth/refresh", { method: "POST", credentials: "include" }).catch(() => null)
        if (res?.ok) localStorage.setItem(KEY, String(Date.now()))
      }
      if (typeof navigator !== "undefined" && navigator.locks) {
        await navigator.locks.request("inhousefm-session-refresh", run)
      } else {
        await run()
      }
    }
    localStorage.setItem(KEY, localStorage.getItem(KEY) || String(Date.now()))
    const timer = window.setInterval(refresh, 60 * 1000)
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh()
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [userProfile, user])

  // ─── Sign In ──────────────────────────────────────────────────────────────────
  // Cloud SQL password first. Firebase is only a transition fallback for accounts
  // that have no SQL password yet.
  const signIn = async (email: string, password: string, totpCode?: string): Promise<SignInResult> => {
    const normalizedEmail = email.trim()
    try {
      const sqlRes = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email: normalizedEmail, password, totpCode: totpCode?.trim() || undefined }),
      })
      if (sqlRes.status !== 401) {
        return await completeSqlAuth(sqlRes)
      }
      if (totpCode) {
        return { success: false, error: "Incorrect password or verification code." }
      }

      // Transition fallback: legacy Firebase account
      let accountUserType: UserType | undefined
      let accountStatus: string | undefined
      try {
        const acct = await checkLegacyAccount(normalizedEmail)
        if (!acct.exists) {
          return { success: false, error: "Incorrect email or password." }
        }
        accountUserType = acct.userType
        accountStatus = acct.status
      } catch {
        return { success: false, error: "Incorrect email or password." }
      }
      if (accountStatus === "inactive") {
        return { success: false, error: "Account is disabled. Contact your administrator." }
      }

      const cred = await signInWithEmailAndPassword(auth, normalizedEmail, password)
      const idToken = await cred.user.getIdToken()
      await syncFirebaseSessionToSql(idToken)
      return { success: true, userType: accountUserType || "company_user" }
    } catch (error: any) {
      console.error("Sign in error:", error)
      if (error?.code === "auth/user-not-found" || error?.code === "auth/wrong-password" || error?.code === "auth/invalid-credential") {
        return { success: false, error: "Incorrect email or password." }
      }
      return { success: false, error: "Login failed. Please try again." }
    }
  }

  // ─── Change password (also replaces a temporary password on first sign-in) ────
  const changePassword = async (
    email: string,
    currentPassword: string,
    newPassword: string,
    totpCode?: string
  ): Promise<SignInResult> => {
    try {
      const res = await fetch("/api/v1/auth/change-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email: email.trim(), currentPassword, newPassword, totpCode: totpCode?.trim() || undefined }),
      })
      if (res.status === 401) return { success: false, error: "Current password is incorrect." }
      return await completeSqlAuth(res)
    } catch {
      return { success: false, error: "Could not change the password. Please try again." }
    }
  }

  // ─── Sign Out ─────────────────────────────────────────────────────────────────
  const signOut = async () => {
    try {
      if (accessUnsubRef.current) {
        accessUnsubRef.current()
        accessUnsubRef.current = null
      }
      if (loginSessionIdRef.current) {
        await loginSessionService.endSession(loginSessionIdRef.current).catch(console.error)
        setLoginSessionId(null)
        loginSessionIdRef.current = null
      }
      await legacyIamFetch("/api/v1/auth/logout", { method: "POST" }).catch(() => {})
      await firebaseSignOut(auth)
      setUserProfile(null)
      setAllowedRoutes(new Set())
    } catch (error) {
      console.error("Sign out error:", error)
    }
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        userProfile,
        userType,
        allowedRoutes,
        loading,
        signIn,
        changePassword,
        signOut,
        hasRouteAccess,
        hasPermission,
        isSuperAdmin,
        loginSessionId,
        loginSessionError,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider")
  }
  return context
}
