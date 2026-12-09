"use client"

import Image from "next/image"
import { useRouter } from "next/navigation"
import { Power } from "lucide-react"
import { Button } from "@/components/ui/button"
import { BrandLogo } from "@/components/brand-logo"
import GlobalDateFilter from "@/components/dashboard/global-date-filter"
import AdminDashboardView from "@/components/admin/dashboard/admin-dashboard-view"
import { logout } from "@/app/actions/auth-actions"
import { useAppDispatch, useAppSelector } from "@/store/hooks"
import { clearDeviceData, selectCompany, selectDevice } from "@/store/slices/deviceSlice"
import { clearStaff } from "@/store/slices/staffSlice"

interface RoleFinancialDashboardShellProps {
  deviceId: number
  staffName: string
  roleLabel: string
}

export default function RoleFinancialDashboardShell({
  deviceId,
  roleLabel,
}: RoleFinancialDashboardShellProps) {
  const isViewer = roleLabel.toLowerCase() === "viewer"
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
    <div className="min-h-screen bg-background flex flex-col">
      <header className="sticky top-0 z-10 flex h-16 items-center justify-between border-b border-border bg-card px-2 sm:px-4">
        <div className="flex items-center shrink-0 min-w-0 mr-1 sm:mr-3">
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

        <div className="flex items-center gap-2 sm:gap-3">
          {!isViewer && <GlobalDateFilter />}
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
      </header>

      <main className="flex-1 container mx-auto px-4 py-6">
        <AdminDashboardView
          deviceId={deviceId}
          title="Financial Dashboard"
          hideLockAndAdminBadge
          isViewer={isViewer}
          roleLabel={roleLabel}
        />
      </main>
    </div>
  )
}
