"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import {
  Users,
  UserCheck,
  ShieldCheck,
  User,
  Filter,
  ShoppingBag,
  Package,
  TrendingUp,
  Truck,
  Loader2,
  ClipboardList,
  CheckCircle2,
  Send,
  RotateCcw,
  XCircle,
} from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import {
  getStaffFinancialModalMetrics,
  getPurchaseManagerModalMetrics,
  getLogisticsModalMetrics,
  type StaffFinancialModalMetrics,
  type PurchaseManagerModalMetrics,
  type LogisticsModalMetrics,
  type StaffSummaryData,
} from "@/app/actions/admin-dashboard-actions"
import { useAppSelector } from "@/store/hooks"
import { selectDateRange } from "@/store/slices/dateRangeSlice"
import { formatCurrency } from "@/lib/utils"

interface AdminDashboardStaffSectionProps {
  data: StaffSummaryData
  deviceId?: number
}

const EXCLUDED_STAFF_ROLES = new Set(["viewer", "partner"])

const ROLE_ORDER: string[] = [
  "admin",
  "analytics",
  "media manager",
  "staff",
  "sales staff",
  "purchase manager",
  "logistics",
]

function getRoleSortIndex(role: string): number {
  const normalized = formatRoleLabel(role).toLowerCase()
  const idx = ROLE_ORDER.indexOf(normalized)
  return idx === -1 ? ROLE_ORDER.length : idx
}

function compareRoles(a: string, b: string): number {
  const idxA = getRoleSortIndex(a)
  const idxB = getRoleSortIndex(b)
  if (idxA !== idxB) return idxA - idxB
  return formatRoleLabel(a).localeCompare(formatRoleLabel(b))
}

function formatRoleLabel(role: string): string {
  const cleaned = role.trim().replace(/[_-]+/g, " ")
  if (!cleaned) return "Staff"
  return cleaned
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ")
}

type StaffMember = StaffSummaryData["activity"][number]

