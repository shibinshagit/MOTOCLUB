"use client"

import { useState } from "react"
import Image from "next/image"
import { useRouter } from "next/navigation"
import { Power, Home, LayoutDashboard, Users, Menu, X, UserCircle } from "lucide-react"
import StaffProfileTab from "@/components/staff/staff-profile-tab"
import AttendanceSessionModals from "@/components/attendance/attendance-session-modals"
import { Button } from "@/components/ui/button"
import { BrandLogo } from "@/components/brand-logo"
import GlobalDateFilter from "@/components/dashboard/global-date-filter"
import HomeView from "@/components/dashboard/home-view"
import AdminDashboardView from "@/components/admin/dashboard/admin-dashboard-view"
import { logout } from "@/app/actions/auth-actions"
import { useAppDispatch, useAppSelector } from "@/store/hooks"
import { clearDeviceData, selectCompany, selectDevice } from "@/store/slices/deviceSlice"
import { clearStaff, selectActiveStaff } from "@/store/slices/staffSlice"

interface RoleFinancialDashboardShellProps {
  deviceId: number
  staffName: string
  roleLabel: string
  enableSidebar?: boolean
}

type AnalyticsTab = "home" | "financial" | "staff" | "profile"

export default function RoleFinancialDashboardShell({
  deviceId,
  staffName,
  roleLabel,
  enableSidebar = false,
}: RoleFinancialDashboardShellProps) {
  const isViewer = roleLabel.toLowerCase() === "viewer"
  const activeStaff = useAppSelector(selectActiveStaff)
  const displayStaffName = activeStaff?.name || staffName
  const [activeTab, setActiveTab] = useState<AnalyticsTab>("home")
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)
  const [logoutModalOpen, setLogoutModalOpen] = useState(false)
  const router = useRouter()
  const dispatch = useAppDispatch()
  const device = useAppSelector(selectDevice)
  const company = useAppSelector(selectCompany)
  const deviceLogo = device?.logo_url || null

  const handleLogout = async () => {
    await logout()
    dispatch(clearDeviceData())
    dispatch(clearStaff())
    if (typeof window !== "undefined") {
      localStorage.removeItem("deviceState")
      if (deviceId) {
        localStorage.removeItem(`staff_session_device_${deviceId}`)
      }
    }
    router.push("/")
    router.refresh()
  }

  return (
    <div className="h-screen overflow-hidden bg-background flex flex-col">
      <header className="sticky top-0 z-10 flex h-16 items-center justify-between border-b border-border bg-card px-2 sm:px-4">
        <div className="flex items-center shrink-0 min-w-0 mr-1 sm:mr-3">
          {enableSidebar && (
            <Button
              variant="ghost"
              size="icon"
              className="mr-1.5 md:hidden"
              onClick={() => setIsMobileMenuOpen((prev) => !prev)}
              aria-label="Toggle menu"
            >
              {isMobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </Button>
          )}
          <div className="relative mr-1.5 sm:mr-3 h-8 w-8 sm:h-10 sm:w-10 flex-shrink-0">
            {deviceLogo ? (
              <Image
                src={deviceLogo}
                alt={`${company?.name || device?.name || "Company"} logo`}
                fill
                className="object-contain"
                priority
                unoptimized={deviceLogo.includes("blob.vercel-storage.com")}
              />
            ) : (
              <BrandLogo variant="icon" width={40} height={40} className="h-full w-full" priority />
            )}
          </div>
          <div className="flex flex-col min-w-0 flex-1">
            <span className="text-xs sm:text-xl font-bold text-gray-800 truncate max-w-[140px] sm:max-w-none">
              {company?.name || device?.name || "MOTOCLUB"}
            </span>
          </div>
        </div>

        {!isViewer && (
          <div className="flex items-center justify-center shrink-0 mx-1 sm:mx-2">
            <GlobalDateFilter />
          </div>
        )}

        {!enableSidebar ? (
          <div className="flex items-center gap-2 sm:gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={handleLogout}
              className="gap-1.5 text-red-600 hover:bg-red-50 hover:text-red-700 border-red-200 font-medium"
            >
              <Power className="h-4 w-4" />
              <span>Logout</span>
            </Button>
          </div>
        ) : (
          <div className="w-[90px] hidden sm:block" aria-hidden="true" />
        )}
      </header>

      {enableSidebar ? (
        <div className="flex flex-1 min-h-0">
          {/* Desktop Sidebar */}
          <aside className="hidden md:flex w-64 flex-col border-r border-border bg-card overflow-y-auto shrink-0">
            <nav className="flex-1 space-y-1 p-3">
              <Button
                variant={activeTab === "home" ? "secondary" : "ghost"}
                className="w-full justify-start"
                onClick={() => setActiveTab("home")}
              >
                <Home className="mr-3 h-5 w-5" />
                Home
              </Button>
              <Button
                variant={activeTab === "financial" ? "secondary" : "ghost"}
                className="w-full justify-start"
                onClick={() => setActiveTab("financial")}
              >
                <LayoutDashboard className="mr-3 h-5 w-5" />
                Financial Dashboard
              </Button>
              <Button
                variant={activeTab === "staff" ? "secondary" : "ghost"}
                className="w-full justify-start"
                onClick={() => setActiveTab("staff")}
              >
                <Users className="mr-3 h-5 w-5" />
                Staff Performance
              </Button>
            </nav>
            <div className="p-3 border-t border-border space-y-1">
              <Button
                variant={activeTab === "profile" ? "secondary" : "ghost"}
                onClick={() => setActiveTab("profile")}
                className="w-full justify-start gap-3 h-auto py-2"
              >
                <UserCircle className="h-6 w-6 shrink-0 text-muted-foreground" />
                <div className="flex flex-col items-start text-left min-w-0">
                  <span className="text-sm font-medium truncate max-w-[160px]">{displayStaffName}</span>
                  <span className="text-xs text-muted-foreground">{roleLabel}</span>
                </div>
              </Button>
              <Button
                variant="ghost"
                onClick={() => setLogoutModalOpen(true)}
                className="w-full justify-start gap-3 text-red-600 hover:bg-red-50 hover:text-red-700 font-medium"
              >
                <Power className="h-5 w-5" />
                <span>Logout</span>
              </Button>
            </div>
          </aside>

          {/* Mobile Sidebar Drawer */}
          {isMobileMenuOpen && (
            <div className="fixed inset-0 z-40 flex md:hidden">
              <div
                className="fixed inset-0 bg-black/40"
                onClick={() => setIsMobileMenuOpen(false)}
              />
              <aside className="relative z-50 flex w-64 flex-col border-r border-border bg-card pt-4">
                <nav className="flex-1 space-y-1 p-3">
                  <Button
                    variant={activeTab === "home" ? "secondary" : "ghost"}
                    className="w-full justify-start"
                    onClick={() => { setActiveTab("home"); setIsMobileMenuOpen(false) }}
                  >
                    <Home className="mr-3 h-5 w-5" />
                    Home
                  </Button>
                  <Button
                    variant={activeTab === "financial" ? "secondary" : "ghost"}
                    className="w-full justify-start"
                    onClick={() => { setActiveTab("financial"); setIsMobileMenuOpen(false) }}
                  >
                    <LayoutDashboard className="mr-3 h-5 w-5" />
                    Financial Dashboard
                  </Button>
                  <Button
                    variant={activeTab === "staff" ? "secondary" : "ghost"}
                    className="w-full justify-start"
                    onClick={() => { setActiveTab("staff"); setIsMobileMenuOpen(false) }}
                  >
                    <Users className="mr-3 h-5 w-5" />
                    Staff Performance
                  </Button>
                </nav>
                <div className="p-3 border-t border-border space-y-1">
                  <Button
                    variant={activeTab === "profile" ? "secondary" : "ghost"}
                    onClick={() => { setActiveTab("profile"); setIsMobileMenuOpen(false) }}
                    className="w-full justify-start gap-3 h-auto py-2"
                  >
                    <UserCircle className="h-6 w-6 shrink-0 text-muted-foreground" />
                    <div className="flex flex-col items-start text-left min-w-0">
                      <span className="text-sm font-medium truncate max-w-[160px]">{displayStaffName}</span>
                      <span className="text-xs text-muted-foreground">{roleLabel}</span>
                    </div>
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => { setIsMobileMenuOpen(false); setLogoutModalOpen(true) }}
                    className="w-full justify-start gap-3 text-red-600 hover:bg-red-50 hover:text-red-700 font-medium"
                  >
                    <Power className="h-5 w-5" />
                    <span>Logout</span>
                  </Button>
                </div>
              </aside>
            </div>
          )}

          <main className="flex-1 overflow-y-auto px-4 py-6">
            {activeTab === "home" && (
              <HomeView userId={deviceId} currency={device?.currency || "AED"} />
            )}
            {activeTab === "financial" && (
              <AdminDashboardView
                deviceId={deviceId}
                title="Financial Dashboard"
                hideLockAndAdminBadge
                isViewer={isViewer}
                roleLabel={roleLabel}
                section="financial"
              />
            )}
            {activeTab === "staff" && (
              <AdminDashboardView
                deviceId={deviceId}
                title="Staff Performance"
                hideLockAndAdminBadge
                isViewer={isViewer}
                roleLabel={roleLabel}
                section="staff"
              />
            )}
            {activeTab === "profile" && <StaffProfileTab />}
          </main>
        </div>
      ) : (
        <main className="flex-1 container mx-auto px-4 py-6">
          <AdminDashboardView
            deviceId={deviceId}
            title="Financial Dashboard"
            hideLockAndAdminBadge
            isViewer={isViewer}
            roleLabel={roleLabel}
          />
        </main>
      )}
      <AttendanceSessionModals
        logoutOpen={logoutModalOpen}
        onLogoutOpenChange={setLogoutModalOpen}
        onConfirmLogout={handleLogout}
      />
    </div>
  )
}
