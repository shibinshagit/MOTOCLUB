"use client"

import { Suspense } from "react"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import Dashboard from "@/components/dashboard/dashboard"
import { useAppDispatch } from "@/store/hooks"
import { clearDeviceData } from "@/store/slices/deviceSlice"
import { clearStaff } from "@/store/slices/staffSlice"
import { staffLogout } from "@/app/actions/staff-auth-actions"
import { useRestoreStaffSession } from "@/hooks/use-restore-staff-session"

function PurchaseManagerPageContent() {
  const router = useRouter()
  const dispatch = useAppDispatch()
  const { mounted, isRestoringSession, restoreError, retryRestore, device, activeStaff } = useRestoreStaffSession()

  const handleLogout = async () => {
    try {
      if (device?.id && typeof window !== "undefined") {
        localStorage.removeItem(`staff_session_device_${device.id}`)
      }
      dispatch(clearDeviceData())
      dispatch(clearStaff())
      await staffLogout()
      router.replace("/")
    } catch (error) {
      dispatch(clearDeviceData())
      dispatch(clearStaff())
      router.replace("/")
    }
  }

  if (restoreError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50">
        <div className="text-center space-y-3">
          <p className="text-gray-700">{restoreError}</p>
          <button
            type="button"
            onClick={retryRestore}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (!mounted || isRestoringSession || !activeStaff) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50">
        <div className="text-center">
          <Loader2 className="mx-auto mb-4 h-8 w-8 animate-spin text-gray-400" />
          <p className="text-gray-500">Loading dashboard...</p>
        </div>
      </div>
    )
  }

  return (
    <Dashboard 
      onLogout={handleLogout}
      onlyPosUpdatedSales={true}
      showSalesActions={false}
      showSalesViewModal={false}
      hideAttendanceTab={true}
      hideTransferTab={true}
      hideCustomerTab={true}
    />
  )
}

export default function PurchaseManagerDashboardPage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-screen items-center justify-center bg-gray-50">
        <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
      </div>
    }>
      <PurchaseManagerPageContent />
    </Suspense>
  )
}