export default function AdminDashboardStaffSection({
  data,
  deviceId,
}: AdminDashboardStaffSectionProps) {
  const [selectedRole, setSelectedRole] = useState<string>("All")
  const [selectedStaff, setSelectedStaff] = useState<StaffMember | null>(null)
  const [modalMetrics, setModalMetrics] = useState<StaffFinancialModalMetrics | null>(null)
  const [pmMetrics, setPmMetrics] = useState<PurchaseManagerModalMetrics | null>(null)
  const [logisticsMetrics, setLogisticsMetrics] = useState<LogisticsModalMetrics | null>(null)
  const [modalLoading, setModalLoading] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  const staffCacheRef = useRef<Map<string, StaffFinancialModalMetrics>>(new Map())
  const pmCacheRef = useRef<Map<string, PurchaseManagerModalMetrics>>(new Map())
  const logisticsCacheRef = useRef<Map<string, LogisticsModalMetrics>>(new Map())

  const navbarDateRange = useAppSelector(selectDateRange)

  const activeStaff = useMemo(
    () =>
      data.activity.filter(
        (member) =>
          member.isActive &&
          !EXCLUDED_STAFF_ROLES.has((member.role || "").trim().toLowerCase())
      ),
    [data.activity]
  )

  const roleOptions = useMemo(() => {
    const roles = new Set<string>()
    for (const member of activeStaff) {
      const role = (member.role || "").trim()
      if (role) {
        roles.add(formatRoleLabel(role))
      }
    }
    return ["All", ...Array.from(roles).sort(compareRoles)]
  }, [activeStaff])

  const activeTotalStaff = activeStaff.length

  const filteredStaff = useMemo(() => {
    const list =
      selectedRole === "All"
        ? [...activeStaff]
        : activeStaff.filter(
            (member) =>
              formatRoleLabel(member.role || "").toLowerCase() ===
              selectedRole.toLowerCase()
          )
    return list.sort((a, b) => {
      const roleCmp = compareRoles(a.role || "", b.role || "")
      if (roleCmp !== 0) return roleCmp
      return a.name.localeCompare(b.name)
    })
  }, [activeStaff, selectedRole])

  useEffect(() => {
    if (!selectedStaff) return

    const roleLower = formatRoleLabel(selectedStaff.role || "").toLowerCase()
    const cacheKey = `${roleLower}-${selectedStaff.id}-${deviceId ?? 0}-${navbarDateRange.from}-${navbarDateRange.to}`

    setModalError(null)
    setModalMetrics(null)
    setPmMetrics(null)
    setLogisticsMetrics(null)

    if (roleLower === "staff") {
      const cached = staffCacheRef.current.get(cacheKey)
      if (cached) {
        setModalMetrics(cached)
        setModalLoading(false)
        return
      }
    } else if (roleLower === "purchase manager") {
      const cached = pmCacheRef.current.get(cacheKey)
      if (cached) {
        setPmMetrics(cached)
        setModalLoading(false)
        return
      }
    } else if (roleLower === "logistics") {
      const cached = logisticsCacheRef.current.get(cacheKey)
      if (cached) {
        setLogisticsMetrics(cached)
        setModalLoading(false)
        return
      }
    } else {
      return
    }

    let cancelled = false
    setModalLoading(true)

    const params = {
      staffId: selectedStaff.id,
      deviceId,
      startDate: navbarDateRange.from,
      endDate: navbarDateRange.to,
    }

    if (roleLower === "staff") {
      getStaffFinancialModalMetrics(params)
        .then((res) => {
          if (cancelled) return
          if (res.success && res.data) {
            staffCacheRef.current.set(cacheKey, res.data)
            setModalMetrics(res.data)
          } else {
            setModalError(res.message || "Failed to load staff metrics.")
          }
        })
        .catch(() => {
          if (!cancelled) setModalError("Failed to load staff metrics.")
        })
        .finally(() => {
          if (!cancelled) setModalLoading(false)
        })
    } else if (roleLower === "purchase manager") {
      getPurchaseManagerModalMetrics(params)
        .then((res) => {
          if (cancelled) return
          if (res.success && res.data) {
            pmCacheRef.current.set(cacheKey, res.data)
            setPmMetrics(res.data)
          } else {
            setModalError(res.message || "Failed to load purchase manager metrics.")
          }
        })
        .catch(() => {
          if (!cancelled) setModalError("Failed to load purchase manager metrics.")
        })
        .finally(() => {
          if (!cancelled) setModalLoading(false)
        })
    } else if (roleLower === "logistics") {
      getLogisticsModalMetrics(params)
        .then((res) => {
          if (cancelled) return
          if (res.success && res.data) {
            logisticsCacheRef.current.set(cacheKey, res.data)
            setLogisticsMetrics(res.data)
          } else {
            setModalError(res.message || "Failed to load logistics metrics.")
          }
        })
        .catch(() => {
          if (!cancelled) setModalError("Failed to load logistics metrics.")
        })
        .finally(() => {
          if (!cancelled) setModalLoading(false)
        })
    }

    return () => {
      cancelled = true
    }
  }, [selectedStaff, deviceId, navbarDateRange.from, navbarDateRange.to])

  return (
    <div className="space-y-4">
      {/* 2 Staff KPI Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Card className="border-gray-200 bg-white shadow-sm">
          <CardContent className="flex items-center gap-3.5 p-4">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-gray-500">Total Staff</p>
              <p className="text-xl font-bold text-gray-900">{activeTotalStaff}</p>
              <p className="text-[11px] text-gray-400">Active across all roles</p>
            </div>
          </CardContent>
        </Card>

        <Card className="border-gray-200 bg-white shadow-sm">
          <CardContent className="flex items-center gap-3.5 p-4">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
              <UserCheck className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-medium text-gray-500">No. of Staffs</p>
              <p className="text-xl font-bold text-emerald-700">{filteredStaff.length}</p>
              <p className="text-[11px] text-gray-400">
                {selectedRole === "All" ? "All roles" : selectedRole}
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Role Filter + Staffs Table */}
      <Card className="border-gray-200 bg-white shadow-sm overflow-hidden">
        <CardHeader className="p-4 sm:p-5 border-b border-gray-100">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle className="text-base font-semibold text-gray-900">
                Staffs
              </CardTitle>
              <CardDescription className="text-xs text-gray-500 mt-0.5">
                Staff members in this company and device
              </CardDescription>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5 text-xs text-gray-500">
                <Filter className="h-3.5 w-3.5" />
                <label htmlFor="staff-role-filter" className="font-medium">
                  Role:
                </label>
              </div>
              <select
                id="staff-role-filter"
                value={selectedRole}
                onChange={(e) => setSelectedRole(e.target.value)}
                className="h-8 rounded-md border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-700 shadow-xs focus:border-violet-500 focus:outline-none focus:ring-1 focus:ring-violet-500"
              >
                {roleOptions.map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {filteredStaff.length === 0 ? (
            <div className="p-8 text-center text-sm text-gray-500">
              No staff members found{selectedRole !== "All" ? ` for role "${selectedRole}"` : ""}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-gray-700">
                <thead className="bg-gray-50/75 border-b border-gray-200 text-[11px] font-semibold text-gray-500 uppercase tracking-wider">
                  <tr>
                    <th scope="col" className="px-4 py-3">Staff Name</th>
                    <th scope="col" className="px-4 py-3">Role</th>
                    <th scope="col" className="px-4 py-3 hidden sm:table-cell">Position</th>
                    <th scope="col" className="px-4 py-3 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredStaff.map((member) => {
                    const roleLabel = formatRoleLabel(member.role || "Staff")
                    const roleLower = roleLabel.toLowerCase()
                    const isAdmin = roleLower === "admin"
                    const isPartner = roleLower === "partner"
                    const isClickable =
                      roleLower === "staff" ||
                      roleLower === "purchase manager" ||
                      roleLower === "logistics"

                    return (
                      <tr
                        key={member.id}
                        onClick={isClickable ? () => setSelectedStaff(member) : undefined}
                        className={`transition-colors ${
                          isClickable
                            ? "cursor-pointer hover:bg-violet-50/50"
                            : "hover:bg-gray-50/50"
                        }`}
                      >
                        <td className="px-4 py-3 font-medium text-gray-900 flex items-center gap-2">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-600 font-semibold text-xs">
                            {member.name.charAt(0).toUpperCase()}
                          </div>
                          <span className="truncate">{member.name}</span>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                              isAdmin
                                ? "bg-violet-50 text-violet-700 border border-violet-200"
                                : isPartner
                                ? "bg-blue-50 text-blue-700 border border-blue-200"
                                : "bg-gray-100 text-gray-700"
                            }`}
                          >
                            {isAdmin ? (
                              <ShieldCheck className="h-3 w-3" />
                            ) : (
                              <User className="h-3 w-3" />
                            )}
                            {roleLabel}
                          </span>
                        </td>
                        <td className="px-4 py-3 hidden sm:table-cell text-gray-500">
                          {member.position || "—"}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              member.isActive
                                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                : "bg-gray-100 text-gray-500"
                            }`}
                          >
                            {member.isActive ? "Active" : "Inactive"}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Role Performance Modal (Staff, Purchase Manager, Logistics) */}
      <Dialog
        open={Boolean(selectedStaff)}
        onOpenChange={(open) => {
          if (!open) setSelectedStaff(null)
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold text-gray-900">
              <span>{selectedStaff?.name}</span>
              <span className="inline-flex items-center rounded-md bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-700">
                {selectedStaff ? formatRoleLabel(selectedStaff.role || "Staff") : ""}
              </span>
            </DialogTitle>
            <DialogDescription className="text-xs text-gray-500">
              Performance for {navbarDateRange.from} to {navbarDateRange.to}
            </DialogDescription>
          </DialogHeader>

          {modalLoading ? (
            <div className="flex items-center justify-center py-10 text-sm text-gray-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
              <span>Loading metrics...</span>
            </div>
          ) : modalError ? (
            <div className="py-6 text-center text-sm text-red-600">{modalError}</div>
          ) : modalMetrics ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 pt-2">
              <Card className="border-gray-200 bg-white shadow-xs">
                <CardContent className="flex items-center gap-3 p-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                    <ShoppingBag className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-gray-500">Total No. of Sales</p>
                    <p className="text-lg font-bold text-gray-900">{modalMetrics.salesCount}</p>
                    <p className="text-xs font-semibold text-blue-700 truncate">
                      {formatCurrency(modalMetrics.receivedSalesAmount, modalMetrics.currency)}
                    </p>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-gray-200 bg-white shadow-xs">
                <CardContent className="flex items-center gap-3 p-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                    <Package className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-gray-500">COGS</p>
                    <p className="text-lg font-bold text-gray-900 truncate">
                      {formatCurrency(modalMetrics.cogs, modalMetrics.currency)}
                    </p>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-gray-200 bg-white shadow-xs">
                <CardContent className="flex items-center gap-3 p-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                    <TrendingUp className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-gray-500">Profit</p>
                    <p className="text-lg font-bold text-emerald-700 truncate">
                      {formatCurrency(modalMetrics.profit, modalMetrics.currency)}
                    </p>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-gray-200 bg-white shadow-xs">
                <CardContent className="flex items-center gap-3 p-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                    <Truck className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-gray-500">Courier Expense</p>
                    <p className="text-lg font-bold text-rose-700 truncate">
                      {formatCurrency(modalMetrics.courierExpense, modalMetrics.currency)}
                    </p>
                  </div>
                </CardContent>
              </Card>
            </div>
          ) : pmMetrics ? (
            <div className="space-y-4 pt-2">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Card className="border-gray-200 bg-white shadow-xs">
                  <CardContent className="flex items-center gap-3 p-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                      <ClipboardList className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-gray-500">No. of Purchase Orders</p>
                      <p className="text-lg font-bold text-gray-900">{pmMetrics.totalOrders}</p>
                      <p className="text-xs font-semibold text-blue-700 truncate">
                        {formatCurrency(pmMetrics.totalAmount, pmMetrics.currency)}
                      </p>
                    </div>
                  </CardContent>
                </Card>

                <Card className="border-gray-200 bg-white shadow-xs">
                  <CardContent className="flex items-center gap-3 p-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                      <CheckCircle2 className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-gray-500">No. of Purchases Delivered</p>
                      <p className="text-lg font-bold text-emerald-700">{pmMetrics.deliveredCount}</p>
                    </div>
                  </CardContent>
                </Card>

                <Card className="border-gray-200 bg-white shadow-xs">
                  <CardContent className="flex items-center gap-3 p-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                      <RotateCcw className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-gray-500">No. of Purchases Returned</p>
                      <p className="text-lg font-bold text-amber-700">{pmMetrics.returnedCount}</p>
                      <p className="text-xs font-semibold text-amber-700 truncate">
                        {formatCurrency(pmMetrics.returnedAmount, pmMetrics.currency)}
                      </p>
                    </div>
                  </CardContent>
                </Card>

                <Card className="border-gray-200 bg-white shadow-xs">
                  <CardContent className="flex items-center gap-3 p-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                      <XCircle className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium text-gray-500">No. of Purchases Cancelled</p>
                      <p className="text-lg font-bold text-rose-700">{pmMetrics.cancelledCount}</p>
                      <p className="text-xs font-semibold text-rose-700 truncate">
                        {formatCurrency(pmMetrics.cancelledAmount, pmMetrics.currency)}
                      </p>
                    </div>
                  </CardContent>
                </Card>
              </div>

              <div className="rounded-lg border border-gray-200 overflow-hidden">
                {pmMetrics.suppliers.length === 0 ? (
                  <div className="p-4 text-center text-xs text-gray-500">
                    No purchase orders found in this period.
                  </div>
                ) : (
                  <div className="max-h-56 overflow-y-auto">
                    <table className="w-full text-left text-xs text-gray-700">
                      <thead className="bg-gray-50 border-b border-gray-200 text-[11px] font-semibold text-gray-500 uppercase">
                        <tr>
                          <th scope="col" className="px-3.5 py-2.5">Supplier</th>
                          <th scope="col" className="px-3.5 py-2.5 text-right">No. of Orders</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {pmMetrics.suppliers.map((sup) => (
                          <tr key={sup.supplierName} className="hover:bg-gray-50/50">
                            <td className="px-3.5 py-2.5 font-medium text-gray-900">
                              {sup.supplierName}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-semibold text-gray-700">
                              {sup.orderCount}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : logisticsMetrics ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 pt-2">
              <Card className="border-gray-200 bg-white shadow-xs">
                <CardContent className="flex items-center gap-3 p-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
                    <Truck className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-gray-500">Total Orders Handled</p>
                    <p className="text-lg font-bold text-gray-900">{logisticsMetrics.totalHandled}</p>
                    <p className="text-[10px] text-gray-400">Shipped + Delivered + Returned</p>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-gray-200 bg-white shadow-xs">
                <CardContent className="flex items-center gap-3 p-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                    <CheckCircle2 className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-gray-500">No. of Orders Delivered</p>
                    <p className="text-lg font-bold text-emerald-700">{logisticsMetrics.deliveredCount}</p>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-gray-200 bg-white shadow-xs">
                <CardContent className="flex items-center gap-3 p-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                    <Send className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-gray-500">No. of Orders Shipped</p>
                    <p className="text-lg font-bold text-blue-700">{logisticsMetrics.shippedCount}</p>
                  </div>
                </CardContent>
              </Card>

              <Card className="border-gray-200 bg-white shadow-xs">
                <CardContent className="flex items-center gap-3 p-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                    <RotateCcw className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-gray-500">No. of Orders Returned</p>
                    <p className="text-lg font-bold text-rose-700">{logisticsMetrics.returnedCount}</p>
                  </div>
                </CardContent>
              </Card>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
