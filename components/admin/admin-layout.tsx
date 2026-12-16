"use client"

import type React from "react"
import NextTopLoader from "nextjs-toploader"
import { createContext, useContext, useState, useMemo, useRef, useCallback, useEffect } from "react"
import { useAuth } from "@/hooks/use-auth"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  LogOut,
  Menu,
  X,
  Search,
  ChevronDown,
  ChevronRight,
} from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { cn } from "@/lib/utils"
import { phase3GetDocs } from "@/lib/legacy-phase3-client"
import { subscribeSseTopics } from "@/lib/realtime-sse-client"
import { ActivityTracker } from "@/components/attendance/ActivityTracker"
import { SessionTimeTracker } from "@/components/attendance/SessionTimeTracker"
import {
  ADMIN_CATEGORIES,
  ADMIN_NAVIGATION,
  UI_MODE_STORAGE_KEY,
  parseUiMode,
  type UiMode,
} from "@/components/admin/nav-registry"
import { InhouseEnterpriseShell } from "@/components/admin/inhouse-enterprise-shell"
import { UiVersionToggle } from "@/components/admin/ui-version-toggle"

interface AdminLayoutProps {
  children: React.ReactNode
}

const InsideAdminShellContext = createContext(false)

const AdminUiModeContext = createContext<{
  uiMode: UiMode
  setUiMode: (mode: UiMode) => void
}>({
  uiMode: "new",
  setUiMode: () => {},
})

export function useAdminUiMode() {
  return useContext(AdminUiModeContext)
}

export function AdminLayout({ children }: AdminLayoutProps) {
  const isNestedShell = useContext(InsideAdminShellContext)
  if (isNestedShell) {
    return <>{children}</>
  }
  return <AdminLayoutRoot>{children}</AdminLayoutRoot>
}

