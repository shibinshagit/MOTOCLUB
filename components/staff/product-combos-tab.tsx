"use client"

import { useState, useEffect, useCallback } from "react"
import { Layers, Plus, Search, Pencil, Trash2, Calendar, Loader2, X, Send, RefreshCw, ChevronLeft, ChevronRight } from "lucide-react"
import { TableRowsInput } from "@/components/ui/table-rows-input"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useToast } from "@/components/ui/use-toast"
import { ComboApprovalStatus, ComboStatus, ProductCombo, getComboStatus } from "@/lib/combo-utils"
import {
  deleteProductCombo,
  getProductCombos,
  requestComboApproval,
  toggleComboStatus,
} from "@/app/actions/combo-actions"
import ComboFormModal from "./combo-form-modal"
import StaffViewProductModal from "./staff-view-product-modal"
import { getProductById } from "@/app/actions/product-actions"

const STATUS_STYLES: Record<ComboStatus, { label: string; className: string }> = {
  active: { label: "Active", className: "bg-emerald-100 text-emerald-800" },
  inactive: { label: "Inactive", className: "bg-slate-100 text-slate-700" },
  scheduled: { label: "Scheduled", className: "bg-blue-100 text-blue-800" },
  expired: { label: "Expired", className: "bg-amber-100 text-amber-800" },
}

const APPROVAL_STYLES: Record<ComboApprovalStatus, { label: string; className: string }> = {
  draft: { label: "Draft", className: "bg-slate-100 text-slate-700" },
  pending: { label: "Pending", className: "bg-amber-100 text-amber-800" },
  approved: { label: "Approved", className: "bg-emerald-100 text-emerald-800" },
  rejected: { label: "Rejected", className: "bg-red-100 text-red-800" },
}

