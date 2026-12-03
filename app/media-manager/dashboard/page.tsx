"use client"

import { Suspense } from "react"
import { Loader2 } from "lucide-react"
import StaffDashboard from "@/components/staff/staff-dashboard"
import { useRestoreStaffSession } from "@/hooks/use-restore-staff-session"

function MediaManagerDashboardPageContent() {
  const { mounted, isRestoringSession, restoreError, retryRestore } = useRestoreStaffSession()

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

  if (!mounted || isRestoringSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-50">
        <div className="text-center">
          <Loader2 className="mx-auto mb-4 h-8 w-8 animate-spin text-gray-400" />
          <p className="text-gray-500">Loading dashboard...</p>
        </div>
      </div>
    )
  }

  return <StaffDashboard initialTab="inventory" />
}

export default function MediaManagerDashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-gray-50">
          <div className="text-center">
            <Loader2 className="mx-auto mb-4 h-8 w-8 animate-spin text-gray-400" />
            <p className="text-gray-500">Loading dashboard...</p>
          </div>
        </div>
      }
    >
      <MediaManagerDashboardPageContent />
    </Suspense>
  )
}

