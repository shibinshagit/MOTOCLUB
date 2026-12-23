"use client"

import React, { useState, useEffect, type ReactNode } from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Edit, Loader2, Package, Printer, Trash2, RotateCcw, Ban } from "lucide-react"
import { useToast } from "@/components/ui/use-toast"
import { notifyError, notifySuccess } from "@/lib/notifications"
import {
  NESTED_DIALOG_CONTENT_ATTR,
  preventDismissWhenNestedOpen,
  shouldIgnoreParentDialogClose,
} from "@/lib/nested-dialog"
import { useConfirm } from "@/hooks/use-confirm"
import { FormAlert } from "@/components/ui/form-alert"
import { format } from "date-fns"
import { useSelector, useDispatch } from "react-redux"
import { selectDeviceCurrency, selectDeviceId } from "@/store/slices/deviceSlice"
import { setNeedsRefresh } from "@/store/slices/productSlice"
import { printPurchaseReceipt } from "@/lib/receipt-utils"
import { getPurchaseDetails, markPurchaseDelivered, cancelPurchase } from "@/app/actions/purchase-actions"
import { getProductById } from "@/app/actions/product-actions"
import { ProductDetailSlider } from "@/components/products/product-detail-slider"
import ReturnPurchaseModal from "@/components/purchases/return-purchase-modal"
import { getCurrencySymbol } from "@/lib/currency-utils"
import { cn } from "@/lib/utils"

interface ViewPurchaseModalProps {
  isOpen: boolean
  onClose: () => void
  purchaseId: number | null
  currency?: string
  onEdit?: (purchaseData: any) => void
  onDelete?: (purchaseId: number) => void
  onDelivered?: () => void
}

function PaymentStatusBadge({ status }: { status: string }) {
  const normalized = status === "Partial" ? "Credit" : status
  const styles: Record<string, string> = {
    Paid: "bg-emerald-50 text-emerald-700 border-emerald-200",
    Credit: "bg-amber-50 text-amber-700 border-amber-200",
    Cancelled: "bg-rose-50 text-rose-700 border-rose-200",
  }

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
        styles[normalized] || "border-border bg-muted text-muted-foreground"
      }`}
    >
      {normalized}
    </span>
  )
}

function DeliveryStatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    Delivered: "bg-emerald-50 text-emerald-700 border-emerald-200",
    Pending: "bg-amber-50 text-amber-700 border-amber-200",
    Ordered: "bg-blue-50 text-blue-700 border-blue-200",
    Cancelled: "bg-rose-50 text-rose-700 border-rose-200",
    "Fully Returned": "bg-rose-50 text-rose-700 border-rose-200",
    "Partially Returned": "bg-amber-50 text-amber-700 border-amber-200",
  }

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
        styles[status] || "border-border bg-muted text-muted-foreground"
      }`}
    >
      {status || "Delivered"}
    </span>
  )
}

function PurchaseTypeBadge({ type }: { type?: string }) {
  const isDropship = (type || "").toLowerCase() === "dropship"
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold",
        isDropship
          ? "bg-purple-50 text-purple-700 border-purple-200"
          : "bg-blue-50 text-blue-700 border-blue-200"
      )}
    >
      {isDropship ? "Dropship" : "Stock"}
    </span>
  )
}

function InfoCell({ label, value, className = "" }: { label: string; value: ReactNode; className?: string }) {
  return (
    <div className={`border-b border-slate-200 px-4 py-3 ${className}`}>
      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <div className="mt-1 text-sm font-medium text-slate-800">{value}</div>
    </div>
  )
}

function SummaryCard({
  label,
  value,
  tone,
}: {
  label: string
  value: string
  tone: "violet" | "emerald" | "amber" | "blue" | "slate"
}) {
  const tones = {
    violet: "border-violet-100 bg-violet-50 text-violet-700",
    emerald: "border-emerald-100 bg-emerald-50 text-emerald-700",
    amber: "border-amber-100 bg-amber-50 text-amber-700",
    blue: "border-blue-100 bg-blue-50 text-blue-700",
    slate: "border-border bg-muted/40 text-foreground",
  }

  return (
    <div className={`rounded-lg border px-3 py-2 ${tones[tone]}`}>
      <p className="text-[11px] font-medium uppercase tracking-wide opacity-80">{label}</p>
      <p className="text-sm font-bold">{value}</p>
    </div>
  )
}