function AdminLayoutRoot({ children }: AdminLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [showSearchResults, setShowSearchResults] = useState(false)
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({})
  const [isIframe, setIsIframe] = useState(false)
  const [uiMode, setUiModeState] = useState<UiMode>("new")
  const sidebarScrollRef = useRef<HTMLElement>(null)
  const sidebarScrollPositionRef = useRef(0)
  const { userProfile, isSuperAdmin, hasPermission, hasRouteAccess, allowedRoutes, signOut } = useAuth()

  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0)

  useEffect(() => {
    if (typeof window === "undefined") return
    const queryUi = new URLSearchParams(window.location.search).get("ui")
    if (queryUi === "classic" || queryUi === "new") {
      setUiModeState(queryUi)
      window.localStorage.setItem(UI_MODE_STORAGE_KEY, queryUi)
      return
    }
    const saved = window.localStorage.getItem(UI_MODE_STORAGE_KEY)
    if (saved) {
      setUiModeState(parseUiMode(saved))
    }
  }, [])

  const setUiMode = useCallback((nextMode: UiMode) => {
    setUiModeState(nextMode)
    if (typeof window !== "undefined") {
      window.localStorage.setItem(UI_MODE_STORAGE_KEY, nextMode)
    }
  }, [])

  useEffect(() => {
    if (!userProfile) return
    let active = true

    const refreshApprovalsCount = async () => {
      try {
        if (userProfile.userType === "vendor_staff" && userProfile.vendorId) {
          const rows = await phase3GetDocs<any>("approval_requests", [
            { field: "vendorId", operator: "==", value: userProfile.vendorId },
            { field: "status", operator: "==", value: "PENDING" },
          ])
          if (!active) return
          if (isSuperAdmin) {
            setPendingApprovalsCount(rows.length)
          } else {
            const visibleCount = rows.filter((data) => {
              if (data.targetType === "MEAL_PLAN_STRUCTURE" || data.targetType === "STRUCTURAL_ASSIGNMENT") {
                return hasPermission("CAN_APPROVE_STRUCTURE_REQUESTS")
              }
              if (data.targetType === "MENU_UPDATION") {
                return hasPermission("CAN_APPROVE_REQUESTS")
              }
              return false
            }).length
            setPendingApprovalsCount(visibleCount)
          }
        } else if (isSuperAdmin) {
          const rows = await phase3GetDocs<any>("approval_requests", [
            { field: "status", operator: "==", value: "PENDING" },
          ])
          if (!active) return
          setPendingApprovalsCount(rows.length)
        }
      } catch (err) {
        console.warn("Failed to refresh pending approvals count:", err)
      }
    }

    refreshApprovalsCount()
    const unsubSse = subscribeSseTopics("approval", refreshApprovalsCount)
    const timer = setInterval(refreshApprovalsCount, 60000)

    return () => {
      active = false
      unsubSse()
      clearInterval(timer)
    }
  }, [userProfile, isSuperAdmin, hasPermission])

  const pathname = usePathname()

  useEffect(() => {
    setIsIframe(window.self !== window.top)
  }, [])

  // Filter navigation based on user's allowed routes
  const accessFilteredNavigation = useMemo(() => {
    if (isSuperAdmin) return ADMIN_NAVIGATION
    return ADMIN_NAVIGATION.filter((item) => {
      if (item.href === "/admin") return true
      return hasRouteAccess(item.href)
    })
  }, [isSuperAdmin, hasRouteAccess])

  const filteredNavigation = useMemo(() => {
    if (!searchQuery.trim()) return accessFilteredNavigation
    return accessFilteredNavigation.filter((item) => item.name.toLowerCase().includes(searchQuery.toLowerCase()))
  }, [searchQuery, accessFilteredNavigation])

  const handleSignOut = async () => {
    await signOut()
  }

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    setSearchQuery(value)
    setShowSearchResults(value.length > 0)
  }

  const handleSearchResultClick = () => {
    setSearchQuery("")
    setShowSearchResults(false)
    setSidebarOpen(false)
  }

  const toggleSection = (categoryKey: string) => {
    setCollapsedSections((prev) => ({
      ...prev,
      [categoryKey]: !prev[categoryKey],
    }))
  }

  const handleSidebarScroll = useCallback(() => {
    if (sidebarScrollRef.current) {
      sidebarScrollPositionRef.current = sidebarScrollRef.current.scrollTop
    }
  }, [])

  // Restore sidebar scroll position after route change
  useEffect(() => {
    const el = sidebarScrollRef.current
    if (el) {
      requestAnimationFrame(() => {
        el.scrollTop = sidebarScrollPositionRef.current
      })
    }
  }, [pathname])

  const NavigationContent = ({
    isMobile = false,
    navRef,
    onScroll,
  }: {
    isMobile?: boolean
    navRef?: React.Ref<HTMLElement>
    onScroll?: () => void
  }) => (
    <nav ref={navRef} onScroll={onScroll} className="flex-1 overflow-y-auto px-2 py-4 space-y-1">
      {ADMIN_CATEGORIES.map((category) => {
        const categoryItems = accessFilteredNavigation.filter((item) => item.category === category.key)
        if (categoryItems.length === 0) return null
        const isCollapsed = collapsedSections[category.key]
        const CategoryIcon = category.icon

        return (
          <div key={category.key} className="mb-4">
            <button
              onClick={() => toggleSection(category.key)}
              className="w-full flex items-center justify-between px-2 py-2 text-xs font-semibold text-gray-500 uppercase tracking-wider hover:text-gray-700 transition-colors"
            >
              <div className="flex items-center">
                <CategoryIcon className="mr-2 h-4 w-4" />
                {category.label}
              </div>
              {isCollapsed ? <ChevronRight className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>

            {!isCollapsed && (
              <div className="mt-1 space-y-1">
                {categoryItems.map((item) => {
                  const Icon = item.icon
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={cn(
                        "group flex items-center px-2 py-2 text-sm font-medium rounded-md transition-colors",
                        pathname === item.href
                          ? "bg-gray-100 text-gray-900"
                          : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"
                      )}
                      onClick={isMobile ? () => setSidebarOpen(false) : undefined}
                    >
                      <Icon className="mr-3 h-5 w-5 flex-shrink-0" />
                      {item.name}
                    </Link>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </nav>
  )

  if (isIframe) {
    return (
      <InsideAdminShellContext.Provider value={true}>
        <AdminUiModeContext.Provider value={{ uiMode, setUiMode }}>
          <div className="min-h-screen bg-gray-50">
            <NextTopLoader color="#000000" height={3} showSpinner={false} />
            <div className="bg-red-500 text-white text-xs p-1 px-4 z-50">
              <strong>DEBUG:</strong> Type: {userProfile?.userType} | Role ID: {userProfile?.roleId || "NONE"} | Routes:{" "}
              {Array.from(allowedRoutes).length}
            </div>
            <main className="h-screen w-full overflow-y-auto">{children}</main>
          </div>
        </AdminUiModeContext.Provider>
      </InsideAdminShellContext.Provider>
    )
  }

  if (uiMode === "new") {
    return (
      <InsideAdminShellContext.Provider value={true}>
        <AdminUiModeContext.Provider value={{ uiMode, setUiMode }}>
          <InhouseEnterpriseShell
            uiMode={uiMode}
            onUiModeChange={setUiMode}
            accessibleItems={accessFilteredNavigation}
            pendingApprovalsCount={pendingApprovalsCount}
            userType={userProfile?.userType}
            isSuperAdmin={isSuperAdmin}
            onSignOut={handleSignOut}
          >
            {children}
          </InhouseEnterpriseShell>
        </AdminUiModeContext.Provider>
      </InsideAdminShellContext.Provider>
    )
  }

  return (
    <InsideAdminShellContext.Provider value={true}>
      <AdminUiModeContext.Provider value={{ uiMode, setUiMode }}>
        <div className="min-h-screen bg-gray-50">
          <NextTopLoader
            color="#000000"
            initialPosition={0.08}
            crawlSpeed={200}
            height={3}
            crawl={true}
            showSpinner={false}
            easing="ease"
            speed={200}
            shadow="0 0 10px #000000,0 0 5px #000000"
          />

          <div className="bg-red-500 text-white text-xs p-1 px-4 z-50 sticky top-0 break-words">
            <strong>DEBUG:</strong> Type: {userProfile?.userType} | Role ID: {userProfile?.roleId || "NONE"} | isSuperAdmin:{" "}
            {isSuperAdmin ? "YES" : "NO"} <br />
            <strong>ROUTES:</strong> {Array.from(allowedRoutes).join(", ")}
          </div>

          {isSuperAdmin && (
            <div className="bg-red-600 text-white p-4 font-bold text-xl text-center shadow-lg">
              WARNING: YOU ARE LOGGED IN AS A SUPER ADMIN! THIS BYPASSES ALL PATH RESTRICTIONS.
            </div>
          )}

          <ActivityTracker />

          {sidebarOpen && (
            <div className="fixed inset-0 z-50 lg:hidden">
              <div className="fixed inset-0 bg-gray-600 bg-opacity-75" onClick={() => setSidebarOpen(false)} />
              <div className="fixed inset-y-0 left-0 flex w-64 flex-col bg-white">
                <div className="flex h-16 items-center justify-between px-4 flex-shrink-0">
                  <h1 className="text-xl font-bold text-gray-900">Cookhouse Admin</h1>
                  <Button variant="ghost" size="sm" onClick={() => setSidebarOpen(false)}>
                    <X className="h-5 w-5" />
                  </Button>
                </div>
                <div className="flex-1 overflow-hidden flex flex-col">
                  <NavigationContent isMobile={true} />
                </div>
                <div className="p-4 flex-shrink-0">
                  <Button variant="outline" onClick={handleSignOut} className="w-full bg-transparent">
                    <LogOut className="mr-2 h-4 w-4" />
                    Sign Out
                  </Button>
                </div>
              </div>
            </div>
          )}

          <div className="hidden lg:fixed lg:top-16 lg:bottom-0 lg:left-0 lg:flex lg:w-64 lg:flex-col lg:z-40">
            <div className="flex flex-col flex-grow bg-white border-r border-gray-200 overflow-hidden">
              <div className="flex-1 overflow-hidden flex flex-col">
                <NavigationContent navRef={sidebarScrollRef} onScroll={handleSidebarScroll} />
              </div>
              <div className="p-4 flex-shrink-0">
                <Button variant="outline" onClick={handleSignOut} className="w-full bg-transparent">
                  <LogOut className="mr-2 h-4 w-4" />
                  Sign Out
                </Button>
              </div>
            </div>
          </div>

          <div className="fixed top-0 left-0 right-0 z-50 flex h-16 items-center gap-x-4 border-b border-gray-200 bg-white px-4 shadow-sm lg:px-6">
            <Button variant="ghost" size="sm" onClick={() => setSidebarOpen(true)} className="lg:hidden">
              <Menu className="h-5 w-5" />
            </Button>
            <h1 className="hidden lg:block text-xl font-bold text-gray-900 shrink-0">Cookhouse Admin</h1>
            <div className="flex flex-1 gap-x-4 self-stretch lg:gap-x-6">
              <div className="relative flex flex-1 max-w-md">
                <div className="relative w-full">
                  <Search
                    className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
                    style={{ marginTop: "-14px" }}
                  />
                  <Input
                    type="text"
                    placeholder="Search navigation..."
                    value={searchQuery}
                    onChange={handleSearchChange}
                    onFocus={() => setShowSearchResults(searchQuery.length > 0)}
                    onBlur={() => setTimeout(() => setShowSearchResults(false), 200)}
                    className="pl-10 pr-4"
                  />
                </div>

                {showSearchResults && filteredNavigation.length > 0 && (
                  <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-md shadow-lg z-50 max-h-60 overflow-y-auto">
                    {filteredNavigation.map((item) => {
                      const Icon = item.icon
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={handleSearchResultClick}
                          className="flex items-center px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 border-b border-gray-100 last:border-b-0"
                        >
                          <Icon className="mr-3 h-4 w-4 text-gray-400" />
                          <div>
                            <div className="font-medium">{item.name}</div>
                            <div className="text-xs text-gray-500 capitalize">{item.category}</div>
                          </div>
                        </Link>
                      )
                    })}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-3 ml-auto">
                <UiVersionToggle mode={uiMode} onChange={setUiMode} variant="light" />
                <SessionTimeTracker />
              </div>
            </div>
          </div>

          <div className="lg:pl-64 pt-16 h-screen flex flex-col">
            <main className="flex-1 overflow-y-auto py-6 px-4 sm:px-6 lg:px-8 bg-gray-50">{children}</main>
          </div>
        </div>
      </AdminUiModeContext.Provider>
    </InsideAdminShellContext.Provider>
  )
}
