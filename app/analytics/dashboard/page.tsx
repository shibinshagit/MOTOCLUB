import { redirect } from "next/navigation"
import { getStaffSession } from "@/lib/staff-session"
import RoleFinancialDashboardShell from "@/components/admin/dashboard/role-financial-dashboard-shell"

export default async function AnalyticsDashboardPage() {
  const session = await getStaffSession()

  if (!session || session.role !== "analytics") {
    redirect("/?session_expired=true")
  }

  return (
    <RoleFinancialDashboardShell
      deviceId={session.deviceId}
      staffName={String(session.name || session.staffName || "Analytics")}
      roleLabel="Analytics"
      enableSidebar
    />
  )
}