export default function ViewPurchaseModal({
  isOpen,
  onClose,
  purchaseId,
  currency,
  onEdit,
  onDelete,
  onDelivered,
}: ViewPurchaseModalProps) {
  const [purchaseData, setPurchaseData] = useState<any>(null)
  const [purchaseItems, setPurchaseItems] = useState<any[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [detailProduct, setDetailProduct] = useState<any>(null)
  const [isItemLoading, setIsItemLoading] = useState(false)
  const [isDelivering, setIsDelivering] = useState(false)
  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const dispatch = useDispatch()

  const handleReturn = () => {
    if (!purchaseData || !purchaseId) return

    if (purchaseData.status === "Cancelled" || purchaseData.purchase_status === "Cancelled") {
      notifyError(toast, "Cannot return items for a cancelled purchase", "Cannot Return Purchase")
      return
    }

    const hasReturnableItems = purchaseItems.some(
      (item: any) => (Number(item.quantity) || 0) - (Number(item.returned_quantity) || 0) > 0
    )

    if (!hasReturnableItems) {
      notifyError(toast, "All items in this purchase have already been fully returned", "No Returnable Items")
      return
    }

    setIsReturnModalOpen(true)
  }

  const { toast } = useToast()
  const { confirm, ConfirmDialog } = useConfirm()

  const closeDetailProduct = () => setDetailProduct(null)

  const rawDeviceCurrency = useSelector(selectDeviceCurrency) || currency || "INR"
  const deviceCurrency = getCurrencySymbol(rawDeviceCurrency)
  const deviceId = useSelector(selectDeviceId)

  const formatCurrency = (amount: number | string) => {
    const numAmount = typeof amount === "string" ? Number.parseFloat(amount) : amount
    if (isNaN(numAmount)) return `${deviceCurrency} 0.00`
    return `${deviceCurrency} ${numAmount.toFixed(2)}`
  }

  useEffect(() => {
    if (!isOpen) {
      setIsDelivering(false)
    }
  }, [isOpen])

  useEffect(() => {
    const fetchPurchaseData = async () => {
      if (!isOpen || !purchaseId) {
        setPurchaseData(null)
        setPurchaseItems([])
        setError(null)
        setDetailProduct(null)
        return
      }

      try {
        setIsLoading(true)
        setError(null)

        const result = await getPurchaseDetails(purchaseId)

        if (result.success && result.data) {
          setPurchaseData(result.data.purchase)
          setPurchaseItems(result.data.items || [])
        } else {
          setError(result.message || "Failed to load purchase details")
        }
      } catch {
        setError("An error occurred while loading purchase details")
      } finally {
        setIsLoading(false)
      }
    }

    fetchPurchaseData()
  }, [isOpen, purchaseId])

  const calculateTotals = () => {
    if (!purchaseData) return { subtotal: 0, taxTotal: 0, total: 0, grandTotal: 0, paid: 0, remaining: 0, courierCharge: 0, discount: 0 }

    let subtotal = 0
    let taxTotal = 0
    if (purchaseItems.length > 0) {
      subtotal = purchaseItems.reduce((sum: number, item: any) => {
        const qty = Number(item.quantity) || 0
        const prc = Number(item.price) || 0
        return sum + (qty * prc)
      }, 0)

      taxTotal = purchaseItems.reduce((sum: number, item: any) => {
        const taxAmt = Number(item.tax_amount)
        if (!isNaN(taxAmt) && taxAmt > 0) return sum + taxAmt
        const qty = Number(item.quantity) || 0
        const prc = Number(item.price) || 0
        const taxPct = Number(item.tax_percentage) || 0
        return sum + (qty * prc * (taxPct / 100))
      }, 0)
    }

    let courierCharge = Number(purchaseData.courier_charge) || 0
    let discount = Number(purchaseData.discount) || 0
    const parsedTotal = Number.parseFloat(purchaseData.total_amount)
    const total = !isNaN(parsedTotal) && parsedTotal > 0 ? parsedTotal : (subtotal + taxTotal + courierCharge - discount)
    const grandTotal = total

    const status = purchaseData.status === "Partial" ? "Credit" : purchaseData.status
    const recordedPaid = Number.parseFloat(purchaseData.received_amount)
    const courierPaid = Number(purchaseData.courier_paid) || 0
    let paid = 0
    if (status === "Credit") {
      const supplierPaid = !isNaN(recordedPaid) ? recordedPaid : 0
      paid = Math.min(total, supplierPaid + courierPaid)
    } else if (status === "Paid") {
      if (!isNaN(recordedPaid) && recordedPaid > 0) {
        paid = recordedPaid < total ? Math.min(total, recordedPaid + courierPaid) : recordedPaid
      } else {
        paid = Math.min(total, Math.max(0, total - courierCharge) + courierPaid)
      }
    } else if (status === "Cancelled") {
      paid = 0
    }
    const remaining = status === "Cancelled" ? 0 : Math.max(0, total - paid)

    return { subtotal, taxTotal, total, grandTotal, paid, remaining, courierCharge, discount }
  }

  const { subtotal, taxTotal, total, grandTotal, paid, remaining, courierCharge, discount } = calculateTotals()

  const getDisplayValue = (value: any, fallback = "—") => {
    if (value === null || value === undefined || value === "") return fallback
    return value
  }

  const handleEdit = () => {
    if (onEdit && purchaseData) {
      onEdit(purchaseData)
    }
  }

  const handleCancel = async () => {
    if (!purchaseId || !deviceId || isCancelling) return
    const shouldCancel = await confirm(
      "Are you sure you want to cancel this purchase? This will reverse any added stock and remove its payment from accounts."
    )
    if (!shouldCancel) return

    try {
      setIsCancelling(true)
      const res = await cancelPurchase(purchaseId, deviceId, purchaseData?.created_by || deviceId)
      if (res.success) {
        notifySuccess(toast, res.message || "Purchase cancelled successfully")
        dispatch(setNeedsRefresh(true))
        if (onDelivered) onDelivered()
        onClose()
      } else {
        notifyError(toast, res.message || "Failed to cancel purchase")
      }
    } catch (err: any) {
      notifyError(toast, err.message || "An error occurred while cancelling the purchase")
    } finally {
      setIsCancelling(false)
    }
  }

  const handleDelete = async () => {
    if (onDelete && purchaseId) {
      const shouldDelete = await confirm("Are you sure you want to delete this purchase? This action cannot be undone.")
      if (!shouldDelete) return
      onDelete(purchaseId)
      onClose()
    }
  }

  const handlePrint = () => {
    if (purchaseData && purchaseItems.length > 0) {
      const pDataWithCourier = {
        ...purchaseData,
        courier_charge: courierCharge,
      }
      printPurchaseReceipt(pDataWithCourier, purchaseItems, deviceCurrency)
    } else {
      notifyError(toast, "Cannot print receipt - purchase data not loaded")
    }
  }

  const handleMarkDelivered = async () => {
    if (!purchaseId || !deviceId || isDelivering) return
    console.log("[receive purchase] clicked", { purchaseId, deviceId })
    
    const confirmed = window.confirm(
      "Receive purchase?\n\nThis will create inventory batches, increase stock, update variant stock, and make these products available for sale."
    )
    if (!confirmed) return

    await confirmMarkDelivered()
  }

  const confirmMarkDelivered = async () => {
    if (!purchaseId || !deviceId || isDelivering) return
    console.log("[receive purchase] dialog confirmed")

    setIsDelivering(true)
    try {
      console.log("[receive purchase] calling API")
      const result = await markPurchaseDelivered(purchaseId, deviceId)
      console.log("[receive purchase] API response", result)
      if (!result.success) {
        notifyError(toast, result.message || "Unable to receive purchase")
        console.log("[receive purchase] delivery failed")
        return
      }
      console.log("[receive purchase] delivery successful")
      setPurchaseData((current: any) =>
        current ? { ...current, purchase_status: "Delivered" } : current,
      )
      notifySuccess(toast, result.message || "Purchase marked as delivered")
      setIsDelivering(false)
      onDelivered?.()
      console.log("[receive purchase] closing purchase details dialog")
      onClose()
      console.log("[receive purchase] dialogs closed, refresh triggered")
    } catch (error) {
      console.error("[receive purchase] client request failed", error)
      notifyError(toast, "Unable to receive purchase")
    } finally {
      console.log("[receive purchase] delivery request finished")
      setIsDelivering(false)
    }
  }

  const handlePurchaseDialogOpenChange = (open: boolean) => {
    if (open) return
    if (shouldIgnoreParentDialogClose(false, isDelivering)) return
    onClose()
  }

  const guardPurchaseDialogDismiss = (event: Event) => {
    preventDismissWhenNestedOpen(event, false, isDelivering)
  }

  const handleItemRowClick = async (item: any) => {
    if (!item.product_id) {
      notifyError(toast, "Product details are not available for this line item")
      return
    }

    try {
      setIsItemLoading(true)
      const result = await getProductById(item.product_id, deviceId || undefined)
      if (result.success && result.data) {
        setDetailProduct(result.data)
      } else {
        notifyError(toast, result.message || "Failed to load product details")
      }
    } catch {
      notifyError(toast, "An error occurred while loading product details")
    } finally {
      setIsItemLoading(false)
    }
  }

  const formatPurchaseDate = (dateValue: string | null | undefined) => {
    if (!dateValue) return "—"
    try {
      return format(new Date(dateValue), "dd-MM-yyyy")
    } catch {
      return "Invalid date"
    }
  }

  const PurchaseDetailsSkeleton = () => (
    <div className="space-y-3 p-4">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {[...Array(4)].map((_, i) => (
          <Skeleton key={i} className="h-14 rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-40 rounded-xl" />
      <Skeleton className="h-56 rounded-xl" />
    </div>
  )

  const paymentStatus = purchaseData?.status === "Partial" ? "Credit" : purchaseData?.status || "Credit"

  return (
    <>
      <Dialog open={isOpen} onOpenChange={handlePurchaseDialogOpenChange}>
        <DialogContent
          {...{ [NESTED_DIALOG_CONTENT_ATTR]: "true" }}
          onPointerDownOutside={guardPurchaseDialogDismiss}
          onInteractOutside={guardPurchaseDialogDismiss}
          onEscapeKeyDown={guardPurchaseDialogDismiss}
          overlayClassName="z-[99] duration-0 data-[state=open]:animate-none data-[state=closed]:animate-none"
          className="z-[100] w-[95vw] max-w-[95vw] sm:max-w-5xl gap-0 overflow-hidden border-slate-200 p-0 duration-0 data-[state=open]:animate-none data-[state=closed]:animate-none [&>button]:top-3 [&>button]:right-3"
        >
          <DialogHeader className="space-y-0 border-b border-slate-200 bg-[#F1F4F9] px-4 py-3 text-left">
            <DialogTitle className="sr-only">
              Purchase {purchaseId ? `#${purchaseId}` : "details"}
            </DialogTitle>
            <div className="flex flex-wrap items-center gap-2 pr-10">
              <Button
                variant="outline"
                size="sm"
                onClick={handleEdit}
                disabled={isLoading || !purchaseData || purchaseData.status === "Cancelled" || purchaseData.purchase_status === "Cancelled"}
                className="h-8 border-slate-200 bg-white px-3 text-xs"
              >
                <Edit className="mr-1.5 h-3.5 w-3.5" />
                Edit
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handlePrint}
                disabled={isLoading || !purchaseData || !purchaseItems.length}
                className="h-8 border-slate-200 bg-white px-3 text-xs"
              >
                <Printer className="mr-1.5 h-3.5 w-3.5" />
                Print
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleReturn}
                disabled={isLoading || !purchaseData || purchaseData.purchase_status === "Fully Returned" || purchaseData.status === "Cancelled" || purchaseData.purchase_status === "Cancelled"}
                className="h-8 border-slate-200 bg-white px-3 text-xs"
              >
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                Return
              </Button>
              {purchaseData?.status !== "Cancelled" && purchaseData?.purchase_status !== "Cancelled" && purchaseData?.purchase_status !== "Fully Returned" && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleCancel}
                  disabled={isLoading || isCancelling || !purchaseData}
                  className="h-8 border-amber-200 bg-white px-3 text-xs text-amber-700 hover:bg-amber-50"
                >
                  {isCancelling ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Ban className="mr-1.5 h-3.5 w-3.5" />}
                  Cancel
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={handleDelete}
                disabled={isLoading}
                className="h-8 border-rose-200 bg-white px-3 text-xs text-rose-700 hover:bg-rose-50"
              >
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                Delete
              </Button>
              {purchaseData?.purchase_status === "Ordered" && purchaseData?.status !== "Cancelled" && (
                <Button
                  size="sm"
                  onClick={handleMarkDelivered}
                  disabled={isLoading || isDelivering || !deviceId}
                  className="h-8 bg-emerald-600 px-3 text-xs text-white hover:bg-emerald-700"
                >
                  {isDelivering ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Package className="mr-1.5 h-3.5 w-3.5" />}
                  Mark as Delivered
                </Button>
              )}
            </div>
          </DialogHeader>

          <div className="relative min-h-0 max-h-[calc(90vh-5.5rem)] overflow-hidden">
          {isLoading ? (
            <PurchaseDetailsSkeleton />
          ) : error ? (
            <div className="space-y-4 p-4">
              <FormAlert type="error" message={error} />
              <div className="flex justify-end">
                <Button onClick={onClose} variant="outline" size="sm">
                  Close
                </Button>
              </div>
            </div>
          ) : !purchaseData ? (
            <div className="space-y-4 p-8 text-center">
              <p className="text-sm text-muted-foreground">Purchase not found</p>
              <Button onClick={onClose} variant="outline" size="sm">
                Close
              </Button>
            </div>
          ) : (
            <div className="h-full space-y-3 overflow-y-auto p-4">
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <SummaryCard label="Total" value={formatCurrency(total)} tone="violet" />
                <SummaryCard label="Paid" value={formatCurrency(paid)} tone="emerald" />
                <SummaryCard
                  label="Balance"
                  value={remaining > 0 ? formatCurrency(remaining) : "—"}
                  tone="amber"
                />
                <SummaryCard
                  label="Delivery"
                  value={purchaseData.purchase_status || "Delivered"}
                  tone="blue"
                />
              </div>

              <div className="overflow-hidden rounded-xl border border-slate-200 bg-card">
                <div className="border-b border-slate-200 bg-[#F1F4F9] px-4 py-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Purchase information
                  </h3>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
                  <InfoCell label="Purchase #" value={`#${purchaseData.id}`} />
                  <InfoCell label="Purchase Type" value={<PurchaseTypeBadge type={purchaseData.purchase_type} />} />
                  <InfoCell label="Date" value={formatPurchaseDate(purchaseData.purchase_date)} />
                  <InfoCell label="Payment" value={<PaymentStatusBadge status={paymentStatus} />} />
                  <InfoCell
                    label="Delivery"
                    value={<DeliveryStatusBadge status={purchaseData.purchase_status || "Delivered"} />}
                  />
                  <InfoCell label="Supplier" value={getDisplayValue(purchaseData.supplier)} />
                  <InfoCell label="Method" value={getDisplayValue(purchaseData.payment_method, "Cash")} />
                  <InfoCell label="Created" value={formatPurchaseDate(purchaseData.created_at)} />
                  <InfoCell label="Updated" value={formatPurchaseDate(purchaseData.updated_at)} />
                </div>
              </div>

              {Array.isArray(purchaseData.payments) && purchaseData.payments.length > 0 ? (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-card">
                  <div className="border-b border-slate-200 bg-[#F1F4F9] px-4 py-2 flex justify-between items-center">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">Payment Breakdown</h3>
                    <span className="text-xs text-slate-500 font-medium">{purchaseData.payments.length} payment method{purchaseData.payments.length > 1 ? "s" : ""}</span>
                  </div>
                  <div className="p-3 divide-y divide-slate-100">
                    {purchaseData.payments.map((p: any, idx: number) => (
                      <div key={idx} className="flex justify-between items-center py-1.5 text-xs">
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-slate-800">{p.paymentMethod}</span>
                            {p.referenceNumber ? <span className="text-slate-400 font-mono text-[11px]">(Ref: {p.referenceNumber})</span> : null}
                            {p.notes ? <span className="text-slate-400 italic text-[11px]">- {p.notes}</span> : null}
                          </div>
                          {(p.transactionDate || p.createdAt) ? (
                            <span className="text-[11px] text-slate-400">
                              {new Date(p.transactionDate || p.createdAt).toLocaleString("en-IN", {
                                day: "2-digit",
                                month: "2-digit",
                                year: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                                hour12: true,
                              })}
                            </span>
                          ) : null}
                        </div>
                        <span className="font-semibold text-slate-900">{formatCurrency(p.amount)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="overflow-hidden rounded-xl border border-slate-200 bg-card">
                <div className="flex items-center justify-between border-b border-slate-200 bg-[#F1F4F9] px-4 py-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">Line items</h3>
                  <span className="text-xs text-slate-500">
                    {purchaseItems.length} item{purchaseItems.length === 1 ? "" : "s"} · click row for details
                  </span>
                </div>

                {purchaseItems.length === 0 ? (
                  <div className="px-4 py-10 text-center text-sm text-muted-foreground">
                    No line items available · Total {formatCurrency(total)}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full border-separate border-spacing-0 text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 bg-[#F1F4F9] text-xs font-semibold uppercase tracking-wide text-slate-600">
                          <th className="whitespace-nowrap px-4 py-2.5 text-left">#</th>
                          <th className="whitespace-nowrap px-4 py-2.5 text-left">Product</th>
                          <th className="whitespace-nowrap px-4 py-2.5 text-left">Variant/Batch</th>
                          <th className="whitespace-nowrap px-4 py-2.5 text-center">Qty</th>
                          <th className="whitespace-nowrap px-4 py-2.5 text-right">Unit price</th>
                          <th className="whitespace-nowrap px-4 py-2.5 text-right">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {purchaseItems.map((item: any, index: number) => {
                          const lineTotal =
                            Number(item.line_total) ||
                            ((Number.parseFloat(item.price) || 0) * (Number.parseInt(item.quantity) || 0))

                          return (
                            <React.Fragment key={item.id ?? index}>
                            <tr
                              onClick={() => handleItemRowClick(item)}
                              className={`cursor-pointer border-b border-slate-200 transition-colors hover:bg-violet-50/50 ${
                                index % 2 === 0 ? "bg-white" : "bg-slate-50/60"
                              } ${isItemLoading ? "pointer-events-none opacity-70" : ""}`}
                            >
                              <td className="whitespace-nowrap px-4 py-2.5 text-xs text-muted-foreground">
                                {index + 1}
                              </td>
                              <td className="max-w-[240px] px-4 py-2.5">
                                <div className="flex items-start gap-2">
                                  <Package className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <p className="truncate font-medium text-slate-800">
                                        {getDisplayValue(item.product_name)}
                                      </p>
                                      {Number(item.returned_quantity || 0) > 0 && (
                                        <span className="inline-flex shrink-0 items-center rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 border border-rose-200">
                                          {Number(item.returned_quantity) >= Number(item.quantity || 0)
                                            ? "Returned"
                                            : `Returned (${item.returned_quantity})`}
                                        </span>
                                      )}
                                    </div>
                                    {item.category ? (
                                      <p className="text-[11px] text-slate-500">{item.category}</p>
                                    ) : null}
                                  </div>
                                </div>
                              </td>
                              <td className="whitespace-nowrap px-4 py-2.5 text-left">
                                <div className="text-xs font-medium text-slate-700">
                                  {item.variant_name ? (
                                    item.batch_no || item.batch_number ? `${item.variant_name} | ${item.batch_no || item.batch_number}` : item.variant_name
                                  ) : (
                                    "—"
                                  )}
                                </div>
                              </td>
                              <td className="whitespace-nowrap px-4 py-2.5 text-center text-slate-800">
                                {getDisplayValue(item.quantity, "0")}
                              </td>
                              <td className="whitespace-nowrap px-4 py-2.5 text-right text-slate-800">
                                {formatCurrency(item.price || 0)}
                              </td>
                              <td className="whitespace-nowrap px-4 py-2.5 text-right font-medium text-slate-800">
                                {formatCurrency(lineTotal)}
                              </td>
                            </tr>
                            {(Number(item.courier_charge) > 0 || Number(item.discount) > 0 || Number(item.tax_amount) > 0) && (
                              <tr className="bg-purple-50/40 text-purple-900 text-xs">
                                <td className="px-4 py-1 text-muted-foreground"></td>
                                <td colSpan={5} className="px-4 py-1">
                                  <div className="flex flex-wrap gap-4 items-center">
                                    <span>Base Subtotal: {formatCurrency((Number(item.quantity) || 0) * (Number(item.price) || 0))}</span>
                                    {Number(item.tax_amount) > 0 && (
                                      <span>Tax: +{formatCurrency(Number(item.tax_amount))}</span>
                                    )}
                                    {Number(item.courier_charge) > 0 && (
                                      <span>Courier: +{formatCurrency(Number(item.courier_charge))}</span>
                                    )}
                                    {Number(item.discount) > 0 && (
                                      <span>Discount: -{formatCurrency(Number(item.discount))}</span>
                                    )}
                                    <span className="font-semibold">
                                      Unit Cost: {formatCurrency(Number(item.unit_cost) || (Number(item.quantity) > 0 ? (lineTotal + Number(item.courier_charge || 0) - Number(item.discount || 0)) / Number(item.quantity) : item.price))}
                                    </span>
                                  </div>
                                </td>
                              </tr>
                            )}
                            </React.Fragment>
                          )
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="border-t border-slate-200 bg-[#F1F4F9]">
                          <td
                            colSpan={5}
                            className="px-4 py-2 text-right text-xs font-semibold uppercase text-slate-600"
                          >
                            Subtotal
                          </td>
                          <td className="whitespace-nowrap px-4 py-2 text-right text-sm font-semibold text-slate-900">
                            {formatCurrency(subtotal)}
                          </td>
                        </tr>
                        {purchaseData && taxTotal > 0 && (
                          <tr className="border-t border-slate-100 bg-[#F1F4F9]">
                            <td
                              colSpan={5}
                              className="px-4 py-2 text-right text-xs font-semibold uppercase text-blue-700"
                            >
                              Tax
                            </td>
                            <td className="whitespace-nowrap px-4 py-2 text-right text-sm font-semibold text-blue-700">
                              +{formatCurrency(taxTotal)}
                            </td>
                          </tr>
                        )}
                        {purchaseData && courierCharge > 0 && (
                          <tr className="border-t border-slate-100 bg-[#F1F4F9]">
                            <td
                              colSpan={5}
                              className="px-4 py-2 text-right text-xs font-semibold uppercase text-purple-700"
                            >
                              Courier Charge
                            </td>
                            <td className="whitespace-nowrap px-4 py-2 text-right text-sm font-semibold text-purple-700">
                              +{formatCurrency(courierCharge)}
                            </td>
                          </tr>
                        )}
                        {purchaseData && discount > 0 && (
                          <tr className="border-t border-slate-100 bg-[#F1F4F9]">
                            <td
                              colSpan={5}
                              className="px-4 py-2 text-right text-xs font-semibold uppercase text-emerald-700"
                            >
                              Discount
                            </td>
                            <td className="whitespace-nowrap px-4 py-2 text-right text-sm font-semibold text-emerald-700">
                              -{formatCurrency(discount)}
                            </td>
                          </tr>
                        )}
                        {courierCharge > 0 && (
                          <tr className="border-t border-slate-100 bg-[#F1F4F9]">
                            <td
                              colSpan={5}
                              className="px-4 py-2 text-right text-xs font-semibold uppercase text-slate-700"
                            >
                              Purchase Bill (Supplier)
                            </td>
                            <td className="whitespace-nowrap px-4 py-2 text-right text-sm font-semibold text-slate-900">
                              {formatCurrency(total)}
                            </td>
                          </tr>
                        )}
                        <tr className="border-t border-slate-200 bg-[#F1F4F9]">
                          <td
                            colSpan={5}
                            className="px-4 py-2.5 text-right text-xs font-bold uppercase text-slate-700"
                          >
                            Grand Total (with Courier)
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 text-right text-sm font-bold text-slate-900">
                            {formatCurrency(grandTotal)}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>

              {purchaseData.notes ? (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-card">
                  <div className="border-b border-slate-200 bg-[#F1F4F9] px-4 py-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">Notes</h3>
                  </div>
                  <div className="px-4 py-3 text-sm text-slate-700">{purchaseData.notes}</div>
                </div>
              ) : null}
            </div>
          )}

          {detailProduct ? (
            <ProductDetailSlider
              portaled={false}
              product={detailProduct}
              onClose={closeDetailProduct}
              currency={deviceCurrency}
              privacyMode={false}
              userId={deviceId || undefined}
            />
          ) : null}
          </div>
        </DialogContent>
      </Dialog>

      <ReturnPurchaseModal
        isOpen={isReturnModalOpen}
        onClose={() => setIsReturnModalOpen(false)}
        purchaseId={purchaseId}
        purchaseData={purchaseData}
        purchaseItems={purchaseItems}
        currency={deviceCurrency}
        onSuccess={() => {
          setIsReturnModalOpen(false)
          onClose()
        }}
      />

      {ConfirmDialog}
    </>
  )
}

