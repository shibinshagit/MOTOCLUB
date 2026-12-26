"use client"

import { useState, useEffect, useMemo } from "react"
import { createPortal } from "react-dom"
import { X, Search, Layers, CheckCircle2, AlertCircle, Loader2, ArrowLeft } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  ComboOrderEvaluatedItem,
  ProductCombo,
  calculateCustomerComboPricing,
} from "@/lib/combo-utils"
import { getApprovedLiveCombos } from "@/app/actions/combo-actions"

export interface SelectedComboOrderItem extends ComboOrderEvaluatedItem {
  combo_id: number
  combo_name: string
  product_name: string
  variant_name?: string | null
  cost_price: number
}

interface SelectComboModalProps {
  isOpen: boolean
  onClose: () => void
  deviceId?: number
  onAddComboItems: (combo: ProductCombo, items: SelectedComboOrderItem[]) => void
}

export default function SelectComboModal({
  isOpen,
  onClose,
  deviceId,
  onAddComboItems,
}: SelectComboModalProps) {
  const [combos, setCombos] = useState<ProductCombo[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [selectedCombo, setSelectedCombo] = useState<ProductCombo | null>(null)
  const [itemSelections, setItemSelections] = useState<
    Record<string, { checked: boolean; quantity: number }>
  >({})

  useEffect(() => {
    if (!isOpen) return
    setSelectedCombo(null)
    setSearchQuery("")
    const load = async () => {
      setIsLoading(true)
      const res = await getApprovedLiveCombos(deviceId)
      if (res.success && res.combos) {
        setCombos(res.combos)
      }
      setIsLoading(false)
    }
    load()
  }, [isOpen, deviceId])

  const handleSelectCombo = (combo: ProductCombo) => {
    setSelectedCombo(combo)
    const initial: Record<string, { checked: boolean; quantity: number }> = {}
    for (const item of combo.items) {
      const key = `${item.product_id}:${item.variant_id ?? "base"}`
      initial[key] = { checked: true, quantity: 1 }
    }
    setItemSelections(initial)
  }

  const pricing = useMemo(() => {
    if (!selectedCombo) return null
    const selectedInputs = selectedCombo.items
      .map((item) => {
        const key = `${item.product_id}:${item.variant_id ?? "base"}`
        const sel = itemSelections[key]
        if (!sel?.checked) return null
        return {
          product_id: item.product_id,
          variant_id: item.variant_id ?? null,
          quantity: Math.max(1, sel.quantity || 1),
        }
      })
      .filter(Boolean) as Array<{ product_id: number; variant_id: number | null; quantity: number }>

    return calculateCustomerComboPricing(selectedCombo.items, selectedInputs)
  }, [selectedCombo, itemSelections])

  if (!isOpen || typeof document === "undefined") return null

  const filteredCombos = combos.filter((c) =>
    !searchQuery.trim()
      ? true
      : c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        c.items.some((i) => i.product_name?.toLowerCase().includes(searchQuery.toLowerCase()))
  )

  const handleConfirm = () => {
    if (!selectedCombo || !pricing || pricing.items.length === 0) return
    const itemMetaMap = new Map(
      selectedCombo.items.map((i) => [`${i.product_id}:${i.variant_id ?? "base"}`, i])
    )
    const result: SelectedComboOrderItem[] = pricing.items.map((evaluated) => {
      const meta = itemMetaMap.get(`${evaluated.product_id}:${evaluated.variant_id ?? "base"}`)
      return {
        ...evaluated,
        combo_id: selectedCombo.id,
        combo_name: selectedCombo.name,
        product_name: meta?.product_name || "Product",
        variant_name: meta?.variant_name || null,
        cost_price: Number(meta?.cost_price) || 0,
      }
    })
    onAddComboItems(selectedCombo, result)
    onClose()
  }

  return createPortal(
    <div
      className="fixed inset-0 !mt-0 z-[100] flex items-center justify-center bg-black/50 p-4 pointer-events-auto"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            {selectedCombo && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                onClick={() => setSelectedCombo(null)}
              >
                <ArrowLeft className="h-4 w-4" />
              </Button>
            )}
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                {selectedCombo ? selectedCombo.name : "Select Product Combo"}
              </h2>
              <p className="text-xs text-slate-500">
                {selectedCombo
                  ? "Customize items and quantities before adding to order"
                  : "Choose an approved active combo"}
              </p>
            </div>
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={onClose}>
            <X className="h-5 w-5" />
          </Button>
        </div>

        {!selectedCombo ? (
          <div className="p-6 overflow-y-auto space-y-4 flex-1">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search combos or products..."
                className="pl-9"
              />
            </div>

            {isLoading ? (
              <div className="py-10 flex items-center justify-center text-slate-500 gap-2 text-sm">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading combos...
              </div>
            ) : filteredCombos.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500">
                No approved active combos available.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {filteredCombos.map((combo) => (
                  <button
                    key={combo.id}
                    type="button"
                    onClick={() => handleSelectCombo(combo)}
                    className="w-full p-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {combo.image_url ? (
                        <img
                          src={combo.image_url}
                          alt={combo.name}
                          className="h-11 w-11 rounded-lg object-cover border border-slate-200 shrink-0"
                        />
                      ) : (
                        <div className="h-11 w-11 rounded-lg bg-slate-100 flex items-center justify-center shrink-0">
                          <Layers className="h-5 w-5 text-slate-500" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 truncate">{combo.name}</p>
                        <p className="text-xs text-slate-500">
                          {combo.items.length} products
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="text-xs line-through text-slate-400 block">
                        ₹{combo.original_total.toLocaleString("en-IN")}
                      </span>
                      <span className="font-bold text-emerald-700">
                        ₹{combo.combo_price.toLocaleString("en-IN")}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="p-6 overflow-y-auto space-y-4 flex-1">
              {pricing && (
                <div
                  className={`rounded-lg border p-3 flex items-center gap-2.5 text-xs font-medium ${
                    pricing.isOfferEligible
                      ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : "bg-amber-50 border-amber-200 text-amber-800"
                  }`}
                >
                  {pricing.isOfferEligible ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span>
                        Combo offer unlocked! ({pricing.selectedCount}/{selectedCombo.items.length}{" "}
                        products selected)
                      </span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
                      <span>
                        Select at least {pricing.minRequired} products to unlock offer prices (
                        {pricing.selectedCount}/{pricing.minRequired} selected). Regular prices
                        apply.
                      </span>
                    </>
                  )}
                </div>
              )}

              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                {selectedCombo.items.map((item) => {
                  const key = `${item.product_id}:${item.variant_id ?? "base"}`
                  const sel = itemSelections[key] || { checked: true, quantity: 1 }
                  const unitPrice = pricing?.isOfferEligible
                    ? item.offer_price
                    : item.original_price

                  return (
                    <div key={key} className="p-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          checked={sel.checked}
                          onChange={(e) =>
                            setItemSelections((prev) => ({
                              ...prev,
                              [key]: { ...sel, checked: e.target.checked },
                            }))
                          }
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 truncate">
                            {item.product_name}
                            {item.variant_name ? ` (${item.variant_name})` : ""}
                          </p>
                          <p className="text-xs text-slate-500">
                            Regular: ₹{Number(item.original_price).toLocaleString("en-IN")} •{" "}
                            Offer: ₹{Number(item.offer_price).toLocaleString("en-IN")}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <Input
                          type="number"
                          min={1}
                          disabled={!sel.checked}
                          value={sel.quantity}
                          onChange={(e) =>
                            setItemSelections((prev) => ({
                              ...prev,
                              [key]: {
                                ...sel,
                                quantity: Math.max(1, Number(e.target.value) || 1),
                              },
                            }))
                          }
                          className="w-16 h-8 text-sm"
                        />
                        <span
                          className={`text-sm font-semibold w-20 text-right ${
                            sel.checked && pricing?.isOfferEligible
                              ? "text-emerald-700"
                              : "text-slate-700"
                          }`}
                        >
                          ₹{(Number(unitPrice) * sel.quantity).toLocaleString("en-IN")}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="border-t border-slate-200 bg-slate-50 px-6 py-4 flex items-center justify-between gap-4">
              {pricing && (
                <div className="flex items-baseline gap-2.5">
                  <span className="text-sm text-slate-500">Total:</span>
                  <span className="text-lg font-bold text-emerald-700">
                    ₹{pricing.totalAmount.toLocaleString("en-IN")}
                  </span>
                  {pricing.totalSavings > 0 && (
                    <span className="text-xs font-medium text-emerald-600">
                      Save ₹{pricing.totalSavings.toLocaleString("en-IN")}
                    </span>
                  )}
                </div>
              )}
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={!pricing || pricing.items.length === 0}
                  onClick={handleConfirm}
                >
                  Add to Order
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}
