"use client"

import { useState, useEffect, useCallback } from "react"
import { Layers, Check, X, Calendar, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useToast } from "@/components/ui/use-toast"
import { ProductCombo } from "@/lib/combo-utils"
import {
  approveProductCombo,
  getPendingComboApprovals,
  rejectProductCombo,
} from "@/app/actions/combo-actions"

export default function ComboApprovalsTab() {
  const { toast } = useToast()
  const [combos, setCombos] = useState<ProductCombo[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [processingId, setProcessingId] = useState<number | null>(null)
  const [rejectingCombo, setRejectingCombo] = useState<ProductCombo | null>(null)
  const [rejectReason, setRejectReason] = useState("")

  const loadPending = useCallback(async () => {
    setIsLoading(true)
    const res = await getPendingComboApprovals()
    if (res.success && res.combos) {
      setCombos(res.combos)
    } else {
      toast({
        title: "Error",
        description: res.error || "Failed to load pending combo approvals",
        variant: "destructive",
      })
    }
    setIsLoading(false)
  }, [toast])

  useEffect(() => {
    loadPending()
  }, [loadPending])

  const handleApprove = async (combo: ProductCombo) => {
    setProcessingId(combo.id)
    const res = await approveProductCombo(combo.id)
    setProcessingId(null)
    if (res.success) {
      toast({ title: "Approved", description: `"${combo.name}" has been approved.` })
      loadPending()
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
        title: "Error",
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
      loadPending()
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
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex items-center gap-3">
        <div className="p-2.5 rounded-lg bg-slate-100 text-slate-700">
          <Layers className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Combo Approvals</h1>
          <p className="text-sm text-slate-500">
            Review and approve or reject pending product combos
          </p>
        </div>
      </div>

      {isLoading ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 flex items-center justify-center text-slate-500 gap-2">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading pending combos...
        </div>
      ) : combos.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-500">
          No pending combos waiting for approval.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {combos.map((combo) => (
            <div
              key={combo.id}
              className="bg-white rounded-xl border border-slate-200 shadow-sm p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="flex items-start gap-3">
                  {combo.image_url && (
                    <img
                      src={combo.image_url}
                      alt={combo.name}
                      className="h-12 w-12 rounded-lg object-cover border border-slate-200 shrink-0"
                    />
                  )}
                  <div>
                    <h3 className="font-semibold text-slate-900">{combo.name}</h3>
                    {combo.description && (
                      <p className="text-xs text-slate-500 mt-0.5">{combo.description}</p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-xs text-slate-500">
                  <Calendar className="h-3.5 w-3.5" />
                  <span>
                    {combo.start_date ? combo.start_date.slice(0, 10) : "Anytime"} →{" "}
                    {combo.end_date ? combo.end_date.slice(0, 10) : "No end date"}
                  </span>
                </div>

                <div className="bg-slate-50 rounded-lg p-3 space-y-1.5">
                  {combo.items.map((item, idx) => (
                    <div
                      key={item.id || idx}
                      className="flex items-center justify-between text-xs text-slate-700"
                    >
                      <span className="truncate pr-2">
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
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                <div>
                  <span className="text-xs line-through text-slate-400 mr-2">
                    ₹{combo.original_total.toLocaleString("en-IN")}
                  </span>
                  <span className="text-base font-bold text-emerald-700">
                    ₹{combo.combo_price.toLocaleString("en-IN")}
                  </span>
                </div>

                <div className="flex items-center gap-2">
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
              </div>
            </div>
          ))}
        </div>
      )}

      {rejectingCombo && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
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
              required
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