export default function ProductCombosTab() {
  const { toast } = useToast()
  const [combos, setCombos] = useState<ProductCombo[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<
    "all" | ComboStatus | "approved" | "rejected"
  >("all")
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingCombo, setEditingCombo] = useState<ProductCombo | null>(null)
  const [selectedCombo, setSelectedCombo] = useState<ProductCombo | null>(null)
  const [viewingProduct, setViewingProduct] = useState<any | null>(null)
  const [isLoadingProduct, setIsLoadingProduct] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const [itemsPerPage, setItemsPerPage] = useState(10)

  const loadCombos = useCallback(async () => {
    setIsLoading(true)
    const res = await getProductCombos()
    if (res.success && res.combos) {
      setCombos(res.combos)
    } else {
      toast({
        title: "Error",
        description: res.error || "Failed to load product combos",
        variant: "destructive",
      })
    }
    setIsLoading(false)
  }, [toast])

  useEffect(() => {
    loadCombos()
  }, [loadCombos])

  const handleToggleActive = async (combo: ProductCombo) => {
    const nextActive = !combo.is_active
    setCombos((prev) =>
      prev.map((c) => (c.id === combo.id ? { ...c, is_active: nextActive } : c))
    )
    const res = await toggleComboStatus(combo.id, nextActive)
    if (!res.success) {
      setCombos((prev) =>
        prev.map((c) => (c.id === combo.id ? { ...c, is_active: combo.is_active } : c))
      )
      toast({
        title: "Error",
        description: res.error || "Failed to update status",
        variant: "destructive",
      })
    }
  }

  const handleDelete = async (combo: ProductCombo) => {
    if (!confirm(`Delete combo "${combo.name}"?`)) return
    const res = await deleteProductCombo(combo.id)
    if (res.success) {
      toast({ title: "Deleted", description: `"${combo.name}" has been deleted.` })
      loadCombos()
    } else {
      toast({
        title: "Error",
        description: res.error || "Failed to delete combo",
        variant: "destructive",
      })
    }
  }

  const filteredCombos = combos.filter((combo) => {
    const matchesSearch =
      !searchQuery.trim() ||
      combo.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      combo.items.some((i) => i.product_name?.toLowerCase().includes(searchQuery.toLowerCase()))
    const status = getComboStatus(combo)
    const matchesStatus =
      statusFilter === "all" ||
      (statusFilter === "approved" || statusFilter === "rejected"
        ? combo.approval_status === statusFilter
        : status === statusFilter)
    return matchesSearch && matchesStatus
  })

  const totalPages = Math.max(1, Math.ceil(filteredCombos.length / itemsPerPage))
  const safePage = Math.min(currentPage, totalPages)
  const startIndex = (safePage - 1) * itemsPerPage
  const paginatedCombos = filteredCombos.slice(startIndex, startIndex + itemsPerPage)

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, statusFilter])

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-slate-100 text-slate-700">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Product Combos</h2>
            <p className="text-sm text-slate-500">
              Create percentage-based product & variant combo offers
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={loadCombos}
            disabled={isLoading}
          >
            <RefreshCw className={`h-4 w-4 mr-2 ${isLoading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button
            onClick={() => {
              setEditingCombo(null)
              setIsModalOpen(true)
            }}
          >
            <Plus className="h-4 w-4 mr-2" />
            Create Combo
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search combos or products..."
            className="pl-9"
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            ["all", "approved", "rejected", "active", "scheduled", "expired", "inactive"] as const
          ).map((status) => (
            <Button
              key={status}
              size="sm"
              variant={statusFilter === status ? "secondary" : "ghost"}
              onClick={() => setStatusFilter(status)}
              className="capitalize"
            >
              {status}
            </Button>
          ))}
        </div>
      </div>

      {/* List */}
      {isLoading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 flex items-center justify-center text-slate-500 gap-2">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading product combos...
        </div>
      ) : filteredCombos.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-500">
          No product combos found. Click <strong>Create Combo</strong> to add one.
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
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {paginatedCombos.map((combo) => {
                  const status = getComboStatus(combo)
                  const badge = STATUS_STYLES[status]
                  const approvalBadge = APPROVAL_STYLES[combo.approval_status || "draft"]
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
                          {combo.start_date || combo.end_date ? (
                            <span>
                              {combo.start_date ? combo.start_date.slice(0, 10) : "Anytime"} →{" "}
                              {combo.end_date ? combo.end_date.slice(0, 10) : "No end date"}
                            </span>
                          ) : (
                            <span>Always active</span>
                          )}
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
                        className="py-3.5 px-4 whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex flex-col items-start gap-1.5">
                          <div className="flex items-center gap-2.5">
                            <Switch
                              checked={combo.is_active}
                              disabled={combo.approval_status !== "approved"}
                              onCheckedChange={() => handleToggleActive(combo)}
                              aria-label="Toggle combo active"
                            />
                            <span
                              className={`text-xs font-medium px-2 py-0.5 rounded-full ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </div>
                          <span
                            className={`text-xs font-medium px-2 py-0.5 rounded-full ${approvalBadge.className}`}
                          >
                            {approvalBadge.label}
                          </span>
                        </div>
                      </td>

                      <td
                        className="py-3.5 px-4 whitespace-nowrap text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          {(combo.approval_status === "draft" ||
                            combo.approval_status === "rejected" ||
                            !combo.approval_status) && (
                            <Button
                              size="sm"
                              variant="ghost"
                              title="Request Approval"
                              aria-label="Request Approval"
                              onClick={async () => {
                                const res = await requestComboApproval(combo.id)
                                if (res.success) {
                                  toast({
                                    title: "Requested",
                                    description: `"${combo.name}" sent for admin approval.`,
                                  })
                                  loadCombos()
                                } else {
                                  toast({
                                    title: "Error",
                                    description: res.error || "Failed to request approval",
                                    variant: "destructive",
                                  })
                                }
                              }}
                            >
                              <Send className="h-4 w-4 text-blue-600" />
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setEditingCombo(combo)
                              setIsModalOpen(true)
                            }}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-red-500 hover:text-red-700 hover:bg-red-50"
                            onClick={() => handleDelete(combo)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {filteredCombos.length > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between px-4 py-3 border-t border-slate-200 bg-slate-50 gap-4">
              <div className="text-xs text-slate-500">
                Showing <span className="font-medium text-slate-700">{startIndex + 1}</span> to{" "}
                <span className="font-medium text-slate-700">
                  {Math.min(startIndex + itemsPerPage, filteredCombos.length)}
                </span>{" "}
                of <span className="font-medium text-slate-700">{filteredCombos.length}</span> results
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

      <ComboFormModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSaved={loadCombos}
        editingCombo={editingCombo}
      />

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
                    <span
                      className={`text-xs font-medium px-2 py-0.5 rounded-full ${
                        APPROVAL_STYLES[selectedCombo.approval_status || "pending"].className
                      }`}
                    >
                      {APPROVAL_STYLES[selectedCombo.approval_status || "pending"].label}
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
              {selectedCombo.approval_status === "rejected" && selectedCombo.rejection_reason && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  <span className="font-semibold">Rejection Reason: </span>
                  {selectedCombo.rejection_reason}
                </div>
              )}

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
                    <button
                      key={item.id || idx}
                      type="button"
                      onClick={async () => {
                        setIsLoadingProduct(true)
                        try {
                          const res = await getProductById(item.product_id)
                          if (res?.success && res.data) {
                            setViewingProduct(res.data)
                          } else {
                            toast({
                              title: "Error",
                              description: res?.message || "Failed to load product details",
                              variant: "destructive",
                            })
                          }
                        } finally {
                          setIsLoadingProduct(false)
                        }
                      }}
                      className="w-full p-3 flex items-center justify-between gap-3 text-sm text-left hover:bg-slate-50 transition-colors cursor-pointer"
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
                    </button>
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

      <StaffViewProductModal
        isOpen={Boolean(viewingProduct)}
        onClose={() => setViewingProduct(null)}
        product={viewingProduct}
        isMediaManager={true}
      />

      {isLoadingProduct && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/20">
          <div className="bg-white rounded-lg px-4 py-3 shadow-lg flex items-center gap-2 text-sm text-slate-700">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading product details...
          </div>
        </div>
      )}
    </div>
  )
}
