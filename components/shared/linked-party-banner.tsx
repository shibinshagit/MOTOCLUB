"use client"

import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useToast } from "@/hooks/use-toast"
import {
  executeCrossSettle,
  getLinkedPartyBalance,
  type LinkedPartyBalance,
} from "@/app/actions/cross-settle-actions"
import { ArrowLeftRight, Loader2 } from "lucide-react"

interface LinkedPartyBannerProps {
  mode: "customer" | "supplier"
  entityId: number
  userId: number
  deviceId: number
  variant?: "banner" | "button"
  onSettled?: () => void
}

export function LinkedPartyBanner({
  mode,
  entityId,
  userId,
  deviceId,
  variant = "banner",
  onSettled,
}: LinkedPartyBannerProps) {
  const { toast } = useToast()
  const [balance, setBalance] = useState<LinkedPartyBalance | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [amount, setAmount] = useState("")
  const [notes, setNotes] = useState("")
  const [submitting, setSubmitting] = useState(false)

  const loadBalance = useCallback(async () => {
    if (!entityId) return
    const res = await getLinkedPartyBalance(
      mode === "customer" ? { customerId: entityId } : { supplierId: entityId },
    )
    if (res.success && res.data?.linked) {
      setBalance(res.data)
    } else {
      setBalance(null)
    }
  }, [mode, entityId])

  useEffect(() => {
    loadBalance()
  }, [loadBalance])

  if (!balance || !balance.linked) return null
  if (variant === "button" && balance.maxCrossSettle <= 0.01) return null

  const openModal = () => {
    setAmount(balance.maxCrossSettle.toFixed(2))
    setNotes("")
    setModalOpen(true)
  }

  const handleConfirm = async () => {
    if (!balance.customerId || !balance.supplierId) return
    const numAmount = Number(amount)
    if (!numAmount || numAmount <= 0) {
      toast({ title: "Invalid Amount", description: "Enter a valid amount > 0", variant: "destructive" })
      return
    }

    setSubmitting(true)
    const res = await executeCrossSettle({
      customerId: balance.customerId,
      supplierId: balance.supplierId,
      amount: numAmount,
      userId,
      deviceId,
      notes,
    })
    setSubmitting(false)

    if (res.success) {
      toast({ title: "Cross Settled", description: res.message })
      setModalOpen(false)
      await loadBalance()
      onSettled?.()
    } else {
      toast({ title: "Error", description: res.message || "Cross Settle failed", variant: "destructive" })
    }
  }

  const linkedLabel =
    mode === "customer"
      ? `Linked Supplier: ${balance.supplierName}`
      : `Linked Customer: ${balance.customerName}`

  const netLabel =
    Math.abs(balance.netBalance) < 0.01
      ? "Settled (₹0)"
      : balance.netBalance > 0
        ? `Net Receivable: ₹${balance.netBalance.toFixed(2)}`
        : `Net Payable: ₹${Math.abs(balance.netBalance).toFixed(2)}`

  return (
    <>
      {variant === "button" ? (
        <Button
          size="sm"
          onClick={(e) => {
            e.stopPropagation()
            openModal()
          }}
          className="h-7 px-2.5 text-xs bg-blue-600 hover:bg-blue-700 text-white font-medium"
        >
          <ArrowLeftRight className="mr-1 h-3.5 w-3.5" />
          Cross Settle
        </Button>
      ) : (
        <div className="rounded-lg border border-blue-300 bg-blue-50 p-3.5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-900">
                <ArrowLeftRight className="h-3.5 w-3.5 text-blue-700" />
                <span>{linkedLabel}</span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-700">
                <span>Sale: <strong className="text-slate-900">₹{balance.receivable.toFixed(2)}</strong></span>
                <span>Purchase: <strong className="text-slate-900">₹{balance.payable.toFixed(2)}</strong></span>
                <span className="font-semibold text-blue-800">{netLabel}</span>
              </div>
            </div>

            {balance.maxCrossSettle > 0.01 && (
              <Button size="sm" onClick={openModal} className="bg-blue-600 hover:bg-blue-700 text-white font-medium h-8 shadow-sm">
                <ArrowLeftRight className="mr-1.5 h-3.5 w-3.5" />
                Cross Settle (₹{balance.maxCrossSettle.toFixed(2)})
              </Button>
            )}
          </div>
        </div>
      )}

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cross Settle Balance</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="rounded-md bg-muted p-2.5 text-xs space-y-1">
              <div className="flex justify-between">
                <span>Customer Receivable ({balance.customerName}):</span>
                <span className="font-semibold">₹{balance.receivable.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Supplier Payable ({balance.supplierName}):</span>
                <span className="font-semibold">₹{balance.payable.toFixed(2)}</span>
              </div>
              <div className="flex justify-between border-t pt-1 font-semibold text-blue-600">
                <span>Max Cross Settle:</span>
                <span>₹{balance.maxCrossSettle.toFixed(2)}</span>
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor="cross-settle-amount">Amount to Cross Settle (₹)</Label>
              <Input
                id="cross-settle-amount"
                type="number"
                step="0.01"
                min="0.01"
                max={balance.maxCrossSettle}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="cross-settle-notes">Notes (Optional)</Label>
              <Textarea
                id="cross-settle-notes"
                rows={2}
                placeholder="e.g. Adjusting Sale against Purchase"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModalOpen(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button onClick={handleConfirm} disabled={submitting} className="bg-blue-600 hover:bg-blue-700">
              {submitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Settling...
                </>
              ) : (
                "Confirm Cross Settle"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
