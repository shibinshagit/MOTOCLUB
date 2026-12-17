"use client"

import React, { useState, useEffect } from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { FormAlert } from "@/components/ui/form-alert"
import { Loader2, CheckCircle2, RotateCcw } from "lucide-react"
import { refundCustomerAdvance } from "@/app/actions/customer-payment-actions"
import { formatCurrency as formatMoney } from "@/lib/utils"
import { useSelector } from "react-redux"
import { RootState } from "@/store/store"

interface RefundAdvanceModalProps {
  isOpen: boolean
  onClose: () => void
  onSuccess: () => void
  customer: {
    customer_id: number
    customer_name: string
    advance_balance: number
  }
  userId: number
  deviceId: number
}

export default function RefundAdvanceModal({
  isOpen,
  onClose,
  onSuccess,
  customer,
  userId,
  deviceId,
}: RefundAdvanceModalProps) {
  const [refundAmount, setRefundAmount] = useState("")
  const [paymentMethod, setPaymentMethod] = useState("Cash")
  const [notes, setNotes] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [successData, setSuccessData] = useState<{ refundedAmount: number; remainingAdvanceBalance: number } | null>(null)

  const currency = useSelector((state: RootState) => state.device.currency) || "AED"
  const formatCurrency = (amount: number) => formatMoney(amount, currency)

  useEffect(() => {
    if (isOpen) {
      setRefundAmount(customer.advance_balance > 0 ? customer.advance_balance.toFixed(2) : "")
      setNotes("")
      setError(null)
      setSuccessData(null)
    }
  }, [isOpen, customer.advance_balance])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    const amount = Number.parseFloat(refundAmount)
    if (!amount || amount <= 0) {
      setError("Please enter a valid refund amount")
      return
    }
    if (amount > customer.advance_balance + 0.001) {
      setError(`Refund amount cannot exceed Advance Balance of ${formatCurrency(customer.advance_balance)}`)
      return
    }

    setIsLoading(true)
    try {
      const res = await refundCustomerAdvance(
        customer.customer_id,
        amount,
        userId,
        deviceId,
        paymentMethod,
        notes.trim() || undefined,
      )
      if (res.success && res.data) {
        setSuccessData(res.data)
      } else {
        setError(res.message || "Failed to refund Advance Balance")
      }
    } catch {
      setError("An unexpected error occurred while processing refund")
    } finally {
      setIsLoading(false)
    }
  }

  const handleClose = () => {
    if (successData) onSuccess()
    onClose()
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw className="h-5 w-5 text-blue-600" />
            Refund Advance Balance
          </DialogTitle>
          <DialogDescription>
            Return unused Advance Balance to {customer.customer_name}.
          </DialogDescription>
        </DialogHeader>

        {successData ? (
          <div className="space-y-4 py-4 text-center">
            <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" />
            <div>
              <p className="text-base font-semibold text-gray-900">Refund Processed</p>
              <p className="text-sm text-gray-600 mt-1">
                Refunded {formatCurrency(successData.refundedAmount)} to {customer.customer_name}.
              </p>
              <p className="text-xs text-gray-500 mt-1">
                Remaining Advance Balance: {formatCurrency(successData.remainingAdvanceBalance)}
              </p>
            </div>
            <Button onClick={handleClose} className="w-full">
              Done
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {error && <FormAlert type="error" message={error} />}

            <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 flex items-center justify-between">
              <span className="text-xs font-medium text-blue-800">Available Advance Balance</span>
              <span className="text-sm font-bold text-blue-900">{formatCurrency(customer.advance_balance)}</span>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="refund-advance-amount">Refund Amount *</Label>
                {customer.advance_balance > 0 && (
                  <button
                    type="button"
                    onClick={() => setRefundAmount(customer.advance_balance.toFixed(2))}
                    className="text-xs font-medium text-blue-600 hover:underline"
                  >
                    Use Full ({formatCurrency(customer.advance_balance)})
                  </button>
                )}
              </div>
              <Input
                id="refund-advance-amount"
                type="number"
                step="0.01"
                value={refundAmount}
                onChange={(e) => {
                  setRefundAmount(e.target.value)
                  if (error) setError(null)
                }}
                className={
                  Number(refundAmount) > customer.advance_balance + 0.001
                    ? "border-red-500 focus-visible:ring-red-500"
                    : undefined
                }
              />
              {Number(refundAmount) > customer.advance_balance + 0.001 && (
                <p className="text-xs font-medium text-red-600">
                  Refund amount cannot exceed available Advance Balance ({formatCurrency(customer.advance_balance)})
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label>Payment Method</Label>
              <Select value={paymentMethod} onValueChange={setPaymentMethod}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Cash">Cash</SelectItem>
                  <SelectItem value="Card">Card</SelectItem>
                  <SelectItem value="Bank Transfer">Bank Transfer</SelectItem>
                  <SelectItem value="UPI">UPI</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="refund-advance-notes">Notes</Label>
              <Textarea
                id="refund-advance-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional refund notes..."
                rows={2}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={handleClose} disabled={isLoading}>
                Cancel
              </Button>
              <Button type="submit" disabled={isLoading || customer.advance_balance <= 0}>
                {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Confirm Refund
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
