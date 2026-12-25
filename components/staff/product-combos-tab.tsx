"use client"

import { useState, useEffect, useCallback } from "react"
import { Layers, Plus, Search, Pencil, Trash2, Calendar, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useToast } from "@/components/ui/use-toast"
import { ComboStatus, ProductCombo, getComboStatus } from "@/lib/combo-utils"
import {
  deleteProductCombo,
  getProductCombos,
  toggleComboStatus,
} from "@/app/actions/combo-actions"
import ComboFormModal from "./combo-form-modal"

const STATUS_STYLES: Record<ComboStatus, { label: string; className: string }> = {
  active: { label: "Active", className: "bg-emerald-100 text-emerald-800" },
  inactive: { label: "Inactive", className: "bg-slate-100 text-slate-700" },
  scheduled: { label: "Scheduled", className: "bg-blue-100 text-blue-800" },
  expired: { label: "Expired", className: "bg-amber-100 text-amber-800" },
}

export default function ProductCombosTab() {
  const { toast } = useToast()
  const [combos, setCombos] = useState<ProductCombo[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<"all" | ComboStatus>("all")
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingCombo, setEditingCombo] = useState<ProductCombo | null>(null)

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
    const matchesStatus = statusFilter === "all" || status === statusFilter
    return matchesSearch && matchesStatus
  })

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
          {(["all", "active", "scheduled", "expired", "inactive"] as const).map((status) => (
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
                  <th className="py-3 px-4">Products</th>
                  <th className="py-3 px-4">Schedule</th>
                  <th className="py-3 px-4">Pricing</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredCombos.map((combo) => {
                  const status = getComboStatus(combo)
                  const badge = STATUS_STYLES[status]
                  const savings = Math.max(0, combo.original_total - combo.combo_price)

                  return (
                    <tr key={combo.id} className="hover:bg-slate-50/60 align-top">
                      <td className="py-3.5 px-4">
                        <div className="flex items-start gap-3">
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
                              <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">
                                {combo.description}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="space-y-1 max-w-xs">
                          {combo.items.map((item, idx) => (
                            <div
                              key={item.id || idx}
                              className="flex items-center justify-between gap-3 text-xs text-slate-700"
                            >
                              <span className="truncate">
                                {item.product_name}
                                {item.variant_name ? ` (${item.variant_name})` : ""}
                              </span>
                              <span className="shrink-0 text-slate-500">
                                {item.discount_percentage}% off → ₹
                                {Number(item.offer_price).toLocaleString("en-IN")}
                              </span>
                            </div>
                          ))}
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
                        <div className="flex items-baseline gap-2">
                          <span className="font-bold text-emerald-700">
                            ₹{combo.combo_price.toLocaleString("en-IN")}
                          </span>
                          <span className="text-xs line-through text-slate-400">
                            ₹{combo.original_total.toLocaleString("en-IN")}
                          </span>
                        </div>
                        {savings > 0 && (
                          <p className="text-[11px] text-emerald-600 font-medium">
                            Save ₹{savings.toLocaleString("en-IN")}
                          </p>
                        )}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2.5">
                          <Switch
                            checked={combo.is_active}
                            onCheckedChange={() => handleToggleActive(combo)}
                            aria-label="Toggle combo active"
                          />
                          <span
                            className={`text-xs font-medium px-2 py-0.5 rounded-full ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-1">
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
        </div>
      )}

      <ComboFormModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSaved={loadCombos}
        editingCombo={editingCombo}
      />
    </div>
  )
}
