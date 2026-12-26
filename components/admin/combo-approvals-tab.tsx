"use client"

import { useState, useEffect, useCallback } from "react"
import { Layers, Check, X, Calendar, Loader2, RefreshCw, ChevronLeft, ChevronRight } from "lucide-react"
import { TableRowsInput } from "@/components/ui/table-rows-input"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useToast } from "@/components/ui/use-toast"
import { ComboStatus, ProductCombo, getComboStatus } from "@/lib/combo-utils"
import {
  approveProductCombo,
  getApprovedComboApprovals,
  getPendingComboApprovals,
  rejectProductCombo,
} from "@/app/actions/combo-actions"

const STATUS_STYLES: Record<ComboStatus, { label: string; className: string }> = {
  active: { label: "Active", className: "bg-emerald-100 text-emerald-800" },
  inactive: { label: "Inactive", className: "bg-slate-100 text-slate-700" },
  scheduled: { label: "Scheduled", className: "bg-blue-100 text-blue-800" },
  expired: { label: "Expired", className: "bg-amber-100 text-amber-800" },
}

export default function ComboApprovalsTab({ deviceId }: { deviceId?: number } = {}) {
  const { toast } = useToast()
  const [activeTab, setActiveTab] = useState<"requests" | "approved">("requests")
  const [pendingCombos, setPendingCombos] = useState<ProductCombo[]>([])
  const [approvedCombos, setApprovedCombos] = useState<ProductCombo[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [processingId, setProcessingId] = useState<number | null>(null)
  const [rejectingCombo, setRejectingCombo] = useState<ProductCombo | null>(null)
  const [rejectReason, setRejectReason] = useState("")
  const [selectedCombo, setSelectedCombo] = useState<ProductCombo | null>(null)
  const [currentPage, setCurrentPage] = useState(1)
  const [itemsPerPage, setItemsPerPage] = useState(10)

  const loadData = useCallback(async () => {
    setIsLoading(true)
    const [pendingRes, approvedRes] = await Promise.all([
      getPendingComboApprovals(deviceId),
      getApprovedComboApprovals(deviceId),
    ])
    if (pendingRes.success && pendingRes.combos) {
      setPendingCombos(pendingRes.combos)
    } else {
      toast({
        title: "Error",
        description: pendingRes.error || "Failed to load pending combo approvals",
        variant: "destructive",
      })
    }
    if (approvedRes.success && approvedRes.combos) {
      setApprovedCombos(approvedRes.combos)
    }
    setIsLoading(false)
  }, [toast, deviceId])

  useEffect(() => {
    loadData()
  }, [loadData])

  useEffect(() => {
    setCurrentPage(1)
  }, [activeTab])

  const activeList = activeTab === "requests" ? pendingCombos : approvedCombos
  const totalPages = Math.max(1, Math.ceil(activeList.length / itemsPerPage))
  const safePage = Math.min(currentPage, totalPages)
  const startIndex = (safePage - 1) * itemsPerPage
  const paginatedPendingCombos = pendingCombos.slice(startIndex, startIndex + itemsPerPage)
  const paginatedApprovedCombos = approvedCombos.slice(startIndex, startIndex + itemsPerPage)

  const handleApprove = async (combo: ProductCombo) => {
    setProcessingId(combo.id)
    const res = await approveProductCombo(combo.id)
    setProcessingId(null)
    if (res.success) {
      toast({ title: "Approved", description: `"${combo.name}" has been approved.` })
      loadData()
    } else {
      toast({
        title: "Error",
        description: res.error || "Failed to approve combo",
        variant: "destructive",
      })
    }
  }

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!rejectingCombo) return
    if (!rejectReason.trim()) {
      toast({
        description: "Please enter a rejection reason",
        variant: "destructive",
      })
      return
    }
    setProcessingId(rejectingCombo.id)
    const res = await rejectProductCombo(rejectingCombo.id, rejectReason.trim())
    setProcessingId(null)
    if (res.success) {
      toast({ title: "Rejected", description: `"${rejectingCombo.name}" has been rejected.` })
      setRejectingCombo(null)
      setRejectReason("")
      loadData()
    } else {
      toast({
        title: "Error",
        description: res.error || "Failed to reject combo",
        variant: "destructive",
      })
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-slate-100 text-slate-700">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-slate-900">Combo Approvals</h1>
            <p className="text-sm text-slate-500">
              Review pending requests and view approved product combos
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <Button
            size="sm"
            variant="outline"
            onClick={loadData}
            disabled={isLoading}
          >
            <RefreshCw className={`h-4 w-4 mr-1.5 ${isLoading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-lg">
          <Button
            size="sm"
            variant={activeTab === "requests" ? "secondary" : "ghost"}
            className={activeTab === "requests" ? "bg-white shadow-sm" : ""}
            onClick={() => setActiveTab("requests")}
          >
            Requests ({pendingCombos.length})
          </Button>
          <Button
            size="sm"
            variant={activeTab === "approved" ? "secondary" : "ghost"}
            className={activeTab === "approved" ? "bg-white shadow-sm" : ""}
            onClick={() => setActiveTab("approved")}
          >
            Approved ({approvedCombos.length})
          </Button>
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 flex items-center justify-center text-slate-500 gap-2">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading combos...
        </div>
      ) : activeTab === "requests" ? (
        pendingCombos.length === 0 ? (
          <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-500">
            No pending combos waiting for approval.
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 uppercase tracking-wider">
                    <th className="py-3 px-4">Combo</th>
                    <th className="py-3 px-4">Schedule</th>
                    <th className="py-3 px-4">Pricing</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {paginatedPendingCombos.map((combo) => {
                    const savings = Math.max(0, combo.original_total - combo.combo_price)

                    return (
                      <tr
                        key={combo.id}
                        onClick={() => setSelectedCombo(combo)}
                        className="hover:bg-slate-50/80 align-middle cursor-pointer"
                      >
                        <td className="py-3.5 px-4">
                          <div className="flex items-center gap-3">
                            {combo.image_url && (
                              <img
                                src={combo.image_url}
                                alt={combo.name}
                                className="h-10 w-10 rounded-lg object-cover border border-slate-200 shrink-0"
                              />
                            )}
                            <div>
                              <div className="font-semibold text-slate-900">{combo.name}</div>
                              {combo.description && (
                                <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                                  {combo.description}
                                </p>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-1.5 text-xs text-slate-600">
                            <Calendar className="h-3.5 w-3.5 text-slate-400" />
                            <span>
                              {combo.start_date ? combo.start_date.slice(0, 10) : "Anytime"} →{" "}
                              {combo.end_date ? combo.end_date.slice(0, 10) : "No end date"}
                            </span>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div className="flex flex-col">
                            <span className="text-xs line-through text-slate-400">
                              ₹{combo.original_total.toLocaleString("en-IN")}
                            </span>
                            <span className="font-bold text-emerald-700">
                              ₹{combo.combo_price.toLocaleString("en-IN")}
                            </span>
                          </div>
                          {savings > 0 && (
                            <p className="text-[11px] text-emerald-600 font-medium">
                              Save ₹{savings.toLocaleString("en-IN")}
                            </p>
                          )}
                        </td>

                        <td
                          className="py-3.5 px-4 whitespace-nowrap text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-red-600 hover:text-red-700 hover:bg-red-50"
                              disabled={processingId === combo.id}
                              onClick={() => {
                                setRejectingCombo(combo)
                                setRejectReason("")
                              }}
                            >
                              <X className="h-4 w-4 mr-1" /> Reject
                            </Button>
                            <Button
                              size="sm"
                              disabled={processingId === combo.id}
                              onClick={() => handleApprove(combo)}
                            >
                              {processingId === combo.id ? (
                                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                              ) : (
                                <Check className="h-4 w-4 mr-1" />
                              )}
                              Approve
                            </Button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {pendingCombos.length > 0 && (
              <div className="flex flex-col sm:flex-row items-center justify-between px-4 py-3 border-t border-slate-200 bg-slate-50 gap-4">
                <div className="text-xs text-slate-500">
                  Showing <span className="font-medium text-slate-700">{startIndex + 1}</span> to{" "}
                  <span className="font-medium text-slate-700">
                    {Math.min(startIndex + itemsPerPage, pendingCombos.length)}
                  </span>{" "}
                  of <span className="font-medium text-slate-700">{pendingCombos.length}</span> results
                </div>
                <div className="flex items-center gap-2">
                  <TableRowsInput
                    value={itemsPerPage}
                    onChange={(val) => {
                      setItemsPerPage(val)
                      setCurrentPage(1)
                    }}
                    disabled={isLoading}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={safePage <= 1 || isLoading}
                    className="h-8 text-xs px-3"
                  >
                    <ChevronLeft className="h-3.5 w-3.5 mr-1" />
                    Previous
                  </Button>
                  <div className="text-xs font-medium text-slate-600 min-w-[2rem] text-center">
                    {safePage}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={safePage >= totalPages || isLoading}
                    className="h-8 text-xs px-3"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5 ml-1" />
                  </Button>
                </div>
              </div>
            )}
          </div>
        )
      ) : approvedCombos.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-500">
          No approved combos yet.
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600 uppercase tracking-wider">
                  <th className="py-3 px-4">Combo</th>
                  <th className="py-3 px-4">Schedule</th>
                  <th className="py-3 px-4">Pricing</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {paginatedApprovedCombos.map((combo) => {
                  const status = getComboStatus(combo)
                  const badge = STATUS_STYLES[status]
                  const savings = Math.max(0, combo.original_total - combo.combo_price)

                  return (
                    <tr
                      key={combo.id}
                      onClick={() => setSelectedCombo(combo)}
                      className="hover:bg-slate-50/80 align-middle cursor-pointer"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-3">
                          {combo.image_url && (
                            <img
                              src={combo.image_url}
                              alt={combo.name}
                              className="h-10 w-10 rounded-lg object-cover border border-slate-200 shrink-0"
                            />
                          )}
                          <div>
                            <div className="font-semibold text-slate-900">{combo.name}</div>
                            {combo.description && (
                              <p className="text-xs text-slate-500 mt-0.5 line-clamp-1">
                                {combo.description}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 text-xs text-slate-600">
                          <Calendar className="h-3.5 w-3.5 text-slate-400" />
                          <span>
                            {combo.start_date ? combo.start_date.slice(0, 10) : "Anytime"} →{" "}
                            {combo.end_date ? combo.end_date.slice(0, 10) : "No end date"}
                          </span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex flex-col">
                          <span className="text-xs line-through text-slate-400">
                            ₹{combo.original_total.toLocaleString("en-IN")}
                          </span>
                          <span className="font-bold text-emerald-700">
                            ₹{combo.combo_price.toLocaleString("en-IN")}
                          </span>
                        </div>
                        {savings > 0 && (
                          <p className="text-[11px] text-emerald-600 font-medium">
                            Save ₹{savings.toLocaleString("en-IN")}
                          </p>
                        )}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`text-xs font-medium px-2 py-0.5 rounded-full ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {approvedCombos.length > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between px-4 py-3 border-t border-slate-200 bg-slate-50 gap-4">
              <div className="text-xs text-slate-500">
                Showing <span className="font-medium text-slate-700">{startIndex + 1}</span> to{" "}
                <span className="font-medium text-slate-700">
                  {Math.min(startIndex + itemsPerPage, approvedCombos.length)}
                </span>{" "}
                of <span className="font-medium text-slate-700">{approvedCombos.length}</span> results
              </div>
              <div className="flex items-center gap-2">
                <TableRowsInput
                  value={itemsPerPage}
                  onChange={(val) => {
                    setItemsPerPage(val)
                    setCurrentPage(1)
                  }}
                  disabled={isLoading}
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={safePage <= 1 || isLoading}
                  className="h-8 text-xs px-3"
                >
                  <ChevronLeft className="h-3.5 w-3.5 mr-1" />
                  Previous
                </Button>
                <div className="text-xs font-medium text-slate-600 min-w-[2rem] text-center">
                  {safePage}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage >= totalPages || isLoading}
                  className="h-8 text-xs px-3"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5 ml-1" />
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {selectedCombo && (
        <div
          className="fixed inset-0 !mt-0 z-[100] flex items-center justify-center bg-black/50 p-4"
          onClick={() => setSelectedCombo(null)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
              <div className="flex items-center gap-3">
                {selectedCombo.image_url && (
                  <img
                    src={selectedCombo.image_url}
                    alt={selectedCombo.name}
                    className="h-11 w-11 rounded-lg object-cover border border-slate-200 shrink-0"
                  />
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-semibold text-slate-900">
                      {selectedCombo.name}
                    </h3>
                    <span
                      className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                        STATUS_STYLES[getComboStatus(selectedCombo)].className
                      }`}
                    >
                      {STATUS_STYLES[getComboStatus(selectedCombo)].label}
                    </span>
                  </div>
                  {selectedCombo.description && (
                    <p className="text-xs text-slate-500 mt-0.5">{selectedCombo.description}</p>
                  )}
                </div>
              </div>
              <Button variant="ghost" size="icon" onClick={() => setSelectedCombo(null)}>
                <X className="h-5 w-5" />
              </Button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              <div className="flex items-center gap-2 text-sm text-slate-600">
                <Calendar className="h-4 w-4 text-slate-400" />
                <span>
                  {selectedCombo.start_date ? selectedCombo.start_date.slice(0, 10) : "Anytime"} →{" "}
                  {selectedCombo.end_date ? selectedCombo.end_date.slice(0, 10) : "No end date"}
                </span>
              </div>

              <div>
                <h4 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">
                  Included Products ({selectedCombo.items.length})
                </h4>
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {selectedCombo.items.map((item, idx) => (
                    <div
                      key={item.id || idx}
                      className="p-3 flex items-center justify-between gap-3 text-sm"
                    >
                      <div>
                        <p className="font-medium text-slate-900">
                          {item.product_name}
                          {item.variant_name ? ` (${item.variant_name})` : ""}
                        </p>
                        <p className="text-xs text-slate-500">
                          Original: ₹{Number(item.original_price).toLocaleString("en-IN")} •{" "}
                          {item.discount_percentage}% off
                        </p>
                      </div>
                      <span className="font-semibold text-emerald-700 shrink-0">
                        ₹{Number(item.offer_price).toLocaleString("en-IN")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200 bg-slate-50 px-6 py-4 flex items-center justify-between">
              <div className="flex items-baseline gap-3">
                <span className="text-sm text-slate-500">Combo Offer:</span>
                <span className="text-lg font-bold text-emerald-700">
                  ₹{selectedCombo.combo_price.toLocaleString("en-IN")}
                </span>
                <span className="text-xs line-through text-slate-400">
                  ₹{selectedCombo.original_total.toLocaleString("en-IN")}
                </span>
                {selectedCombo.original_total > selectedCombo.combo_price && (
                  <span className="text-xs font-medium text-emerald-600">
                    Save ₹
                    {(selectedCombo.original_total - selectedCombo.combo_price).toLocaleString(
                      "en-IN"
                    )}
                  </span>
                )}
              </div>
              <Button variant="outline" onClick={() => setSelectedCombo(null)}>
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      {rejectingCombo && (
        <div
          className="fixed inset-0 !mt-0 z-[100] flex items-center justify-center bg-black/50 p-4"
          onClick={() => setRejectingCombo(null)}
        >
          <form
            onSubmit={handleRejectSubmit}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Reject &ldquo;{rejectingCombo.name}&rdquo;
            </h3>
            <Input
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Enter reason for rejection..."
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setRejectingCombo(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={processingId === rejectingCombo.id}
              >
                Reject Combo
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
