"use client"

import { useEffect, useMemo, useState, useCallback, useRef } from "react"
import { usePathname } from "next/navigation"
import { format } from "date-fns"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { TableRowsInput } from "@/components/ui/table-rows-input"
import { useAppSelector } from "@/store/hooks"
import { selectActiveStaff } from "@/store/slices/staffSlice"
import { selectUser, selectDeviceCurrency } from "@/store/slices/deviceSlice"
import PurchaseManagerKpiCards from "@/components/purchase-manager/purchase-manager-kpi-cards"
import {
  ExcelColumnFilterHeader,
  createEmptyColumnFilter,
  isColumnFilterActive,
  passesColumnFilter,
  type ExcelColumnFilterValue,
} from "@/components/sales/excel-column-filter"
import {
  getSaleDeliveryLabel,
  isPendingSale,
  isCriticalSale,
  isJobCardSale,
  isNormalSale,
  mapSaleShippingFromRecord,
  type SaleShippingInput,
} from "@/lib/sale-shipping"
import { DeliveryStatusSelect } from "@/components/sales/delivery-status-select"
import { PhoneCell } from "@/components/sales/phone-cell"
import { TrackingCell } from "@/components/sales/tracking-cell"
import { StaffOwnerSelect } from "@/components/sales/staff-owner-select"
import { parseSaleDate, parseSaleDateTime, cn } from "@/lib/utils"
import { printJobCard, printBatchJobCards, printSalesReceipt } from "@/lib/receipt-utils"
import {
  getSaleDetails,
  getPaginatedUserSales,
  getSalesSummaryCards,
  getSalesByIds,
  updateSaleFulfillmentDetails,
  markSaleReadyToShip,
} from "@/app/actions/sale-actions"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import SaleShippingSection, { fetchShippingMeta } from "@/components/sales/sale-shipping-section"
import {
  Search,
  X,
  RotateCcw,
  Printer,
  Download,
  Loader2,
  ShoppingCart,
  Clock,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Eye,
  Edit,
  Layers,
  Plus,
  ChevronLeft,
  ChevronRight,
  MapPin,
  MoreHorizontal,
  Phone,
  ExternalLink,
  Share2,
  Info,
  Calendar,
  Package,
  ArrowRight,
  Save,
  Truck,
  PackageCheck,
  FilePenLine,
  SendHorizontal,
  Forward,
} from "lucide-react"
import { SalesBreakdownModal } from "@/components/shared/sales-breakdown-modal"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useToast } from "@/components/ui/use-toast"
import { notifyWarning, notifySuccess, notifyError } from "@/lib/notifications"
import { downloadSalesSummaryPDF, printSalesSummaryReport, downloadSalesSummaryExcel, downloadSalesSummaryJSON } from "@/lib/sales-summary-utils"
import { JobCardModal } from "@/components/shared/job-card/job-card-modal"
import SaleDocumentActions from "@/components/sales/sale-document-actions"
import { MoveToDirectModal } from "@/components/sales/move-to-direct-modal"
import { DirectFulfillmentModal } from "@/components/sales/direct-fulfillment-modal"
import { ReturnPaymentModal } from "@/components/sales/return-payment-modal"

function getSaleStatusLabel(sale: any): string {
  const isReturned =
    sale.status === "Returned" ||
    sale.delivery_status === "Returned" ||
    sale.delivery_status?.toLowerCase() === "returned"

  if (isReturned) {
    if (sale.payment_status?.toLowerCase() === "returned") {
      return "Returned"
    }
    if (sale.payment_status?.toLowerCase() === "pending") {
      return "Pending"
    }
    return "Returned"
  }

  if (
    sale.status === "Cancelled" ||
    sale.payment_status?.toLowerCase() === "cancelled"
  ) {
    return "Cancelled"
  }

  const pStatus = sale.payment_status?.toLowerCase()
  if (pStatus === "pending") {
    return "Pending"
  }

  const total = Number(sale.total_amount) || 0
  const received = Number(sale.received_amount) || 0

  if (pStatus === "paid" || pStatus === "completed" || (total > 0 && received >= total)) {
    return "Paid"
  }
  if (pStatus === "partial") {
    return "Partial"
  }
  if (pStatus === "credit") {
    return "Credit"
  }
  if (pStatus === "cod") {
    return "COD"
  }
  if (received > 0 && received < total) {
    return "Partial"
  }
  return "Pending"
}

function SaleStatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    Paid: "bg-emerald-50 text-emerald-700 border-emerald-200",
    Completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
    Partial: "bg-blue-50 text-blue-700 border-blue-200",
    Credit: "bg-amber-50 text-amber-700 border-amber-200",
    COD: "bg-purple-50 text-purple-700 border-purple-200",
    Cancelled: "bg-rose-50 text-rose-700 border-rose-200",
    Returned: "bg-red-100 text-red-800 border-red-300 font-bold",
    Pending: "bg-slate-50 text-slate-700 border-slate-200",
  }

  const labelMap: Record<string, string> = {
    Paid: "Paid",
    Completed: "Paid",
    Partial: "Partial",
    Credit: "Credit",
    Pending: "Pending",
    Cancelled: "Cancelled",
    Returned: "Returned",
  }

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
        styles[status] || "border-border bg-muted text-muted-foreground"
      }`}
    >
      {labelMap[status] || status}
    </span>
  )
}

function DeliveryStatusBadge({ status }: { status: string }) {
  const normalized = status?.toLowerCase() === "direct" ? "Direct" : status
  const styles: Record<string, string> = {
    Pickup: "bg-slate-50 text-slate-700 border-slate-200",
    Pending: "bg-amber-50 text-amber-700 border-amber-200",
    Paid: "bg-emerald-50 text-emerald-700 border-emerald-200",
    Packed: "bg-blue-50 text-blue-700 border-blue-200",
    Sent: "bg-purple-50 text-purple-700 border-purple-200",
    Direct: "bg-blue-50 text-blue-700 border-blue-200",
    Courier: "bg-indigo-50 text-indigo-700 border-indigo-200",
    Shipping: "bg-cyan-50 text-cyan-700 border-cyan-200",
    Shipped: "bg-cyan-50 text-cyan-700 border-cyan-200",
    Delivered: "bg-emerald-50 text-emerald-700 border-emerald-200",
    Returned: "bg-rose-50 text-rose-700 border-rose-200",
    Failed: "bg-rose-50 text-rose-700 border-rose-200",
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

type ColumnKey = "saleId" | "status" | "delivery" | "date" | "customer" | "staff" | "payment" | "total" | "received" | "balance"

type ColumnFilters = Record<ColumnKey, ExcelColumnFilterValue>

function buildInitialFilters(sales: any[], getters: Record<ColumnKey, (sale: any) => string>): ColumnFilters {
  const filters = {} as ColumnFilters
  ;(Object.keys(getters) as ColumnKey[]).forEach((key) => {
    const values = [...new Set(sales.map(getters[key]))]
    filters[key] = createEmptyColumnFilter(values)
  })
  return filters
}

function getLogisticsDeliveryTier(sale: any): 1 | 2 | 3 {
  if (!sale) return 1
  const deliveryStatus = (sale.delivery_status || "").trim().toLowerCase()
  const isDirect = deliveryStatus === "direct"
  const isShipped = deliveryStatus === "shipped" || deliveryStatus === "shipping" || deliveryStatus === "delivered"

  const cleanTracking = (sale.tracking_id || "").trim()
  const upperTracking = cleanTracking.toUpperCase()
  const isAutoJobCardTracking = upperTracking.startsWith("DOD") || upperTracking.startsWith("JC-")
  const hasRealTracking = Boolean(cleanTracking && !isAutoJobCardTracking)

  const hasCourierService = Boolean(
    (sale.courier_service_name && sale.courier_service_name.trim()) ||
    sale.courier_service_id ||
    sale.courier_partner_id
  )

  // Direct orders: Tier 2 (Orange) if courier service or genuine tracking ID (non-DOD) is missing; Tier 3 (Green) if both are present
  if (isDirect) {
    return hasRealTracking && hasCourierService ? 3 : 2
  }

  // Tier 1: In-progress / new orders to deliver (Pending, Paid, Packed, Sent)
  if (!isShipped) return 1

  // Tier 3: Shipped and both Real Tracking ID & Courier Partner/Service are present
  if (hasRealTracking && hasCourierService) return 3

  // Tier 2: Shipped but either Tracking ID or Courier Service is missing
  return 2
}

interface SalesExcelTableProps {
  searchTerm?: string
  onSearchTermChange?: (term: string) => void
  isPurchaseManager?: boolean
  isLogistics?: boolean
  periodLabel: string
  isCurrentMonth: boolean
  canGoNextMonth: boolean
  onPreviousMonth: () => void
  onNextMonth: () => void
  onCurrentMonth: () => void
  refreshKey?: number
  hideCogs: boolean
  formatCurrency: (amount: number) => string
  getPaymentMethodDisplay: (sale: any) => string
  getRemainingAmount: (sale: any) => number
  onViewSale: (sale: any) => void
  onEditSale: (sale: any) => void
  deviceId?: number
  onRefreshSales?: () => void
  globalDateRange?: { from?: string; to?: string }
  onlyPosUpdated?: boolean
  showActions?: boolean
  showViewModal?: boolean
}

function TableSkeleton() {
  return (
    <div className="divide-y divide-slate-200">
      {[...Array(8)].map((_, i) => (
        <div key={i} className="grid grid-cols-10 gap-3 px-4 py-3">
          <Skeleton className="h-4 w-6" />
          <Skeleton className="h-4 w-14" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 w-20 justify-self-end" />
          <Skeleton className="h-4 w-20 justify-self-end" />
          <Skeleton className="h-4 w-12 justify-self-end" />
        </div>
      ))}
    </div>
  )
}

export default function SalesExcelTable({
  searchTerm: externalSearchTerm,
  onSearchTermChange,
  isPurchaseManager: propIsPurchaseManager,
  isLogistics: propIsLogistics,
  periodLabel,
  isCurrentMonth,
  canGoNextMonth,
  onPreviousMonth,
  onNextMonth,
  onCurrentMonth,
  refreshKey = 0,
  hideCogs,
  formatCurrency,
  getPaymentMethodDisplay,
  getRemainingAmount,
  onViewSale,
  onEditSale,
  deviceId,
  onRefreshSales,
  globalDateRange,
  onlyPosUpdated,
  showActions = true,
  showViewModal = true,
}: SalesExcelTableProps) {
  const pathname = usePathname()
  const user = useAppSelector(selectUser)
  const activeStaff = useAppSelector(selectActiveStaff)
  const isPurchaseManager =
    propIsPurchaseManager !== undefined
      ? propIsPurchaseManager
      : activeStaff?.role === "purchase_manager" || Boolean(pathname?.startsWith("/purchase-manager"))
  const isLogistics =
    propIsLogistics !== undefined
      ? propIsLogistics
      : activeStaff?.role === "logistics" || Boolean(pathname?.startsWith("/logistics"))

  const isAdmin = Boolean(
    (activeStaff?.role === "admin" || (!activeStaff && user?.role?.toUpperCase() === "ADMIN")) &&
    activeStaff?.role !== "staff" &&
    activeStaff?.role !== "media_manager" &&
    activeStaff?.role !== "purchase_manager" &&
    activeStaff?.role !== "logistics" &&
    activeStaff?.role !== "partner"
  )

  const isFinancialHidden = isPurchaseManager || isLogistics

  const { toast } = useToast()
  const currency = useAppSelector(selectDeviceCurrency) || "INR"
  const [internalSearchTerm, setInternalSearchTerm] = useState("")
  const [isGeneratingReport, setIsGeneratingReport] = useState(false)
  const [isCreateJobCardOpen, setIsCreateJobCardOpen] = useState(false)
  const [editingJobCardId, setEditingJobCardId] = useState<number | null>(null)
  const [moveToDirectSale, setMoveToDirectSale] = useState<any | null>(null)
  const [directFulfillmentSale, setDirectFulfillmentSale] = useState<any | null>(null)
  const [returnPaymentSale, setReturnPaymentSale] = useState<any | null>(null)

  const handleRowEdit = (sale: any) => {
    if (isJobCardSale(sale)) {
      setEditingJobCardId(sale.id)
    } else {
      onEditSale(sale)
    }
  }

  const activeSearchTerm = externalSearchTerm !== undefined ? externalSearchTerm : internalSearchTerm

  const handleSearchChange = (val: string) => {
    if (onSearchTermChange) {
      onSearchTermChange(val)
    } else {
      setInternalSearchTerm(val)
    }
  }

  const valueGetters = useMemo(
    () => ({
      saleId: (sale: any) => String(sale.id),
      status: (sale: any) => getSaleStatusLabel(sale),
      delivery: (sale: any) => getSaleDeliveryLabel(sale),
      date: (sale: any) => format(parseSaleDateTime(sale), "dd-MM-yyyy, hh:mm a"),
      customer: (sale: any) => sale.customer_name || "Walk-in",
      staff: (sale: any) => sale.staff_name || "Store / Admin",
      payment: (sale: any) => getPaymentMethodDisplay(sale),
      total: (sale: any) => formatCurrency(Number(sale.total_amount)),
      received: (sale: any) => {
        const isCancelledOrReturned =
          sale.status === "Cancelled" ||
          sale.payment_status?.toLowerCase() === "cancelled" ||
          sale.delivery_status === "Returned" ||
          sale.delivery_status?.toLowerCase() === "returned"
        if (isCancelledOrReturned) return "—"
        const received =
          sale.payment_status === "Paid" || sale.payment_status === "Completed"
            ? Number(sale.total_amount || 0)
            : Number(sale.received_amount || 0)
        return received > 0 ? formatCurrency(received) : "—"
      },
      balance: (sale: any) => {
        const remaining = getRemainingAmount(sale)
        return remaining > 0 ? formatCurrency(remaining) : "—"
      },
    }),
    [formatCurrency, getPaymentMethodDisplay, getRemainingAmount],
  )

  const [cardFilter, setCardFilter] = useState<"all" | "today" | "pending" | "critical" | "direct">("all")
  const [purchaseManagerCardMode, setPurchaseManagerCardMode] = useState<"orders_to_check" | "all_orders">("orders_to_check")
  const [logisticsCardMode, setLogisticsCardMode] = useState<"ready_to_ship" | "all_orders">("ready_to_ship")
  const canShowActions = isPurchaseManager
    ? purchaseManagerCardMode === "orders_to_check"
    : isLogistics
      ? logisticsCardMode !== "all_orders"
      : showActions
  const tableColSpan = (isFinancialHidden ? 8 : 13) + (canShowActions ? 1 : 0)
  const [typeFilter, setTypeFilter] = useState<"all" | "normal" | "job_card">("all")
  const [typeOfSaleFilter, setTypeOfSaleFilter] = useState<"all" | "walk in" | "pre delivery" | "cash on delivery" | "pending_payments">("all")
  const [selectedSales, setSelectedSales] = useState<number[]>([])
  const [allMatchingSales, setAllMatchingSales] = useState<{ id: number; isJobCard: boolean }[]>([])
  const [loadedSalesCache, setLoadedSalesCache] = useState<Record<number, any>>({})
  const [expandedSaleId, setExpandedSaleId] = useState<number | null>(null)
  const [isBreakdownModalOpen, setIsBreakdownModalOpen] = useState(false)

  // High-performance server-side state
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [serverSales, setServerSales] = useState<any[]>([])
  const [totalServerCount, setTotalServerCount] = useState(0)
  const [totalServerPages, setTotalServerPages] = useState(0)
  const [serverCardCounts, setServerCardCounts] = useState<{
    total: number
    today?: number
    pending: number
    pending_amount?: number
    critical: number
    critical_amount?: number
    total_amount?: number
    direct?: number
    direct_amount?: number
  } | null>(null)
  const [isFetchingServer, setIsFetchingServer] = useState(false)
  const [expandedCache, setExpandedCache] = useState<Record<number, any>>({})
  const [loadingExpandedId, setLoadingExpandedId] = useState<number | null>(null)
  const [hasFetchedServer, setHasFetchedServer] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const latestFetchIdRef = useRef(0)

  const allMatchingIds = useMemo(() => allMatchingSales.map((s) => s.id), [allMatchingSales])
  const allMatchingJobCardIds = useMemo(
    () => new Set(allMatchingSales.filter((s) => s.isJobCard).map((s) => s.id)),
    [allMatchingSales],
  )
  const selectedJobCardCount = useMemo(
    () => selectedSales.filter((id) => allMatchingJobCardIds.has(id)).length,
    [selectedSales, allMatchingJobCardIds],
  )

  // Column dropdown options come from the rows of the current page (the list is server-paginated).
  const uniqueValues = useMemo(() => {
    const values = {} as Record<ColumnKey, string[]>
    ;(Object.keys(valueGetters) as ColumnKey[]).forEach((key) => {
      values[key] = [...new Set(serverSales.map(valueGetters[key]))]
    })
    return values
  }, [serverSales, valueGetters])

  const [columnFilters, setColumnFilters] = useState<ColumnFilters>(() => buildInitialFilters([], valueGetters))

  const handlePageSizeChange = useCallback((newSize: number) => {
    setPageSize(newSize)
    setPage(1)
  }, [])

  // 250ms search debounce
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(activeSearchTerm)
      setPage(1)
    }, 250)
    return () => clearTimeout(timer)
  }, [activeSearchTerm])

  // Fetch paginated sales and card aggregates. Only the latest request may update state.
  const fetchServerSales = useCallback(async () => {
    if (!deviceId) return
    const fetchId = ++latestFetchIdRef.current
    setIsFetchingServer(true)
    try {
      const [salesRes, cardsRes] = await Promise.all([
        getPaginatedUserSales(deviceId!, {
          page,
          pageSize,
          dateFrom: globalDateRange?.from,
          dateTo: globalDateRange?.to,
          typeFilter,
          typeOfSaleFilter,
          cardFilter,
          searchTerm: debouncedSearch,
          onlyPosUpdated:
            (isPurchaseManager && purchaseManagerCardMode === "all_orders") ||
            (isLogistics && logisticsCardMode === "all_orders")
              ? false
              : onlyPosUpdated,
          isLogistics,
          logisticsShowAllOrders: isLogistics && logisticsCardMode === "all_orders",
          isPurchaseManager,
          purchaseManagerShowAllOrders: isPurchaseManager && purchaseManagerCardMode === "all_orders",
        }),
        getSalesSummaryCards(deviceId!, {
          dateFrom: globalDateRange?.from,
          dateTo: globalDateRange?.to,
          typeFilter,
          typeOfSaleFilter,
          searchTerm: debouncedSearch,
          onlyPosUpdated,
          isLogistics,
          isPurchaseManager,
        }),
      ])
      if (fetchId !== latestFetchIdRef.current) return

      if (salesRes.success && salesRes.data) {
        setServerSales(salesRes.data)
        setTotalServerCount(salesRes.totalCount)
        setTotalServerPages(salesRes.totalPages)
        setAllMatchingSales(salesRes.allMatching || [])
        setLoadedSalesCache((prev) => {
          const next = { ...prev }
          for (const s of (salesRes.data as any[])) {
            next[Number(s.id)] = s
          }
          return next
        })
        setServerError(null)
      } else {
        setServerError(salesRes.message || "Failed to load sales")
      }
      if (cardsRes.success && cardsRes.counts) {
        setServerCardCounts(cardsRes.counts)
      }
    } catch (err) {
      console.error("Error fetching server sales:", err)
      if (fetchId !== latestFetchIdRef.current) return
      setServerError("An error occurred while loading sales")
    } finally {
      if (fetchId === latestFetchIdRef.current) {
        setIsFetchingServer(false)
        setHasFetchedServer(true)
      }
    }
  }, [deviceId, page, pageSize, globalDateRange?.from, globalDateRange?.to, typeFilter, typeOfSaleFilter, cardFilter, debouncedSearch, onlyPosUpdated, isLogistics, isPurchaseManager, purchaseManagerCardMode, logisticsCardMode])

  // A new date range starts again from the first page and clears selection.
  useEffect(() => {
    setPage(1)
    setSelectedSales([])
  }, [globalDateRange?.from, globalDateRange?.to])

  // Re-run when query inputs change or the parent signals a mutation (refreshKey).
  useEffect(() => {
    fetchServerSales()
  }, [fetchServerSales, refreshKey])

  // Preload shipping metadata in background so fulfillment modal opens with 0ms lag
  useEffect(() => {
    if (deviceId) {
      fetchShippingMeta(deviceId).catch(() => {})
    }
  }, [deviceId])

  const [fulfillmentModal, setFulfillmentModal] = useState<{
    isOpen: boolean
    sale: any
    shippingData: SaleShippingInput
  } | null>(null)
  const [isSavingFulfillment, setIsSavingFulfillment] = useState(false)
  const [fulfillmentErrors, setFulfillmentErrors] = useState<{ courierPartner?: string; shippingAddress?: string }>({})

  const openFulfillmentModal = useCallback((sale: any, targetStatus?: string) => {
    setFulfillmentErrors({})
    const cached = loadedSalesCache[sale.id]
    const currentSale = cached ? { ...sale, ...cached } : sale
    const initialShipping = mapSaleShippingFromRecord(currentSale)
    if (targetStatus === "Shipped" || targetStatus === "Shipping") {
      initialShipping.fulfillmentType = "ship"
      initialShipping.deliveryStatus = "Shipped"
    } else if (targetStatus) {
      initialShipping.deliveryStatus = targetStatus
    }
    const typeOfSale = String(currentSale.type_of_sale || "").trim().toLowerCase()
    if (typeOfSale === "walk in" && !targetStatus) {
      initialShipping.fulfillmentType = "pickup"
    } else if (["pre delivery", "cash on delivery"].includes(typeOfSale) || targetStatus === "Shipped" || targetStatus === "Shipping") {
      initialShipping.fulfillmentType = "ship"
    }
    if (!initialShipping.shippingAddress) {
      initialShipping.shippingAddress = currentSale.shipping_address || currentSale.customer_address || ""
    }
    setFulfillmentModal({
      isOpen: true,
      sale: currentSale,
      shippingData: initialShipping,
    })
  }, [loadedSalesCache])

  const handleCloseFulfillmentModal = () => {
    setFulfillmentErrors({})
    setFulfillmentModal(null)
  }

  const handleMoveToShipped = async () => {
    if (!fulfillmentModal) return
    const errors: { courierPartner?: string; shippingAddress?: string } = {}

    if (!fulfillmentModal.shippingData.courierPartnerId) {
      errors.courierPartner = "Please select a Courier Partner"
    }

    const address = (fulfillmentModal.shippingData.shippingAddress || "").trim()
    if (!address) {
      errors.shippingAddress = "Shipping address is required"
    }

    if (Object.keys(errors).length > 0) {
      setFulfillmentErrors(errors)
      toast({
        title: "Required Fields Missing",
        description: errors.courierPartner || errors.shippingAddress,
        variant: "destructive",
      })
      return
    }

    setFulfillmentErrors({})
    setIsSavingFulfillment(true)
    try {
      const payload = {
        ...fulfillmentModal.shippingData,
        deliveryStatus: "Shipped",
      }
      const res = await updateSaleFulfillmentDetails(fulfillmentModal.sale.id, payload)
      if (res.success) {
        toast({
          title: "Order Moved to Shipped",
          description: `Order #${fulfillmentModal.sale.id} has been moved to Shipped successfully.`,
        })

        const updatedFields = {
          delivery_status: "Shipped",
          courier_partner_id: payload.courierPartnerId,
          courier_service_id: payload.courierServiceId,
          courier_service_name: payload.courierServiceName,
          packaging_type_id: payload.packagingTypeId,
          packaging_type_name: payload.packagingTypeName,
          tracking_id: payload.trackingId,
          shipping_address: payload.shippingAddress,
          weight_kg: payload.weightKg,
          length_cm: payload.lengthCm,
          width_cm: payload.widthCm,
          height_cm: payload.heightCm,
          expense_courier: payload.expenseCourier,
          expense_packing: payload.expensePacking,
          shipping_notes: payload.shippingNotes,
        }

        // Optimistically update table data so row and cache reflect changes immediately with 0ms lag
        setServerSales((prev) =>
          prev.map((s) => (s.id === fulfillmentModal.sale.id ? { ...s, ...updatedFields } : s))
        )
        setLoadedSalesCache((prev) => ({
          ...prev,
          [fulfillmentModal.sale.id]: {
            ...(prev[fulfillmentModal.sale.id] || {}),
            ...fulfillmentModal.sale,
            ...updatedFields,
          },
        }))

        handleCloseFulfillmentModal()
        fetchServerSales()
        onRefreshSales?.()
      } else {
        toast({
          title: "Error",
          description: res.message || "Failed to update fulfillment details",
          variant: "destructive",
        })
      }
    } catch (err) {
      console.error("Error moving order to Shipped:", err)
      toast({
        title: "Error",
        description: "An unexpected error occurred while moving order to Shipped",
        variant: "destructive",
      })
    } finally {
      setIsSavingFulfillment(false)
    }
  }

  const handleDeliveryStatusChange = useCallback(
    (saleId: number, newStatus: string) => {
      setServerSales((prev) =>
        prev.map((s) => (s.id === saleId ? { ...s, delivery_status: newStatus } : s))
      )
      fetchServerSales()
    },
    [fetchServerSales]
  )

  const toggleExpandRow = async (saleId: number) => {
    if (expandedSaleId === saleId) {
      setExpandedSaleId(null)
      return
    }
    setExpandedSaleId(saleId)

    if (!expandedCache[saleId]) {
      setLoadingExpandedId(saleId)
      try {
        const res = await getSaleDetails(saleId)
        if (res.success && res.data) {
          const detailObj = res.data.sale
            ? { ...res.data.sale, items: res.data.items, payments: res.data.payments }
            : res.data
          setExpandedCache((prev) => ({ ...prev, [saleId]: detailObj }))
        }
      } catch (err) {
        console.error("Error loading expanded details:", err)
      } finally {
        setLoadingExpandedId(null)
      }
    }
  }

  const [markingReadySaleId, setMarkingReadySaleId] = useState<number | null>(null)

  const handleMarkReadyToShip = async (sale: any) => {
    if (!sale?.id) return
    try {
      setMarkingReadySaleId(sale.id)
      const res = await markSaleReadyToShip(sale.id, deviceId)
      if (res.success) {
        notifySuccess(toast, `Order #${sale.id} marked ready to ship for logistics`)
        setServerSales((prev) => prev.filter((s) => s.id !== sale.id))
        fetchServerSales()
        if (onRefreshSales) {
          onRefreshSales()
        }
      } else {
        notifyError(toast, res.message || "Failed to mark order ready to ship")
      }
    } catch (err: any) {
      console.error("handleMarkReadyToShip error:", err)
      notifyError(toast, err?.message || "Failed to mark order ready to ship")
    } finally {
      setMarkingReadySaleId(null)
    }
  }

  // The list is always server-paginated/filtered; rows are already the current page.
  const displaySales = useMemo(() => {
    if (isPurchaseManager && purchaseManagerCardMode === "orders_to_check") {
      const filtered = serverSales.filter((s: any) => {
        const dStatus = (s.delivery_status || "pending").trim().toLowerCase()
        const isDirect = dStatus === "direct"
        if (isDirect) {
          const courierFilled = Boolean(s.courier_service_name && s.courier_service_name.trim())
          const supplierFilled = Boolean(s.dropship_supplier && s.dropship_supplier.trim())
          return !(courierFilled && supplierFilled)
        }
        const isAutoReadyStatus = ["packed", "sent", "shipped", "shipping", "delivered"].includes(dStatus)
        const isReady = Boolean(s.is_ready_to_ship) || isAutoReadyStatus
        return (dStatus === "pending" || dStatus === "paid") && !isReady
      })

      // Incomplete Direct orders sink to the bottom of the list in Purchase Manager Orders to Check
      return [...filtered].sort((a: any, b: any) => {
        const aIsDirect = (a.delivery_status || "").trim().toLowerCase() === "direct"
        const bIsDirect = (b.delivery_status || "").trim().toLowerCase() === "direct"
        if (aIsDirect && !bIsDirect) return 1
        if (!aIsDirect && bIsDirect) return -1
        return 0
      })
    }
    if (isLogistics && logisticsCardMode === "ready_to_ship") {
      const excluded = new Set(["delivered", "returned", "failed", "cancelled"])
      const filtered = serverSales.filter((s: any) => {
        const dStatus = (s.delivery_status || "pending").trim().toLowerCase()
        const fType = (s.fulfillment_type || "").trim().toLowerCase()
        const status = (s.status || "").trim().toLowerCase()
        const pStatus = (s.payment_status || "").trim().toLowerCase()
        const isDirect = dStatus === "direct" && fType !== "pickup" && dStatus !== "pickup"
        const isAutoReadyStatus = ["packed", "sent", "direct", "shipped", "shipping", "delivered"].includes(dStatus)
        const isReady = Boolean(s.is_ready_to_ship) || isAutoReadyStatus

        const isJobCard = isJobCardSale(s)
        const isCourier =
          ["pre delivery", "cash on delivery"].includes((s.type_of_sale || "").trim().toLowerCase()) ||
          fType === "ship" ||
          Number(s.courier_paid_extra) > 0
        const isJobCardCourier = isJobCard && isCourier

        if (excluded.has(dStatus) || excluded.has(status) || excluded.has(pStatus)) {
          return false
        }

        // 1. Direct orders (excluding store pickup)
        if (isDirect) {
          return true
        }

        // 2. Only Job Card Courier sales marked ready to ship
        if (isJobCardCourier && isReady) {
          return true
        }

        return false
      })

      if (cardFilter === "all") {
        return [...filtered].sort((a: any, b: any) => {
          const tierA = getLogisticsDeliveryTier(a)
          const tierB = getLogisticsDeliveryTier(b)
          if (tierA !== tierB) return tierA - tierB
          const timeA = new Date(a.sale_date || a.created_at || 0).getTime()
          const timeB = new Date(b.sale_date || b.created_at || 0).getTime()
          return timeB - timeA
        })
      }

      return filtered
    }
    return serverSales
  }, [serverSales, isLogistics, isPurchaseManager, purchaseManagerCardMode, logisticsCardMode, cardFilter])

  const selectedSalesList = useMemo(() => {
    return displaySales.filter((s) => selectedSales.includes(s.id))
  }, [displaySales, selectedSales])

  const isTodaySale = useCallback((sale: any) => {
    if (!sale) return false
    try {
      const dt = parseSaleDateTime(sale)
      const now = new Date()
      return (
        dt.getFullYear() === now.getFullYear() &&
        dt.getMonth() === now.getMonth() &&
        dt.getDate() === now.getDate()
      )
    } catch {
      return false
    }
  }, [])

  const totalOrderCount = serverCardCounts ? serverCardCounts.total : totalServerCount
  const readyToShipCount = (serverCardCounts as any)?.ready_to_ship ?? (isLogistics ? totalServerCount : 0)
  const totalCount = onlyPosUpdated ? totalServerCount : totalOrderCount
  const todayCount = serverCardCounts?.today ?? displaySales.filter(isTodaySale).length
  const pendingCount = serverCardCounts ? serverCardCounts.pending : 0
  const criticalCount = serverCardCounts ? serverCardCounts.critical : 0
  const directCount = serverCardCounts?.direct ?? 0
  const directSalesAmount = serverCardCounts?.direct_amount ?? 0
  const pendingSalesCount = pendingCount

  const totalSalesAmount = useMemo(
    () =>
      serverCardCounts?.total_amount ??
      displaySales
        .filter((sale) => {
          const status = (sale.status || "").toLowerCase()
          const paymentStatus = (sale.payment_status || "").toLowerCase()
          const deliveryStatus = (sale.delivery_status || "").toLowerCase()
          return (
            status !== "cancelled" &&
            status !== "returned" &&
            paymentStatus !== "cancelled" &&
            paymentStatus !== "returned" &&
            deliveryStatus !== "returned" &&
            deliveryStatus !== "failed"
          )
        })
        .reduce((sum, sale) => sum + Number(sale.received_amount || 0), 0),
    [serverCardCounts?.total_amount, displaySales],
  )
  const todaySalesAmount = useMemo(
    () =>
      displaySales.filter(isTodaySale).reduce((sum, sale) => sum + Number(sale.total_amount || 0), 0),
    [displaySales, isTodaySale],
  )
  const pendingSalesAmount = useMemo(
    () =>
      serverCardCounts?.pending_amount ??
      displaySales.filter(isPendingSale).reduce((sum, sale) => sum + Number(sale.received_amount || 0), 0),
    [serverCardCounts?.pending_amount, displaySales],
  )
  const criticalSalesAmount = useMemo(
    () =>
      serverCardCounts?.critical_amount ??
      displaySales.filter(isCriticalSale).reduce((sum, sale) => sum + Number(sale.received_amount || 0), 0),
    [serverCardCounts?.critical_amount, displaySales],
  )

  const activeFilterCount = hasFetchedServer
    ? (Object.keys(columnFilters) as ColumnKey[]).filter((key) =>
        isColumnFilterActive(columnFilters[key], uniqueValues[key]),
      ).length
    : 0

  const updateColumnContains = (key: ColumnKey, contains: string) => {
    setColumnFilters((prev) => {
      const current = prev[key] ?? createEmptyColumnFilter(uniqueValues[key] ?? [])
      return {
        ...prev,
        [key]: {
          contains,
          selected: new Set(current.selected),
        },
      }
    })
  }

  const updateColumnSelection = (key: ColumnKey, selected: Set<string>) => {
    setColumnFilters((prev) => {
      const current = prev[key] ?? createEmptyColumnFilter(uniqueValues[key] ?? [])
      return {
        ...prev,
        [key]: {
          contains: current.contains,
          selected: new Set(selected),
        },
      }
    })
  }

  const clearAllFilters = () => {
    setColumnFilters(buildInitialFilters([], valueGetters))
    setCardFilter("all")
    setTypeFilter("all")
    setTypeOfSaleFilter("all")
    setPage(1)
    setSelectedSales([])
  }

  const headerCell = (key: ColumnKey, label: string, align: "left" | "right" = "left") => (
    <th className={`whitespace-nowrap px-3 py-1.5 ${align === "right" ? "text-right" : "text-left"}`}>
      <ExcelColumnFilterHeader
        columnLabel={label}
        values={uniqueValues[key]}
        filter={columnFilters[key] ?? createEmptyColumnFilter(uniqueValues[key] ?? [])}
        onContainsChange={(contains) => updateColumnContains(key, contains)}
        onSelectionChange={(selected) => updateColumnSelection(key, selected)}
        align={align}
      />
    </th>
  )

  const getSaleProfit = (sale: any) => {
    const itemsCost =
      sale.items?.reduce(
        (sum: number, i: any) => sum + Number(i.cost || i.cost_price || 0) * Number(i.quantity || 1),
        0,
      ) || 0
    const cost = Number(sale.total_cost) > 0 ? Number(sale.total_cost) : itemsCost
    const totalPrice = Number(sale.total_amount || 0)
    const partnerCourier = Number(sale.expense_courier || 0)

    if (
      sale.status === "Returned" ||
      sale.status === "Cancelled" ||
      sale.delivery_status === "Returned" ||
      sale.delivery_status?.toLowerCase() === "returned" ||
      sale.payment_status?.toLowerCase() === "cancelled"
    ) {
      return 0
    }

    return totalPrice - cost - partnerCourier
  }

  const resolveSelectedSalesList = async (): Promise<any[]> => {
    if (selectedSales.length === 0) return []

    const cache: Record<number, any> = { ...loadedSalesCache }
    for (const sale of displaySales) {
      cache[sale.id] = sale
    }

    const missingIds = selectedSales.filter((id) => !cache[id])
    const effectiveDeviceId = deviceId || (displaySales.length > 0 ? displaySales[0].device_id : undefined)

    if (missingIds.length > 0 && effectiveDeviceId) {
      try {
        const chunkSize = 200
        for (let i = 0; i < missingIds.length; i += chunkSize) {
          const chunk = missingIds.slice(i, i + chunkSize)
          const res = await getSalesByIds(effectiveDeviceId, chunk)
          if (res.success && res.data) {
            for (const s of (res.data as any[])) {
              cache[Number(s.id)] = s
            }
          }
        }
        setLoadedSalesCache((prev) => ({ ...prev, ...cache }))
      } catch (e) {
        console.error("Failed to fetch missing sales for printing/export:", e)
      }
    }

    return selectedSales.map((id) => cache[id]).filter(Boolean)
  }

  const getEffectivePeriodLabel = (targetCount: number) => {
    if (selectedSales.length > 0) {
      return `${periodLabel} (${targetCount} Selected)`
    }
    return periodLabel
  }

  const handlePrintSummary = async () => {
    if (isGeneratingReport) return
    const isSelected = selectedSales.length > 0
    if (!isSelected && (!displaySales || displaySales.length === 0)) {
      notifyWarning(toast, "No sales found for the selected filters.")
      return
    }

    // Pre-open window immediately to avoid popup blockers when resolving async data
    const printWindow = typeof window !== "undefined" ? window.open("", "_blank") : null
    if (printWindow) {
      printWindow.document.open()
      printWindow.document.write(
        "<!DOCTYPE html><html><head><title>Sales Summary Report</title><style>@media print { body { display: none !important; } }</style></head><body style='font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;padding:32px;color:#334155;text-align:center;'><h2 style='font-size:18px;margin-bottom:8px;'>Generating Sales Summary Report</h2><p style='font-size:14px;color:#64748b;'>Loading report data, please wait a moment...</p></body></html>"
      )
      printWindow.document.close()
    }

    setIsGeneratingReport(true)
    try {
      const targetSales = isSelected ? await resolveSelectedSalesList() : displaySales
      if (!targetSales || targetSales.length === 0) {
        if (printWindow) printWindow.close()
        notifyWarning(toast, isSelected ? "No sales found for the selected orders." : "No sales found for the selected filters.")
        return
      }
      const label = getEffectivePeriodLabel(targetSales.length)
      printSalesSummaryReport(targetSales, label, formatCurrency, printWindow)
      notifySuccess(toast, `Sales summary printable report opened (${targetSales.length} orders).`)
    } catch (err: any) {
      if (printWindow) printWindow.close()
      notifyError(toast, err?.message || "Failed to generate print summary.")
    } finally {
      setIsGeneratingReport(false)
    }
  }

  const handleDownloadPDF = async () => {
    if (isGeneratingReport) return
    const isSelected = selectedSales.length > 0
    if (!isSelected && (!displaySales || displaySales.length === 0)) {
      notifyWarning(toast, "No sales found for the selected filters.")
      return
    }

    setIsGeneratingReport(true)
    try {
      const targetSales = isSelected ? await resolveSelectedSalesList() : displaySales
      if (!targetSales || targetSales.length === 0) {
        notifyWarning(toast, isSelected ? "No sales found for the selected orders." : "No sales found for the selected filters.")
        return
      }
      const label = getEffectivePeriodLabel(targetSales.length)
      await downloadSalesSummaryPDF(targetSales, label, formatCurrency, globalDateRange)
      notifySuccess(toast, `Sales summary PDF report downloaded (${targetSales.length} orders).`)
    } catch (err: any) {
      notifyError(toast, err?.message || "Failed to download PDF report.")
    } finally {
      setIsGeneratingReport(false)
    }
  }

  const handleDownloadExcel = async () => {
    if (isGeneratingReport) return
    const isSelected = selectedSales.length > 0
    if (!isSelected && (!displaySales || displaySales.length === 0)) {
      notifyWarning(toast, "No sales found for the selected filters.")
      return
    }

    setIsGeneratingReport(true)
    try {
      const targetSales = isSelected ? await resolveSelectedSalesList() : displaySales
      if (!targetSales || targetSales.length === 0) {
        notifyWarning(toast, isSelected ? "No sales found for the selected orders." : "No sales found for the selected filters.")
        return
      }
      const label = getEffectivePeriodLabel(targetSales.length)
      downloadSalesSummaryExcel(targetSales, label, globalDateRange)
      notifySuccess(toast, `Sales summary Excel report downloaded (${targetSales.length} orders).`)
    } catch (err: any) {
      notifyError(toast, err?.message || "Failed to download Excel report.")
    } finally {
      setIsGeneratingReport(false)
    }
  }

  const handleDownloadJSON = async () => {
    if (isGeneratingReport) return
    const isSelected = selectedSales.length > 0
    if (!isSelected && (!displaySales || displaySales.length === 0)) {
      notifyWarning(toast, "No sales found for the selected filters.")
      return
    }

    setIsGeneratingReport(true)
    try {
      const targetSales = isSelected ? await resolveSelectedSalesList() : displaySales
      if (!targetSales || targetSales.length === 0) {
        notifyWarning(toast, isSelected ? "No sales found for the selected orders." : "No sales found for the selected filters.")
        return
      }
      const label = getEffectivePeriodLabel(targetSales.length)
      downloadSalesSummaryJSON(targetSales, label, globalDateRange)
      notifySuccess(toast, `Sales summary JSON report downloaded (${targetSales.length} orders).`)
    } catch (err: any) {
      notifyError(toast, err?.message || "Failed to download JSON report.")
    } finally {
      setIsGeneratingReport(false)
    }
  }

  const handleBulkPrintInvoices = async () => {
    if (selectedSales.length === 0) return
    setIsGeneratingReport(true)
    try {
      const fullList = await resolveSelectedSalesList()
      if (fullList.length === 0) return

      for (const sale of fullList) {
        if (sale.items && sale.items.length > 0) {
          printSalesReceipt(sale, sale.items, "INR", {}, false)
        } else {
          const res = await getSaleDetails(sale.id)
          if (res.success && res.data) {
            printSalesReceipt(res.data.sale, res.data.items, "INR", {}, false)
          }
        }
      }
      notifySuccess(toast, `Sent ${fullList.length} invoice(s) to print.`)
    } catch (err: any) {
      notifyError(toast, err?.message || "Failed to print selected invoices.")
    } finally {
      setIsGeneratingReport(false)
    }
  }

  const handleBulkPrintLabels = async () => {
    if (selectedSales.length === 0) return
    setIsGeneratingReport(true)
    try {
      const fullList = await resolveSelectedSalesList()
      if (fullList.length === 0) return
      printBatchJobCards(fullList, "INR")
      notifySuccess(toast, `Opened print window for ${fullList.length} delivery label(s).`)
    } catch (err: any) {
      notifyError(toast, err?.message || "Failed to print labels.")
    } finally {
      setIsGeneratingReport(false)
    }
  }

  const handleBulkPrintJobCards = async () => {
    if (selectedSales.length === 0) return
    setIsGeneratingReport(true)
    try {
      const fullList = await resolveSelectedSalesList()
      const jobCardSales = fullList.filter(isJobCardSale)
      if (jobCardSales.length === 0) {
        notifyWarning(toast, "No Job Card orders selected.")
        return
      }
      printBatchJobCards(jobCardSales, "INR")
      notifySuccess(toast, `Opened print window for ${jobCardSales.length} Job Card(s).`)
    } catch (err: any) {
      notifyError(toast, err?.message || "Failed to print Job Cards.")
    } finally {
      setIsGeneratingReport(false)
    }
  }

  const stickyActionHeaderClass =
    "min-w-[5.5rem] whitespace-nowrap border-l border-slate-200 bg-[#F1F4F9] px-3 py-1.5 text-left"
  const stickyActionCellClass = (rowBg: string) =>
    `min-w-[5.5rem] whitespace-nowrap border-l border-slate-200 px-3 py-1.5 text-right ${rowBg}`

  return (
    <div className="space-y-3 pb-28 sm:pb-6 min-w-0 max-w-full overflow-hidden">
      {/* TYPE FILTER CONTROL BAR */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5 bg-white p-3 rounded-xl border border-slate-200 shadow-2xs">
        <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 p-1 w-full sm:w-auto overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => {
              setTypeFilter("all")
              setPage(1)
              setSelectedSales([])
            }}
            className={cn(
              "px-3 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer whitespace-nowrap shrink-0",
              typeFilter === "all"
                ? "bg-white text-slate-900 shadow-2xs font-extrabold"
                : "text-slate-600 hover:text-slate-900",
            )}
          >
            All Sales ({totalCount})
          </button>
          <button
            type="button"
            onClick={() => {
              setTypeFilter("normal")
              setPage(1)
              setSelectedSales([])
            }}
            className={cn(
              "px-3 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer whitespace-nowrap shrink-0",
              typeFilter === "normal"
                ? "bg-white text-slate-900 shadow-2xs font-extrabold"
                : "text-slate-600 hover:text-slate-900",
            )}
          >
            Normal Sales
          </button>
          <button
            type="button"
            onClick={() => {
              setTypeFilter("job_card")
              setPage(1)
              setSelectedSales([])
            }}
            className={cn(
              "px-3 py-1.5 text-xs font-semibold rounded-md transition-all cursor-pointer whitespace-nowrap shrink-0",
              typeFilter === "job_card"
                ? "bg-white text-slate-900 shadow-2xs font-extrabold"
                : "text-slate-600 hover:text-slate-900",
            )}
          >
            Job Card Sales
          </button>
        </div>

        <div className="text-xs font-medium text-slate-500 hidden sm:block">
          Unified Sales & Order Management
        </div>
      </div>

      {/* OPERATIONAL CARDS */}
      {isPurchaseManager ? (
        <PurchaseManagerKpiCards
          deviceId={deviceId}
          globalDateRange={globalDateRange}
          formatCurrency={formatCurrency}
          activeCard={purchaseManagerCardMode}
          ordersSummary={
            serverCardCounts
              ? {
                  total: serverCardCounts.total,
                  total_amount: serverCardCounts.total_amount ?? totalSalesAmount,
                  orders_to_check: (serverCardCounts as any).orders_to_check ?? 0,
                  orders_to_check_amount: (serverCardCounts as any).orders_to_check_amount ?? 0,
                }
              : undefined
          }
          onOrdersToCheckClick={() => {
            setPurchaseManagerCardMode("orders_to_check")
            setCardFilter("all")
            setPage(1)
          }}
          onTotalOrdersClick={() => {
            setPurchaseManagerCardMode("all_orders")
            setCardFilter("all")
            setPage(1)
          }}
        />
      ) : isLogistics ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {/* LOGISTICS CARD 1 — ORDERS TO DELIVER (DEFAULT ACTIVE) */}
          <button
            type="button"
            onClick={() => {
              setLogisticsCardMode("ready_to_ship")
              setCardFilter("all")
              setPage(1)
            }}
            className={cn(
              "flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all cursor-pointer shadow-xs hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-emerald-400 min-w-0",
              logisticsCardMode === "ready_to_ship" && cardFilter === "all"
                ? "border-emerald-500 bg-emerald-50/90 ring-2 ring-emerald-400/30"
                : "border-slate-200 bg-white hover:border-emerald-300 hover:bg-slate-50/50",
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Orders to Deliver</span>
              <PackageCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-xl font-extrabold text-slate-900 leading-tight">
                  {readyToShipCount} <span className="text-xs font-normal text-slate-500">{readyToShipCount === 1 ? "Order" : "Orders"}</span>
                </div>
              </div>
              {logisticsCardMode === "ready_to_ship" && cardFilter === "all" && (
                <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full border border-emerald-200 shrink-0">
                  Orders to Deliver
                </span>
              )}
            </div>
          </button>

          {/* LOGISTICS CARD 2 — TOTAL ORDERS (CLICK SHOWS ALL ORDERS) */}
          <button
            type="button"
            onClick={() => {
              setLogisticsCardMode("all_orders")
              setCardFilter("all")
              setPage(1)
            }}
            className={cn(
              "flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all cursor-pointer shadow-xs hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-violet-400 min-w-0",
              logisticsCardMode === "all_orders" && cardFilter === "all"
                ? "border-violet-500 bg-violet-50/90 ring-2 ring-violet-400/30"
                : "border-slate-200 bg-white hover:border-violet-300 hover:bg-slate-50/50",
            )}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[11px] font-bold uppercase tracking-wider text-violet-700">Total Orders</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    setIsBreakdownModalOpen(true)
                  }}
                  title="View sales breakdown"
                  className="p-0.5 rounded-full hover:bg-violet-200/60 text-violet-600 hover:text-violet-800 transition-colors cursor-pointer"
                >
                  <Info className="h-3.5 w-3.5" />
                </button>
              </div>
              <Package className="h-4 w-4 text-violet-600 shrink-0" />
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-xl font-extrabold text-slate-900 leading-tight">
                  {totalOrderCount} <span className="text-xs font-normal text-slate-500">{totalOrderCount === 1 ? "Order" : "Orders"}</span>
                </div>
              </div>
              {logisticsCardMode === "all_orders" && cardFilter === "all" && (
                <span className="text-[10px] font-bold text-violet-700 bg-violet-100 px-2 py-0.5 rounded-full border border-violet-200 shrink-0">
                  All Orders
                </span>
              )}
            </div>
          </button>

          {/* LOGISTICS CARD 3 — PENDING ORDERS */}
          <button
            type="button"
            onClick={() => {
              setLogisticsCardMode("ready_to_ship")
              setCardFilter("pending")
              setPage(1)
            }}
            className={cn(
              "flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all cursor-pointer shadow-xs hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-amber-400 min-w-0",
              cardFilter === "pending"
                ? "border-amber-500 bg-amber-50/90 ring-2 ring-amber-400/30"
                : "border-slate-200 bg-white hover:border-amber-300 hover:bg-slate-50/50",
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700">Pending Orders</span>
              <Clock className="h-4 w-4 text-amber-600 shrink-0" />
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-xl font-extrabold text-slate-900 leading-tight">
                  {pendingCount} <span className="text-xs font-normal text-slate-500">{pendingCount === 1 ? "Order" : "Orders"}</span>
                </div>
              </div>
              {cardFilter === "pending" && (
                <span className="text-[10px] font-bold text-amber-800 bg-amber-200 px-2 py-0.5 rounded-full border border-amber-300 shrink-0">
                  Active Filter
                </span>
              )}
            </div>
          </button>

          {/* LOGISTICS CARD 4 — DIRECT ORDERS */}
          <button
            type="button"
            onClick={() => {
              setLogisticsCardMode("ready_to_ship")
              setCardFilter("direct")
              setPage(1)
            }}
            className={cn(
              "flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all cursor-pointer shadow-xs hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-400 min-w-0",
              cardFilter === "direct"
                ? "border-blue-500 bg-blue-50/90 ring-2 ring-blue-400/30"
                : "border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/50",
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700">Direct Orders</span>
              <Truck className="h-4 w-4 text-blue-600 shrink-0" />
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-xl font-extrabold text-slate-900 leading-tight">
                  {directCount} <span className="text-xs font-normal text-slate-500">{directCount === 1 ? "Order" : "Orders"}</span>
                </div>
              </div>
              {cardFilter === "direct" && (
                <span className="text-[10px] font-bold text-blue-800 bg-blue-100 px-2 py-0.5 rounded-full border border-blue-200 shrink-0">
                  Active Filter
                </span>
              )}
            </div>
          </button>

          {/* LOGISTICS CARD 5 — CRITICAL ORDERS */}
          <button
            type="button"
            onClick={() => {
              setLogisticsCardMode("ready_to_ship")
              setCardFilter("critical")
              setPage(1)
            }}
            className={cn(
              "flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all cursor-pointer shadow-xs hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-rose-400 min-w-0",
              cardFilter === "critical"
                ? "border-rose-500 bg-rose-50/90 ring-2 ring-rose-400/30"
                : "border-slate-200 bg-white hover:border-rose-300 hover:bg-slate-50/50",
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-rose-700">Critical Orders</span>
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-xl font-extrabold text-slate-900 leading-tight">
                  {criticalCount} <span className="text-xs font-normal text-slate-500">{criticalCount === 1 ? "Order" : "Orders"}</span>
                </div>
              </div>
              {cardFilter === "critical" && (
                <span className="text-[10px] font-bold text-rose-800 bg-rose-100 px-2 py-0.5 rounded-full border border-rose-200 shrink-0">
                  Active Filter
                </span>
              )}
            </div>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {/* CARD 1 — TOTAL SALES */}
        <button
          type="button"
          onClick={() => {
            setCardFilter("all")
            setPage(1)
          }}
          className={cn(
            "flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all cursor-pointer shadow-xs hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-violet-400 min-w-0",
            cardFilter === "all"
              ? "border-violet-500 bg-violet-50/90 ring-2 ring-violet-400/30"
              : "border-slate-200 bg-white hover:border-violet-300 hover:bg-slate-50/50",
          )}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[11px] font-bold uppercase tracking-wider text-violet-700">Total Sales</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  setIsBreakdownModalOpen(true)
                }}
                title="View sales breakdown"
                className="p-0.5 rounded-full hover:bg-violet-200/60 text-violet-600 hover:text-violet-800 transition-colors cursor-pointer"
              >
                <Info className="h-3.5 w-3.5" />
              </button>
            </div>
            <ShoppingCart className="h-4 w-4 text-violet-600 shrink-0" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 min-w-0">
            <div className="min-w-0">
              <div className="text-xl font-extrabold text-slate-900 leading-tight">
                {totalOrderCount} <span className="text-xs font-normal text-slate-500">{totalOrderCount === 1 ? "Order" : "Orders"}</span>
              </div>
              <div className="text-xs font-semibold text-violet-700 mt-0.5 truncate">
                {formatCurrency(totalSalesAmount)}
              </div>
            </div>
            {cardFilter === "all" && (
              <span className="text-[10px] font-bold text-violet-700 bg-violet-100 px-2 py-0.5 rounded-full border border-violet-200 shrink-0">
                All Orders
              </span>
            )}
          </div>
        </button>

        {/* CARD 2 — PENDING ORDERS */}
        <button
          type="button"
          onClick={() => {
            setCardFilter("pending")
            setPage(1)
          }}
          className={cn(
            "flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all cursor-pointer shadow-xs hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-amber-400 min-w-0",
            cardFilter === "pending"
              ? "border-amber-500 bg-amber-50/90 ring-2 ring-amber-400/30"
              : "border-slate-200 bg-white hover:border-amber-300 hover:bg-slate-50/50",
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700">Pending Orders</span>
            <Clock className="h-4 w-4 text-amber-600 shrink-0" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 min-w-0">
            <div className="min-w-0">
              <div className="text-xl font-extrabold text-slate-900 leading-tight">
                {pendingCount} <span className="text-xs font-normal text-slate-500">{pendingCount === 1 ? "Order" : "Orders"}</span>
              </div>
              <div className="text-xs font-semibold text-amber-700 mt-0.5 truncate">
                {formatCurrency(pendingSalesAmount)}
              </div>
            </div>
            {cardFilter === "pending" && (
              <span className="text-[10px] font-bold text-amber-800 bg-amber-200 px-2 py-0.5 rounded-full border border-amber-300 shrink-0">
                Active Filter
              </span>
            )}
          </div>
        </button>

        {/* CARD 3 — CRITICAL ORDERS */}
        <button
          type="button"
          onClick={() => {
            setCardFilter("critical")
            setPage(1)
          }}
          className={cn(
            "flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all cursor-pointer shadow-xs hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-rose-400 min-w-0",
            cardFilter === "critical"
              ? "border-rose-500 bg-rose-50/90 ring-2 ring-rose-400/30"
              : "border-slate-200 bg-white hover:border-rose-300 hover:bg-slate-50/50",
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-rose-700">Critical Orders</span>
            <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2 min-w-0">
            <div className="min-w-0">
              <div className="text-xl font-extrabold text-slate-900 leading-tight">
                {criticalCount} <span className="text-xs font-normal text-slate-500">{criticalCount === 1 ? "Order" : "Orders"}</span>
              </div>
              <div className="text-xs font-semibold text-rose-700 mt-0.5 truncate">
                {formatCurrency(criticalSalesAmount)}
              </div>
            </div>
            {cardFilter === "critical" && (
              <span className="text-[10px] font-bold text-rose-800 bg-rose-200 px-2 py-0.5 rounded-full border border-rose-300 shrink-0">
                Active Filter
              </span>
            )}
          </div>
        </button>
      </div>
      )}

      {/* BULK ACTION TOOLBAR */}
      {selectedSales.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-300 bg-violet-50 p-3 shadow-xs min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-violet-900">
              {selectedSales.length} {selectedSales.length === 1 ? "order" : "orders"} selected
            </span>
            {allMatchingIds.length > selectedSales.length && (
              <button
                type="button"
                onClick={() => setSelectedSales(allMatchingIds)}
                className="text-xs font-semibold text-violet-700 hover:text-violet-950 underline ml-1 cursor-pointer"
              >
                Select all {allMatchingIds.length} orders
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedSales([])}
              className="text-xs font-semibold text-violet-700 hover:text-violet-950 underline ml-1 cursor-pointer"
            >
              Clear selection
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs gap-1.5 bg-white border-violet-300 hover:bg-violet-100 text-violet-900 font-medium flex-1 sm:flex-initial"
              onClick={handleBulkPrintInvoices}
              disabled={isFetchingServer || isGeneratingReport}
            >
              <Printer className="h-3.5 w-3.5 text-violet-600" />
              Print Invoices ({selectedSales.length})
            </Button>

            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs gap-1.5 bg-white border-violet-300 hover:bg-violet-100 text-violet-900 font-medium flex-1 sm:flex-initial"
              onClick={handleBulkPrintLabels}
              disabled={isFetchingServer || isGeneratingReport}
            >
              <Printer className="h-3.5 w-3.5 text-violet-600" />
              Print Labels ({selectedSales.length})
            </Button>

            {selectedJobCardCount > 0 && (
              <Button
                size="sm"
                className="h-8 text-xs gap-1.5 bg-violet-600 hover:bg-violet-700 text-white font-medium flex-1 sm:flex-initial"
                onClick={handleBulkPrintJobCards}
                disabled={isFetchingServer || isGeneratingReport}
              >
                <Printer className="h-3.5 w-3.5" />
                Print Job Cards ({selectedJobCardCount})
              </Button>
            )}
          </div>
        </div>
      )}

      {/* MAIN CONTENT CONTAINER */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-card">
        {/* HEADER CONTROLS BAR */}
        <div className="flex flex-col gap-2.5 border-b border-slate-200 bg-[#F1F4F9] p-3 sm:px-4">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
            {/* SEARCH INPUT */}
            <div className="relative w-full sm:w-72 min-w-0">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={activeSearchTerm}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="Search sales, customer, product..."
                aria-label="Global sale search"
                className="h-8 w-full rounded-lg border border-slate-200 bg-white py-1 pl-8 pr-7 text-xs outline-none transition focus:border-violet-400 focus:ring-2 focus:ring-violet-100"
              />
              {activeSearchTerm ? (
                <button
                  type="button"
                  onClick={() => handleSearchChange("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            {/* DATE NAVIGATOR */}
            <div className="flex items-center justify-between sm:justify-end gap-1 bg-white p-1 rounded-lg border border-slate-200 shrink-0">
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0"
                onClick={onPreviousMonth}
                aria-label="Previous month"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </Button>
              <span className="min-w-[6.5rem] sm:min-w-[8.5rem] text-center text-xs font-semibold text-slate-800 truncate px-1">
                {periodLabel}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0"
                onClick={onNextMonth}
                disabled={!canGoNextMonth}
                aria-label="Next month"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
              {!isCurrentMonth ? (
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs shrink-0" onClick={onCurrentMonth}>
                  This month
                </Button>
              ) : null}
            </div>
          </div>

          {serverError && displaySales.length > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
              <span>{serverError}. Showing previously loaded rows.</span>
              <Button variant="outline" size="sm" className="h-6 text-xs" onClick={() => fetchServerSales()}>
                Retry
              </Button>
            </div>
          )}

          {/* ACTION BUTTONS ROW */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/60">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-xs font-medium text-slate-600">
                {deviceId ? (
                  `Showing ${displaySales.length > 0 ? (page - 1) * pageSize + 1 : 0}–${Math.min(
                    page * pageSize,
                    totalCount,
                  )} of ${totalCount}`
                ) : (
                  `${displaySales.length} of ${totalCount}`
                )}
              </span>
              {!onlyPosUpdated && !isLogistics && pendingSalesCount > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                  <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse" />
                  {pendingSalesCount} Pending
                </span>
              )}

              {/* SLIDING FILTER PILL: All Sales | Walk in | Courier | Pending Payments */}
              <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-100/90 p-0.5 shadow-2xs">
                <button
                  type="button"
                  onClick={() => {
                    setTypeOfSaleFilter("all")
                    setPage(1)
                    setSelectedSales([])
                  }}
                  className={cn(
                    "px-2.5 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer whitespace-nowrap",
                    typeOfSaleFilter === "all"
                      ? "bg-white text-slate-900 shadow-2xs font-bold"
                      : "text-slate-600 hover:text-slate-900",
                  )}
                >
                  All Sales
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTypeOfSaleFilter("walk in")
                    setPage(1)
                    setSelectedSales([])
                  }}
                  className={cn(
                    "px-2.5 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer whitespace-nowrap",
                    typeOfSaleFilter === "walk in"
                      ? "bg-white text-slate-900 shadow-2xs font-bold"
                      : "text-slate-600 hover:text-slate-900",
                  )}
                >
                  Walk in
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTypeOfSaleFilter("pre delivery")
                    setPage(1)
                    setSelectedSales([])
                  }}
                  className={cn(
                    "px-2.5 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer whitespace-nowrap",
                    typeOfSaleFilter === "pre delivery"
                      ? "bg-white text-slate-900 shadow-2xs font-bold"
                      : "text-slate-600 hover:text-slate-900",
                  )}
                >
                  Pre Delivery
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTypeOfSaleFilter("cash on delivery")
                    setPage(1)
                    setSelectedSales([])
                  }}
                  className={cn(
                    "px-2.5 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer whitespace-nowrap",
                    typeOfSaleFilter === "cash on delivery"
                      ? "bg-white text-slate-900 shadow-2xs font-bold"
                      : "text-slate-600 hover:text-slate-900",
                  )}
                >
                  Cash On Delivery
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTypeOfSaleFilter("pending_payments")
                    setPage(1)
                    setSelectedSales([])
                  }}
                  className={cn(
                    "px-2.5 py-1 text-xs font-semibold rounded-md transition-all cursor-pointer whitespace-nowrap",
                    typeOfSaleFilter === "pending_payments"
                      ? "bg-white text-slate-900 shadow-2xs font-bold"
                      : "text-slate-600 hover:text-slate-900",
                  )}
                >
                  Pending Payments
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
              {onRefreshSales && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs font-medium bg-white hover:bg-slate-50 border-slate-200 text-slate-700 shadow-2xs"
                  onClick={() => {
                    fetchServerSales()
                  }}
                  disabled={isFetchingServer}
                  title="Refresh sales list"
                >
                  <RotateCcw className={`h-3.5 w-3.5 ${isFetchingServer ? "animate-spin" : ""}`} />
                  <span>Refresh</span>
                </Button>
              )}

              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs font-medium bg-white hover:bg-slate-50 border-slate-200 text-slate-700 shadow-2xs"
                onClick={handlePrintSummary}
                disabled={isFetchingServer || isGeneratingReport}
                title={
                  selectedSales.length > 0
                    ? `View and print Sales Summary Report for ${selectedSales.length} selected orders`
                    : "View and print Sales Summary Report"
                }
              >
                {isGeneratingReport ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" />
                ) : (
                  <Printer className="h-3.5 w-3.5 text-slate-600" />
                )}
                <span>Summary{selectedSales.length > 0 ? ` (${selectedSales.length})` : ""}</span>
              </Button>

              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs font-medium bg-white hover:bg-slate-50 border-slate-200 text-slate-700 shadow-2xs"
                onClick={handleDownloadPDF}
                disabled={isFetchingServer || isGeneratingReport}
                title={
                  selectedSales.length > 0
                    ? `Download Sales Summary PDF Report for ${selectedSales.length} selected orders`
                    : "Download Sales Summary PDF Report"
                }
              >
                {isGeneratingReport ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" />
                ) : (
                  <Download className="h-3.5 w-3.5 text-slate-600" />
                )}
                <span>PDF{selectedSales.length > 0 ? ` (${selectedSales.length})` : ""}</span>
              </Button>

              <Button
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 px-2.5 text-xs font-medium bg-white hover:bg-slate-50 border-slate-200 text-slate-700 shadow-2xs"
                onClick={handleDownloadExcel}
                disabled={isFetchingServer || isGeneratingReport}
                title={
                  selectedSales.length > 0
                    ? `Download Sales Summary Excel / CSV Report for ${selectedSales.length} selected orders`
                    : "Download Sales Summary Excel / CSV Report"
                }
              >
                {isGeneratingReport ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" />
                ) : (
                  <Download className="h-3.5 w-3.5 text-emerald-600" />
                )}
                <span>Excel{selectedSales.length > 0 ? ` (${selectedSales.length})` : ""}</span>
              </Button>

              {isAdmin && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs font-medium bg-white hover:bg-slate-50 border-slate-200 text-slate-700 shadow-2xs"
                  onClick={handleDownloadJSON}
                  disabled={isFetchingServer || isGeneratingReport}
                  title={
                    selectedSales.length > 0
                      ? `Download Sales Summary JSON Report for ${selectedSales.length} selected orders`
                      : "Download Sales Summary JSON Report"
                  }
                >
                  {isGeneratingReport ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" />
                  ) : (
                    <Download className="h-3.5 w-3.5 text-blue-600" />
                  )}
                  <span>JSON{selectedSales.length > 0 ? ` (${selectedSales.length})` : ""}</span>
                </Button>
              )}

              <Button
                size="sm"
                className="h-7 gap-1.5 px-3 text-xs font-semibold bg-violet-600 hover:bg-violet-700 text-white shadow-2xs"
                onClick={() => setIsCreateJobCardOpen(true)}
                title="Create a new Job Card"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Job Card</span>
              </Button>

              {activeFilterCount > 0 || cardFilter !== "all" || typeFilter !== "all" ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={clearAllFilters}
                  className="h-7 px-2 text-xs text-rose-600 hover:text-rose-800"
                >
                  Clear Filters
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        {/* DATA CONTAINER: DESKTOP TABLE & MOBILE CARDS */}
        <div className="relative min-w-0">
          {isFetchingServer && (
            <div className="absolute inset-0 bg-white/60 z-30 flex items-center justify-center backdrop-blur-[1px]">
              <div className="flex items-center gap-2 bg-white px-4 py-2 rounded-lg border border-slate-200 shadow-md text-xs font-semibold text-slate-700">
                <Loader2 className="h-4 w-4 animate-spin text-violet-600" /> Loading sales...
              </div>
            </div>
          )}

          {/* DESKTOP TABLE VIEW (>= 1024px) */}
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-700">
              <thead className="bg-[#F1F4F9] text-[11px] font-bold uppercase tracking-wider text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="whitespace-nowrap px-2 py-1.5 text-center w-10">
                    <input
                      type="checkbox"
                      ref={(el) => {
                        if (el) {
                          el.indeterminate =
                            selectedSales.length > 0 && selectedSales.length < allMatchingIds.length
                        }
                      }}
                      className="h-4 w-4 rounded border-gray-300 text-violet-600 focus:ring-violet-600 cursor-pointer"
                      checked={allMatchingIds.length > 0 && selectedSales.length === allMatchingIds.length}
                      onChange={() => {
                        if (allMatchingIds.length > 0 && selectedSales.length === allMatchingIds.length) {
                          setSelectedSales([])
                        } else {
                          setSelectedSales(allMatchingIds)
                        }
                      }}
                      title={
                        allMatchingIds.length > 0 && selectedSales.length === allMatchingIds.length
                          ? "Deselect all orders"
                          : `Select all ${allMatchingIds.length} orders across all pages`
                      }
                    />
                  </th>
                  <th className="whitespace-nowrap px-1 py-1.5 text-center w-8"></th>
                  <th className="whitespace-nowrap px-2 py-1.5 text-xs font-bold text-slate-600 text-center">#</th>
                  {headerCell("saleId", "Order #")}
                  {!isPurchaseManager && !isLogistics && headerCell("status", "Status")}
                  {headerCell("delivery", "Delivery Status")}
                  {headerCell("date", "Date & Time")}
                  {headerCell("customer", "Customer")}
                  {headerCell("staff", "Staff Member")}
                  {!isPurchaseManager && !isLogistics && headerCell("payment", "Payment")}
                  {!isPurchaseManager && !isLogistics && headerCell("total", "Total", "right")}
                  {!isPurchaseManager && !isLogistics && headerCell("received", "Received", "right")}
                  {!isPurchaseManager && !isLogistics && headerCell("balance", "Balance", "right")}
                  {canShowActions && <th className={stickyActionHeaderClass}>Action</th>}
                </tr>
              </thead>
              <tbody className={isFetchingServer && hasFetchedServer ? "opacity-60 transition-opacity" : "transition-opacity"}>
                {!hasFetchedServer ? (
                  <tr>
                    <td colSpan={tableColSpan}>
                      <TableSkeleton />
                    </td>
                  </tr>
                ) : serverError && displaySales.length === 0 ? (
                  <tr>
                    <td colSpan={tableColSpan} className="px-4 py-8 text-center text-sm text-rose-600">
                      {serverError}
                      <Button variant="outline" size="sm" className="ml-3 h-7 text-xs" onClick={() => fetchServerSales()}>
                        Retry
                      </Button>
                    </td>
                  </tr>
                ) : displaySales.length === 0 ? (
                  <tr>
                    <td colSpan={tableColSpan} className="px-4 py-12 text-center text-sm text-muted-foreground">
                      {debouncedSearch || cardFilter !== "all" || typeFilter !== "all"
                        ? "No sales match the current filters"
                        : `No sales found for ${periodLabel}`}
                    </td>
                  </tr>
                ) : (
                  displaySales.flatMap((rawSale, index) => {
                    const sale = expandedCache[rawSale.id] ? { ...rawSale, ...expandedCache[rawSale.id] } : rawSale
                    const remaining = getRemainingAmount(sale)
                    const received =
                      sale.payment_status === "Paid" || sale.payment_status === "Completed"
                        ? Number(sale.total_amount || 0)
                        : Number(sale.received_amount || 0)

                    const isCancelledOrReturned =
                      sale.status === "Cancelled" ||
                      sale.payment_status?.toLowerCase() === "cancelled" ||
                      sale.delivery_status === "Returned" ||
                      sale.delivery_status?.toLowerCase() === "returned"

                    const paymentStatusLower = (sale.payment_status || "").toLowerCase()
                    const deliveryStatusLower = (sale.delivery_status || "").toLowerCase()
                    const saleStatusLower = (sale.status || "").toLowerCase()

                    let statusClass: "default" | "red" | "blue" | "green" = "default"

                    if (isCancelledOrReturned) {
                      // Cancelled / Returned -> Red
                      statusClass = "red"
                    } else if (
                      paymentStatusLower === "paid" ||
                      paymentStatusLower === "completed" ||
                      deliveryStatusLower.includes("deliver") ||
                      deliveryStatusLower.includes("complete")
                    ) {
                      // 2. Green / Emerald: As same as now (Paid / Completed / Delivered)
                      statusClass = "green"
                    } else if (
                      paymentStatusLower === "cod" ||
                      paymentStatusLower === "credit" ||
                      saleStatusLower === "credit" ||
                      saleStatusLower === "cod"
                    ) {
                      // 3. Red: Payment status COD or Credit
                      statusClass = "red"
                    } else if (
                      paymentStatusLower === "partial" ||
                      saleStatusLower === "partial"
                    ) {
                      // 4. Blue: Payment status Partial
                      statusClass = "blue"
                    } else {
                      // 1. Grey / White: Payment status Pending or delivery status pending (no amber/orange)
                      statusClass = "default"
                    }

                    const isDirect = (sale.delivery_status || "").trim().toLowerCase() === "direct"
                    const hasCourierService = Boolean(sale.courier_service_name && sale.courier_service_name.trim())
                    const hasSupplier = Boolean(sale.dropship_supplier && sale.dropship_supplier.trim())
                    const isDirectIncomplete = isDirect && (!hasCourierService || !hasSupplier)
                    const isDirectOrder = isDirect
                    const isJobCard = isJobCardSale(sale)
                    const isCourier =
                      ["pre delivery", "cash on delivery"].includes((sale.type_of_sale || "").trim().toLowerCase()) ||
                      (sale.fulfillment_type || "").trim().toLowerCase() === "ship" ||
                      Number(sale.courier_paid_extra) > 0
                    const isJobCardCourier = isJobCard && isCourier
                    const canMoveToDirect = (!isDirectOrder && isJobCardCourier) || (isDirectOrder && (!hasCourierService || !hasSupplier))

                    let baseBgClass =
                      index % 2 === 0
                        ? "bg-white hover:bg-slate-100 text-slate-800"
                        : "bg-slate-50 hover:bg-slate-100 text-slate-800"
                    let borderLeftClass = ""

                    if (isPurchaseManager) {
                      if (purchaseManagerCardMode === "all_orders") {
                        const dStatusLower = (sale.delivery_status || "").trim().toLowerCase()
                        const isReturned =
                          dStatusLower === "returned" ||
                          saleStatusLower === "returned" ||
                          sale.status === "Returned" ||
                          isCancelledOrReturned
                        const isDelivered =
                          dStatusLower === "delivered" ||
                          dStatusLower === "completed" ||
                          dStatusLower === "complete"
                        const isOrangeStatus =
                          dStatusLower === "direct" ||
                          dStatusLower === "shipped" ||
                          dStatusLower === "shipping"

                        if (isReturned) {
                          baseBgClass = "bg-rose-100 text-rose-950 hover:bg-rose-200 font-medium"
                          borderLeftClass = "border-l-4 border-l-rose-500"
                        } else if (isDelivered) {
                          baseBgClass = "bg-emerald-100 text-emerald-950 hover:bg-emerald-200 font-medium"
                          borderLeftClass = "border-l-4 border-l-emerald-500"
                        } else if (isOrangeStatus) {
                          baseBgClass = "bg-amber-100 text-amber-950 hover:bg-amber-200 font-medium"
                          borderLeftClass = "border-l-4 border-l-amber-500"
                        } else {
                          baseBgClass =
                            index % 2 === 0
                              ? "bg-white hover:bg-slate-100 text-slate-800"
                              : "bg-slate-50 hover:bg-slate-100 text-slate-800"
                          borderLeftClass = ""
                        }
                      } else {
                        // purchaseManagerCardMode === "orders_to_check"
                        if (isDirectIncomplete) {
                          baseBgClass = "bg-amber-100 text-amber-950 hover:bg-amber-200 font-medium"
                          borderLeftClass = "border-l-4 border-l-amber-500"
                        } else {
                          // In Purchase Manager, normal rows have no special color (clean alternating white/slate)
                          baseBgClass =
                            index % 2 === 0
                              ? "bg-white hover:bg-slate-100 text-slate-800"
                              : "bg-slate-50 hover:bg-slate-100 text-slate-800"
                          borderLeftClass = ""
                        }
                      }
                    } else if (isLogistics) {
                      const deliveryStatusLower = (sale.delivery_status || "").trim().toLowerCase()
                      const isReturned =
                        deliveryStatusLower === "returned" ||
                        saleStatusLower === "returned" ||
                        sale.status === "Returned" ||
                        isCancelledOrReturned
                      const isDelivered =
                        deliveryStatusLower === "delivered" ||
                        deliveryStatusLower === "completed" ||
                        deliveryStatusLower === "complete"

                      if (isReturned) {
                        // Returned orders in logistics: Red
                        baseBgClass = "bg-rose-100 text-rose-950 hover:bg-rose-200 font-medium"
                        borderLeftClass = "border-l-4 border-l-rose-500"
                      } else if (isDelivered) {
                        // Delivered orders in logistics: Green
                        baseBgClass = "bg-emerald-100 text-emerald-950 hover:bg-emerald-200 font-medium"
                        borderLeftClass = "border-l-4 border-l-emerald-500"
                      } else {
                        const tier = getLogisticsDeliveryTier(sale)
                        if (tier === 1) {
                          // In-progress / new orders: NO color (neutral)
                          baseBgClass =
                            index % 2 === 0
                              ? "bg-white hover:bg-slate-100 text-slate-800"
                              : "bg-slate-50 hover:bg-slate-100 text-slate-800"
                          borderLeftClass = ""
                        } else if (tier === 2) {
                          // Shipped but missing courier service or genuine tracking ID: Saffron / Amber / Orange
                          baseBgClass = "bg-amber-100 text-amber-950 hover:bg-amber-200 font-medium"
                          borderLeftClass = "border-l-4 border-l-amber-500"
                        } else if (tier === 3) {
                          // Shipped and completely updated with courier and tracking ID: Green
                          baseBgClass = "bg-emerald-100 text-emerald-950 hover:bg-emerald-200 font-medium"
                          borderLeftClass = "border-l-4 border-l-emerald-500"
                        }
                      }
                    } else {
                      if (statusClass === "red") {
                        baseBgClass = "bg-rose-100 text-rose-950 hover:bg-rose-200 font-medium"
                        borderLeftClass = "border-l-4 border-l-rose-500"
                      } else if (statusClass === "blue") {
                        baseBgClass = "bg-blue-100 text-blue-950 hover:bg-blue-200 font-medium"
                        borderLeftClass = "border-l-4 border-l-blue-500"
                      } else if (statusClass === "green") {
                        baseBgClass = "bg-emerald-100 text-emerald-950 hover:bg-emerald-200 font-medium"
                        borderLeftClass = "border-l-4 border-l-emerald-500"
                      }
                    }

                    const isSelected = selectedSales.includes(sale.id)
                    const isExpanded = expandedSaleId === sale.id
                    const rowClass = `${baseBgClass} ${borderLeftClass} ${isSelected ? "bg-violet-100" : ""}`
                    const profitAmount = getSaleProfit(sale)

                    const mainRow = (
                      <tr
                        key={sale.id}
                        onClick={() => toggleExpandRow(sale.id)}
                        className={`group cursor-pointer border-b border-slate-200 transition-colors ${rowClass}`}
                        title="Click to view order details"
                      >
                        <td className="whitespace-nowrap px-2 py-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded border-gray-300 text-violet-600 focus:ring-violet-600 cursor-pointer"
                            checked={isSelected}
                            onChange={() => {
                              setSelectedSales((prev) =>
                                prev.includes(sale.id) ? prev.filter((id) => id !== sale.id) : [...prev, sale.id],
                              )
                            }}
                          />
                        </td>
                        <td className="whitespace-nowrap px-1 py-1.5 text-center" onClick={(e) => e.stopPropagation()}>
                          {isPurchaseManager || isLogistics ? (
                            <button
                              type="button"
                              className="h-6 w-6 inline-flex items-center justify-center text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200/60 transition-colors cursor-pointer"
                              onClick={() => toggleExpandRow(sale.id)}
                              title={isExpanded ? "Collapse details" : "Expand details"}
                            >
                              {isExpanded ? (
                                <ChevronUp className="h-4 w-4 text-violet-700" />
                              ) : (
                                <ChevronDown className="h-4 w-4" />
                              )}
                            </button>
                          ) : showViewModal ? (
                            <button
                              type="button"
                              className="h-6 w-6 inline-flex items-center justify-center text-slate-400 hover:text-violet-700 rounded hover:bg-slate-200/60 transition-colors cursor-pointer"
                              onClick={(e) => {
                                e.stopPropagation()
                                onViewSale(sale)
                              }}
                              title="Open order modal"
                            >
                              <Eye className="h-4 w-4" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="h-6 w-6 inline-flex items-center justify-center text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200/60 transition-colors cursor-pointer"
                              onClick={() => toggleExpandRow(sale.id)}
                              title={isExpanded ? "Collapse details" : "Expand details"}
                            >
                              {isExpanded ? (
                                <ChevronUp className="h-4 w-4 text-violet-700" />
                              ) : (
                                <ChevronDown className="h-4 w-4" />
                              )}
                            </button>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1.5 text-xs text-muted-foreground text-center">
                          {!sale.is_pos_updated && (
                            <span className="text-red-600 font-bold mr-1 text-base leading-none" title="POS Not Updated">!</span>
                          )}
                          {(page - 1) * pageSize + index + 1}
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 font-semibold text-slate-800">
                          <div className="flex flex-col gap-0.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold text-blue-700 flex items-center gap-1">
                                #{sale.id}
                                {!isPurchaseManager && !isLogistics && (
                                  isExpanded ? (
                                    <ChevronUp className="h-3 w-3 text-violet-700" />
                                  ) : (
                                    <ChevronDown className="h-3 w-3 text-slate-400 opacity-60 group-hover:opacity-100 transition-opacity" />
                                  )
                                )}
                              </span>
                              {isJobCard ? (
                                <span className="inline-flex items-center rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-800 border border-blue-200">
                                  JOB CARD
                                </span>
                              ) : (
                                <span className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 border border-slate-200">
                                  NORMAL
                                </span>
                              )}
                              {(() => {
                                const t = (sale.type_of_sale || "walk in").trim().toLowerCase()
                                if (t === "cash on delivery") {
                                  return (
                                    <span className="inline-flex items-center rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-bold text-orange-800 border border-orange-200">
                                      CASH ON DELIVERY
                                    </span>
                                  )
                                }
                                if (t === "pre delivery") {
                                  return (
                                    <span className="inline-flex items-center rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-800 border border-sky-200">
                                      PRE DELIVERY
                                    </span>
                                  )
                                }
                                return (
                                  <span className="inline-flex items-center rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-bold text-gray-700 border border-gray-200">
                                    WALK-IN
                                  </span>
                                )
                              })()}
                              {(sale.source === "ECOMMERCE" || sale.external_order_id) && (
                                <span className="inline-flex items-center rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-800 border border-purple-200">
                                  ECOM
                                </span>
                              )}
                              {Number(sale.total_returned_qty) > 0 || Number(sale.return_count) > 0 ? (
                                <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 border border-amber-300">
                                  <RotateCcw className="h-2.5 w-2.5" />
                                  PARTIAL RETURN
                                </span>
                              ) : null}
                            </div>
                            {sale.tracking_id && (
                              <span className="text-[11px] font-mono font-semibold text-blue-700">
                                {sale.tracking_id}
                              </span>
                            )}
                            {sale.external_order_id && (
                              <span className="text-[11px] font-mono font-semibold text-purple-700">
                                {sale.external_order_id}
                              </span>
                            )}
                          </div>
                        </td>
                        {!isPurchaseManager && !isLogistics && (
                          <td className="whitespace-nowrap px-3 py-1.5" onClick={(e) => {
                            const isReturned = sale.status === "Returned" || sale.delivery_status?.toLowerCase() === "returned"
                            if (isReturned && sale.payment_status?.toLowerCase() === "pending") {
                              e.stopPropagation()
                              setReturnPaymentSale(sale)
                            }
                          }}>
                            {(() => {
                              const isReturned = sale.status === "Returned" || sale.delivery_status?.toLowerCase() === "returned"
                              if (isReturned && sale.payment_status?.toLowerCase() === "pending") {
                                return (
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 hover:bg-amber-200 px-2 py-0.5 text-[11px] font-bold text-amber-900 cursor-pointer transition-all hover:scale-105 shadow-2xs select-none"
                                    title="Click to process return refund"
                                  >
                                    <RotateCcw className="h-2.5 w-2.5 text-amber-700" />
                                    Pending
                                  </span>
                                )
                              }
                              if (sale.payment_status?.toLowerCase() === "returned" || isReturned) {
                                return (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-red-300 bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-800">
                                    <RotateCcw className="h-2.5 w-2.5 text-red-600" />
                                    Returned
                                  </span>
                                )
                              }
                              return <SaleStatusBadge status={getSaleStatusLabel(sale)} />
                            })()}
                          </td>
                        )}
                        <td className="whitespace-nowrap px-3 py-1.5" onClick={(e) => e.stopPropagation()}>
                          <DeliveryStatusSelect
                            saleId={sale.id}
                            deviceId={sale.device_id || deviceId || 0}
                            currentStatus={sale.delivery_status || "Pending"}
                            customerName={sale.customer_name}
                            customerPhone={sale.customer_phone || sale.customer_phone_override}
                            trackingId={sale.tracking_id}
                            orderNumber={sale.id}
                            paymentStatus={sale.payment_status}
                            isJobCard={isJobCard}
                            userRole="admin"
                            onStatusChange={(newStatus) => handleDeliveryStatusChange(sale.id, newStatus)}
                            onOpenFulfillment={() => openFulfillmentModal(sale, "Shipped")}
                            onOpenMoveToDirect={() => setMoveToDirectSale(sale)}
                            sale={sale}
                          />
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5 text-slate-700">
                          <div className="flex flex-col">
                            <span className="font-medium text-slate-800">{format(parseSaleDateTime(sale), "dd-MM-yyyy")}</span>
                            <span className="text-[11px] text-slate-500 font-normal">{format(parseSaleDateTime(sale), "hh:mm a")}</span>
                          </div>
                        </td>
                        <td className="max-w-[200px] px-3 py-1.5 text-slate-700">
                          <div className="flex flex-col gap-0.5">
                            <span className="font-medium text-slate-800 truncate">
                              {sale.customer_name || "Walk-in"}
                            </span>
                            {sale.items_summary ? (
                              <span className="text-[11px] text-slate-500 truncate" title={sale.items_summary}>
                                {sale.items_summary}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-1.5" onClick={(e) => e.stopPropagation()}>
                          <StaffOwnerSelect
                            saleId={sale.id}
                            deviceId={sale.device_id || deviceId || 0}
                            currentStaffId={sale.staff_id}
                            currentStaffName={sale.staff_name}
                            onUpdate={onRefreshSales}
                            disabled={isPurchaseManager || isLogistics}
                          />
                        </td>
                        {!isPurchaseManager && !isLogistics && (
                          <td className="whitespace-nowrap px-3 py-1.5 text-slate-600">
                            {getPaymentMethodDisplay(sale)}
                          </td>
                        )}
                        {!isPurchaseManager && !isLogistics && (
                          <td className="whitespace-nowrap px-3 py-1.5 text-right font-medium text-slate-800">
                            <div className="group/total inline-flex flex-col items-end cursor-default">
                              <span className="font-bold text-slate-900">{formatCurrency(Number(sale.total_amount))}</span>
                              {!hideCogs && (
                                <span className="text-[11px] font-semibold text-emerald-700 opacity-0 group-hover/total:opacity-100 transition-opacity select-none">
                                  {formatCurrency(profitAmount)}
                                </span>
                              )}
                            </div>
                          </td>
                        )}
                        {!isPurchaseManager && !isLogistics && (
                          <td className="whitespace-nowrap px-3 py-1.5 text-right text-emerald-700">
                            {received > 0 ? formatCurrency(received) : "—"}
                          </td>
                        )}
                        {!isPurchaseManager && !isLogistics && (
                          <td className="whitespace-nowrap px-3 py-1.5 text-right text-amber-700 font-semibold">
                            {remaining > 0 ? formatCurrency(remaining) : "—"}
                          </td>
                        )}
                        {canShowActions && (
                          <td className={stickyActionCellClass(baseBgClass)}>
                            {isPurchaseManager ? (
                              <div className="flex items-center justify-center gap-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={markingReadySaleId === sale.id}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    handleMarkReadyToShip(sale)
                                  }}
                                  className="h-7 w-7 p-0 rounded-md bg-blue-600 hover:bg-blue-700 text-white shadow-2xs hover:shadow-xs transition-transform hover:scale-105 active:scale-95 flex items-center justify-center cursor-pointer"
                                  title="Mark order Ready to Ship for Logistics"
                                  aria-label="Mark Ready to Ship"
                                >
                                  {markingReadySaleId === sale.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <SendHorizontal className="h-3.5 w-3.5" />
                                  )}
                                </Button>
                                {canMoveToDirect && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      setMoveToDirectSale(sale)
                                    }}
                                    className="h-7 w-7 p-0 rounded-full bg-purple-600 hover:bg-purple-700 text-white shadow-2xs hover:shadow-xs transition-transform hover:scale-105 active:scale-95 flex items-center justify-center cursor-pointer"
                                    title="Move to Direct (Dropship)"
                                    aria-label="Move to Direct"
                                  >
                                    <Forward className="h-3.5 w-3.5" />
                                  </Button>
                                )}
                              </div>
                            ) : isLogistics ? (
                              <div className="flex items-center justify-center">
                                {!isDirectOrder ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      openFulfillmentModal(sale)
                                    }}
                                    className="h-7 w-7 p-0 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white shadow-2xs hover:shadow-xs transition-transform hover:scale-105 active:scale-95 flex items-center justify-center cursor-pointer"
                                    title="Fulfillment Details"
                                  >
                                    <FilePenLine className="h-3.5 w-3.5" />
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    size="sm"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      setDirectFulfillmentSale(sale)
                                    }}
                                    className="h-7 w-7 p-0 rounded-full bg-purple-600 hover:bg-purple-700 text-white shadow-2xs hover:shadow-xs transition-transform hover:scale-105 active:scale-95 flex items-center justify-center cursor-pointer"
                                    title="Direct Order Details"
                                    aria-label="Direct Order Details"
                                  >
                                    <Forward className="h-3.5 w-3.5" />
                                  </Button>
                                )}
                              </div>
                            ) : (
                              <div className="flex items-center justify-end gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    onEditSale(sale)
                                  }}
                                  className="h-6 px-2 text-[11px] font-bold bg-green-600 hover:bg-green-700 text-white shadow-2xs gap-1 cursor-pointer"
                                  title="Open and edit in POS mode"
                                >
                                  <ShoppingCart className="h-3 w-3" />
                                  POS
                                </Button>
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    handleRowEdit(sale)
                                  }}
                                  className="text-xs font-medium text-brand-blue hover:text-blue-700 hover:underline cursor-pointer"
                                >
                                  Edit
                                </button>
                              </div>
                            )}
                          </td>
                        )}
                      </tr>
                    )

                    if (!isExpanded) return [mainRow]

                    const expandedRow = (
                      <tr key={`expand-${sale.id}`} className="bg-slate-50 border-b border-slate-200">
                        <td colSpan={tableColSpan} className="p-3" onClick={(e) => e.stopPropagation()}>
                          <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs space-y-3">
                            <div className="flex flex-wrap items-center justify-between border-b border-slate-100 pb-2 gap-2">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-slate-900">Order #{sale.id} Details</span>
                                {isJobCard && (
                                  <span className="bg-blue-100 text-blue-800 px-2 py-0.5 rounded text-[10px] font-bold border border-blue-200">
                                    JOB CARD
                                  </span>
                                )}
                              </div>
                              <span className="text-xs text-slate-500">
                                Date: {format(parseSaleDateTime(sale), "dd MMM yyyy, hh:mm a")}
                              </span>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                              {/* Products / Items */}
                              <div className="space-y-1">
                                <span className="font-bold text-slate-700 block">Products / Items:</span>
                                <div className="font-mono text-[11px] text-slate-700 bg-slate-50 p-2.5 rounded-lg border border-slate-200 whitespace-pre-wrap max-h-36 overflow-y-auto">
                                  {loadingExpandedId === sale.id ? (
                                    <div className="flex items-center gap-2 text-slate-500 py-1 font-sans">
                                      <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-600" /> Loading item details...
                                    </div>
                                  ) : (
                                    sale.products_text ||
                                    (sale.items &&
                                      sale.items.length > 0 &&
                                      sale.items
                                        .map((i: any) => `${i.product_name || i.name || i.notes || "Item"} × ${i.quantity || 1}`)
                                        .join("\n")) ||
                                    sale.items_summary ||
                                    "No item details available"
                                  )}
                                </div>
                              </div>

                              {/* Customer & Address & Staff */}
                              <div className="space-y-1.5">
                                <span className="font-bold text-slate-700 block">Customer Information:</span>
                                <p className="font-semibold text-slate-900">{sale.customer_name || "Walk-in Customer"}</p>
                                <PhoneCell
                                  saleId={sale.id}
                                  phone={sale.customer_phone || sale.customer_phone_override}
                                  deviceId={deviceId}
                                  onUpdate={onRefreshSales}
                                />
                                <div className="pt-1">
                                  <span className="text-[11px] font-semibold text-slate-500 block mb-0.5">Assigned Staff / Owner:</span>
                                  <StaffOwnerSelect
                                    saleId={sale.id}
                                    deviceId={sale.device_id || deviceId || 0}
                                    currentStaffId={sale.staff_id}
                                    currentStaffName={sale.staff_name}
                                    onUpdate={onRefreshSales}
                                    disabled={isPurchaseManager || isLogistics}
                                  />
                                </div>
                                {(sale.shipping_street || sale.shipping_address || sale.customer_address) && (
                                  <p className="text-slate-600 text-[11px] mt-1">
                                    <MapPin className="inline h-3 w-3 mr-1 text-slate-400" />
                                    {[
                                      sale.shipping_street || sale.shipping_address || sale.customer_address,
                                      sale.shipping_landmark ? `Near ${sale.shipping_landmark}` : null,
                                      [sale.shipping_area, sale.shipping_city, sale.shipping_district, sale.shipping_state].filter(Boolean).join(", "),
                                      sale.shipping_pincode,
                                    ]
                                      .filter(Boolean)
                                      .join(", ")}
                                  </p>
                                )}
                              </div>

                              {/* Shipping & Quick Actions */}
                              <div className="space-y-2">
                                <span className="font-bold text-slate-700 block">Shipping & Tracking:</span>
                                <p className="text-slate-700 font-medium">
                                  Courier: {sale.courier_service_name || "Standard"}
                                </p>
                                <TrackingCell
                                  saleId={sale.id}
                                  deviceId={deviceId || 0}
                                  trackingId={sale.tracking_id}
                                  deliveryStatus={sale.delivery_status}
                                  courierServiceName={sale.courier_service_name}
                                  trackingUrlTemplate={sale.tracking_url_template}
                                  onUpdate={onRefreshSales}
                                />

                                <div className="pt-2 flex flex-wrap gap-1.5">
                                  {isPurchaseManager && purchaseManagerCardMode === "orders_to_check" && (
                                    <>
                                      <Button
                                        size="sm"
                                        disabled={markingReadySaleId === sale.id}
                                        onClick={() => handleMarkReadyToShip(sale)}
                                        className="h-7 text-xs px-2.5 font-semibold bg-blue-600 hover:bg-blue-700 text-white gap-1.5 cursor-pointer"
                                        title="Mark order Ready to Ship for Logistics"
                                      >
                                        {markingReadySaleId === sale.id ? (
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : (
                                          <PackageCheck className="h-3 w-3" />
                                        )}
                                        Ready to Ship
                                      </Button>
                                      {canMoveToDirect && (
                                        <Button
                                          size="sm"
                                          onClick={() => setMoveToDirectSale(sale)}
                                          className="h-7 text-xs px-2.5 font-semibold bg-purple-600 hover:bg-purple-700 text-white gap-1.5 cursor-pointer"
                                          title="Move to Direct (Dropship)"
                                        >
                                          <Forward className="h-3 w-3" />
                                          Move to Direct
                                        </Button>
                                      )}
                                    </>
                                  )}
                                  {isLogistics && isDirectOrder && (
                                    <Button
                                      size="sm"
                                      onClick={() => setDirectFulfillmentSale(sale)}
                                      className="h-7 text-xs px-2.5 font-semibold bg-purple-600 hover:bg-purple-700 text-white gap-1.5 cursor-pointer"
                                      title="Direct Order Details"
                                    >
                                      <Forward className="h-3 w-3" />
                                      Direct Details
                                    </Button>
                                  )}
                                  {showActions && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="h-7 text-xs px-2.5"
                                      onClick={() => handleRowEdit(sale)}
                                    >
                                      <Edit className="h-3 w-3 mr-1 text-slate-600" /> Edit
                                    </Button>
                                  )}
                                  {showViewModal && !isPurchaseManager && !isLogistics && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      className="h-7 text-xs px-2.5"
                                      onClick={() => onViewSale(sale)}
                                    >
                                      <Eye className="h-3 w-3 mr-1 text-slate-600" /> View Modal
                                    </Button>
                                  )}
                                  <SaleDocumentActions sale={sale} size="row" />
                                </div>
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )

                    return [mainRow, expandedRow]
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* MOBILE & TABLET CARD LIST VIEW (< 1024px) */}
          <div className="block lg:hidden divide-y divide-slate-200 bg-slate-50/50">
            {allMatchingIds.length > 0 && (
              <div className="p-3 bg-white border-b border-slate-200 flex items-center justify-between">
                <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-slate-700 select-none">
                  <input
                    type="checkbox"
                    ref={(el) => {
                      if (el) {
                        el.indeterminate =
                          selectedSales.length > 0 && selectedSales.length < allMatchingIds.length
                      }
                    }}
                    className="h-4 w-4 rounded border-gray-300 text-violet-600 focus:ring-violet-600 cursor-pointer"
                    checked={allMatchingIds.length > 0 && selectedSales.length === allMatchingIds.length}
                    onChange={() => {
                      if (allMatchingIds.length > 0 && selectedSales.length === allMatchingIds.length) {
                        setSelectedSales([])
                      } else {
                        setSelectedSales(allMatchingIds)
                      }
                    }}
                  />
                  <span>
                    {allMatchingIds.length > 0 && selectedSales.length === allMatchingIds.length
                      ? "Deselect all"
                      : `Select all ${allMatchingIds.length} orders`}
                  </span>
                </label>
                {selectedSales.length > 0 && (
                  <span className="text-xs font-bold text-violet-800">
                    {selectedSales.length} selected
                  </span>
                )}
              </div>
            )}
            {!hasFetchedServer ? (
              <div className="p-4 space-y-3">
                {[...Array(4)].map((_, i) => (
                  <div key={i} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                    <div className="flex justify-between">
                      <Skeleton className="h-5 w-24" />
                      <Skeleton className="h-5 w-16" />
                    </div>
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-8 w-full" />
                  </div>
                ))}
              </div>
            ) : serverError && displaySales.length === 0 ? (
              <div className="p-6 text-center text-sm text-rose-600 bg-white">
                {serverError}
                <Button variant="outline" size="sm" className="ml-3 h-7 text-xs" onClick={() => fetchServerSales()}>
                  Retry
                </Button>
              </div>
            ) : displaySales.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500 bg-white">
                {debouncedSearch || cardFilter !== "all" || typeFilter !== "all"
                        ? "No sales match the current filters"
                        : `No sales found for ${periodLabel}`}
              </div>
            ) : (
              displaySales.map((rawSale, index) => {
                const sale = expandedCache[rawSale.id] ? { ...rawSale, ...expandedCache[rawSale.id] } : rawSale
                const remaining = getRemainingAmount(sale)
                const received =
                  sale.payment_status === "Paid" || sale.payment_status === "Completed"
                    ? Number(sale.total_amount || 0)
                    : Number(sale.received_amount || 0)

                const statusLabel = getSaleStatusLabel(sale)
                const isCancelledOrReturned =
                  sale.status === "Cancelled" ||
                  sale.payment_status?.toLowerCase() === "cancelled" ||
                  sale.delivery_status === "Returned" ||
                  sale.delivery_status?.toLowerCase() === "returned"

                const isPending =
                  !isCancelledOrReturned &&
                  (statusLabel === "Pending" || sale.status === "Pending" || sale.payment_status === "Pending")

                const isJobCard = isJobCardSale(sale)
                const isSelected = selectedSales.includes(sale.id)
                const isExpanded = expandedSaleId === sale.id
                const profitAmount = getSaleProfit(sale)
                const isDirectOrder = (sale.delivery_status || "").trim().toLowerCase() === "direct"
                const isCourier =
                  ["pre delivery", "cash on delivery"].includes((sale.type_of_sale || "").trim().toLowerCase()) ||
                  (sale.fulfillment_type || "").trim().toLowerCase() === "ship" ||
                  Number(sale.courier_paid_extra) > 0
                const isJobCardCourier = isJobCard && isCourier
                const hasCourierService = Boolean(sale.courier_service_name && sale.courier_service_name.trim())
                const hasSupplier = Boolean(sale.dropship_supplier && sale.dropship_supplier.trim())
                const canMoveToDirect = (!isDirectOrder && isJobCardCourier) || (isDirectOrder && (!hasCourierService || !hasSupplier))

                let mobileTierClass = ""
                if (isPurchaseManager) {
                  if (purchaseManagerCardMode === "all_orders") {
                    const dStatusLower = (sale.delivery_status || "").trim().toLowerCase()
                    const isReturned =
                      dStatusLower === "returned" ||
                      (sale.status || "").trim().toLowerCase() === "returned" ||
                      isCancelledOrReturned
                    const isDelivered =
                      dStatusLower === "delivered" ||
                      dStatusLower === "completed" ||
                      dStatusLower === "complete"
                    const isOrangeStatus =
                      dStatusLower === "direct" ||
                      dStatusLower === "shipped" ||
                      dStatusLower === "shipping"

                    if (isReturned) {
                      mobileTierClass = "bg-rose-50/90 border-l-4 border-l-rose-500"
                    } else if (isDelivered) {
                      mobileTierClass = "bg-emerald-50/90 border-l-4 border-l-emerald-500"
                    } else if (isOrangeStatus) {
                      mobileTierClass = "bg-amber-50/90 border-l-4 border-l-amber-500"
                    } else {
                      mobileTierClass = "" // Neutral row in Purchase Manager
                    }
                  } else {
                    const isDirectIncomplete = isDirectOrder && (!hasCourierService || !hasSupplier)
                    if (isDirectIncomplete) {
                      mobileTierClass = "bg-amber-50/90 border-l-4 border-l-amber-500"
                    } else {
                      mobileTierClass = "" // Neutral row in Purchase Manager
                    }
                  }
                } else if (isLogistics) {
                  const deliveryStatusLower = (sale.delivery_status || "").trim().toLowerCase()
                  const isReturned =
                    deliveryStatusLower === "returned" ||
                    (sale.status || "").trim().toLowerCase() === "returned" ||
                    isCancelledOrReturned
                  const isDelivered =
                    deliveryStatusLower === "delivered" ||
                    deliveryStatusLower === "completed" ||
                    deliveryStatusLower === "complete"

                  if (isReturned) {
                    mobileTierClass = "bg-rose-50/90 border-l-4 border-l-rose-500"
                  } else if (isDelivered) {
                    mobileTierClass = "bg-emerald-50/90 border-l-4 border-l-emerald-500"
                  } else {
                    const tier = getLogisticsDeliveryTier(sale)
                    if (tier === 2) {
                      mobileTierClass = "bg-amber-50/90 border-l-4 border-l-amber-500"
                    } else if (tier === 3) {
                      mobileTierClass = "bg-emerald-50/90 border-l-4 border-l-emerald-500"
                    }
                  }
                } else if (isPending) {
                  mobileTierClass = "bg-amber-50/40"
                }

                return (
                  <div
                    key={sale.id}
                    className={cn(
                      "p-3.5 bg-white transition-colors space-y-2.5",
                      mobileTierClass,
                      isSelected ? "bg-violet-50/70 border-l-4 border-l-violet-600" : "",
                    )}
                  >
                    {/* TOP ROW: CHECKBOX + ORDER ID + BADGES + TOTAL & STATUS */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          className="h-5 w-5 rounded border-gray-300 text-violet-600 focus:ring-violet-600 cursor-pointer shrink-0"
                          checked={isSelected}
                          onChange={() => {
                            setSelectedSales((prev) =>
                              prev.includes(sale.id) ? prev.filter((id) => id !== sale.id) : [...prev, sale.id],
                            )
                          }}
                        />
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                          <span className="font-extrabold text-blue-700 text-sm flex items-center">
                            {!sale.is_pos_updated && (
                              <span className="text-red-600 font-bold mr-1 text-base leading-none" title="POS Not Updated">!</span>
                            )}
                            #{sale.id}
                          </span>
                          {isJobCard ? (
                            <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-800 border border-blue-200">
                              JOB CARD
                            </span>
                          ) : (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 border border-slate-200">
                              NORMAL
                            </span>
                          )}
                          {(sale.source === "ECOMMERCE" || sale.external_order_id) && (
                            <span className="rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-800 border border-purple-200">
                              ECOM
                            </span>
                          )}
                          {Number(sale.total_returned_qty) > 0 || Number(sale.return_count) > 0 ? (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 border border-amber-300">
                              PARTIAL RETURN
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {!isPurchaseManager && !isLogistics && (
                        <div className="text-right shrink-0">
                          <div className="group/total inline-flex flex-col items-end cursor-default">
                            <div className="text-sm font-extrabold text-slate-900 leading-tight">
                              {formatCurrency(Number(sale.total_amount))}
                            </div>
                            {!hideCogs && (
                              <span className="text-[11px] font-semibold text-emerald-700 opacity-0 group-hover/total:opacity-100 transition-opacity select-none">
                                {formatCurrency(profitAmount)}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5" onClick={(e) => {
                            const isReturned = sale.status === "Returned" || sale.delivery_status?.toLowerCase() === "returned"
                            if (isReturned && sale.payment_status?.toLowerCase() === "pending") {
                              e.stopPropagation()
                              setReturnPaymentSale(sale)
                            }
                          }}>
                            {(() => {
                              const isReturned = sale.status === "Returned" || sale.delivery_status?.toLowerCase() === "returned"
                              if (isReturned && sale.payment_status?.toLowerCase() === "pending") {
                                return (
                                  <span
                                    className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900 cursor-pointer shadow-2xs"
                                    title="Click to process return refund"
                                  >
                                    <RotateCcw className="h-2.5 w-2.5 text-amber-700" />
                                    Pending
                                  </span>
                                )
                              }
                              if (sale.payment_status?.toLowerCase() === "returned" || isReturned) {
                                return (
                                  <span className="inline-flex items-center gap-1 rounded-full border border-red-300 bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-800">
                                    <RotateCcw className="h-2.5 w-2.5 text-red-600" />
                                    Returned
                                  </span>
                                )
                              }
                              return <SaleStatusBadge status={statusLabel} />
                            })()}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* CUSTOMER & DATE */}
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="text-[10px] font-semibold text-slate-400 block uppercase tracking-wider">
                          Customer
                        </span>
                        <span className="font-bold text-slate-800 block truncate">
                          {sale.customer_name || "Walk-in Customer"}
                        </span>
                        {(sale.customer_phone || sale.customer_phone_override) && (
                          <span className="text-[11px] text-slate-500 font-mono block">
                            {sale.customer_phone || sale.customer_phone_override}
                          </span>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-[10px] font-semibold text-slate-400 block uppercase tracking-wider">
                          Date & Time
                        </span>
                        <span className="font-semibold text-slate-700 block">
                          {format(parseSaleDateTime(sale), "dd MMM yyyy")}
                        </span>
                        <span className="text-[11px] text-slate-500 block">
                          {format(parseSaleDateTime(sale), "hh:mm a")}
                        </span>
                      </div>
                    </div>

                    {/* ASSIGNED STAFF / OWNER */}
                    <div className="flex items-center justify-between gap-2 text-xs bg-slate-50 p-2 rounded-lg border border-slate-100" onClick={(e) => e.stopPropagation()}>
                      <span className="text-[11px] font-semibold text-slate-500 shrink-0">Assigned Staff:</span>
                      <StaffOwnerSelect
                        saleId={sale.id}
                        deviceId={sale.device_id || deviceId || 0}
                        currentStaffId={sale.staff_id}
                        currentStaffName={sale.staff_name}
                        onUpdate={onRefreshSales}
                        disabled={isPurchaseManager || isLogistics}
                      />
                    </div>

                    {/* ITEMS SUMMARY & PROFIT */}
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 p-2 border border-slate-100 text-xs">
                      <div className="min-w-0 flex-1">
                        <span className="text-slate-600 truncate block font-medium">
                          {sale.items_summary || sale.products_text || "1 order item"}
                        </span>
                      </div>
                      {!hideCogs && !isPurchaseManager && !isLogistics && (
                        <span className="shrink-0 text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                          Profit: {formatCurrency(profitAmount)}
                        </span>
                      )}
                    </div>

                    {/* DELIVERY STATUS & TRACKING CONTROLS */}
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 pt-0.5">
                      <div className="flex-1">
                        <DeliveryStatusSelect
                          saleId={sale.id}
                          deviceId={sale.device_id || deviceId || 0}
                          currentStatus={sale.delivery_status || "Pending"}
                          customerName={sale.customer_name}
                          customerPhone={sale.customer_phone || sale.customer_phone_override}
                          trackingId={sale.tracking_id}
                          orderNumber={sale.id}
                          paymentStatus={sale.payment_status}
                          isJobCard={isJobCard}
                          userRole="admin"
                          onStatusChange={(newStatus) => handleDeliveryStatusChange(sale.id, newStatus)}
                          onOpenFulfillment={() => openFulfillmentModal(sale, "Shipped")}
                          onOpenMoveToDirect={() => setMoveToDirectSale(sale)}
                          sale={sale}
                        />
                      </div>

                      {sale.tracking_id && (
                        <div className="shrink-0">
                          <TrackingCell
                            saleId={sale.id}
                            deviceId={deviceId || 0}
                            trackingId={sale.tracking_id}
                            deliveryStatus={sale.delivery_status}
                            courierServiceName={sale.courier_service_name}
                            trackingUrlTemplate={sale.tracking_url_template}
                            onUpdate={onRefreshSales}
                          />
                        </div>
                      )}
                    </div>

                    {/* ACTION BUTTONS TOOLBAR */}
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <SaleDocumentActions sale={sale} size="card" />

                        {isPurchaseManager && purchaseManagerCardMode === "orders_to_check" && (
                          <Button
                            size="sm"
                            disabled={markingReadySaleId === sale.id}
                            onClick={() => handleMarkReadyToShip(sale)}
                            className="h-8 text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white gap-1.5 rounded-lg px-2.5 shadow-2xs cursor-pointer"
                            title="Mark order Ready to Ship for Logistics"
                          >
                            {markingReadySaleId === sale.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <PackageCheck className="h-3.5 w-3.5" />
                            )}
                            <span>Ready to Ship</span>
                          </Button>
                        )}

                        {isPurchaseManager && purchaseManagerCardMode === "orders_to_check" && canMoveToDirect && (
                          <Button
                            size="sm"
                            onClick={() => setMoveToDirectSale(sale)}
                            className="h-8 text-xs font-semibold bg-purple-600 hover:bg-purple-700 text-white gap-1.5 rounded-lg px-2.5 shadow-2xs cursor-pointer"
                            title="Move to Direct (Dropship)"
                          >
                            <Forward className="h-3.5 w-3.5" />
                            <span>Move to Direct</span>
                          </Button>
                        )}

                        {isLogistics && logisticsCardMode !== "all_orders" && (
                          !isDirectOrder ? (
                            <Button
                              size="sm"
                              onClick={() => openFulfillmentModal(sale)}
                              className="h-8 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5 rounded-lg px-2.5 shadow-2xs cursor-pointer"
                              title="Open Fulfillment Details"
                            >
                              <FilePenLine className="h-3.5 w-3.5" />
                              <span>Fulfillment</span>
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              onClick={() => setDirectFulfillmentSale(sale)}
                              className="h-8 text-xs font-semibold bg-purple-600 hover:bg-purple-700 text-white gap-1.5 rounded-lg px-2.5 shadow-2xs cursor-pointer"
                              title="Direct Order Details"
                            >
                              <Forward className="h-3.5 w-3.5" />
                              <span>Direct Details</span>
                            </Button>
                          )
                        )}

                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 text-xs px-2 font-medium text-slate-600 gap-1"
                          onClick={() => toggleExpandRow(sale.id)}
                        >
                          {isExpanded ? (
                            <>
                              Less <ChevronUp className="h-3.5 w-3.5" />
                            </>
                          ) : (
                            <>
                              Details <ChevronDown className="h-3.5 w-3.5" />
                            </>
                          )}
                        </Button>
                      </div>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm" className="h-8 w-8 p-0 shrink-0 border-slate-200">
                            <MoreHorizontal className="h-4 w-4 text-slate-600" />
                            <span className="sr-only">More actions</span>
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          {showViewModal && !isPurchaseManager && !isLogistics && (
                            <DropdownMenuItem onClick={() => onViewSale(sale)}>
                              <Eye className="h-4 w-4 mr-2 text-slate-500" /> View Modal
                            </DropdownMenuItem>
                          )}
                          {isLogistics && logisticsCardMode !== "all_orders" && (
                            !isDirectOrder ? (
                              <DropdownMenuItem onClick={() => openFulfillmentModal(sale)}>
                                <FilePenLine className="h-4 w-4 mr-2 text-indigo-600" /> Fulfillment Details
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem onClick={() => setDirectFulfillmentSale(sale)}>
                                <Forward className="h-4 w-4 mr-2 text-purple-600" /> Direct Details
                              </DropdownMenuItem>
                            )
                          )}
                          {isPurchaseManager && purchaseManagerCardMode === "orders_to_check" && canMoveToDirect && (
                            <DropdownMenuItem onClick={() => setMoveToDirectSale(sale)}>
                              <Forward className="h-4 w-4 mr-2 text-purple-600" /> Move to Direct
                            </DropdownMenuItem>
                          )}
                          {showActions && (
                            <>
                              <DropdownMenuItem onClick={() => onEditSale(sale)}>
                                <ShoppingCart className="h-4 w-4 mr-2 text-green-600" /> Open in POS
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleRowEdit(sale)}>
                                <Edit className="h-4 w-4 mr-2 text-slate-500" /> Edit Sale
                              </DropdownMenuItem>
                              {isJobCard && (
                                <DropdownMenuItem onClick={() => setEditingJobCardId(sale.id)}>
                                  <Layers className="h-4 w-4 mr-2 text-blue-600" /> Edit Job Card
                                </DropdownMenuItem>
                              )}
                            </>
                          )}
                          <DropdownMenuItem onClick={() => printSalesReceipt(sale, sale.items || [], "INR", {}, false)}>
                            <Printer className="h-4 w-4 mr-2 text-slate-500" /> Print Invoice
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => printBatchJobCards([sale], "INR")}>
                            <Printer className="h-4 w-4 mr-2 text-slate-500" /> Print Delivery Label
                          </DropdownMenuItem>
                          {isJobCard && (
                            <DropdownMenuItem onClick={() => printBatchJobCards([sale], "INR")}>
                              <Printer className="h-4 w-4 mr-2 text-blue-600" /> Print Job Card
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>

                    {/* MOBILE EXPANDED DETAILS */}
                    {isExpanded && (
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-3 text-xs mt-2">
                        <div className="font-bold text-slate-900 border-b border-slate-200 pb-1.5 flex justify-between items-center">
                          <span>Order #{sale.id} Details</span>
                          <span className="text-[11px] font-normal text-slate-500">
                            {format(parseSaleDateTime(sale), "dd/MM/yyyy, hh:mm a")}
                          </span>
                        </div>

                        {/* PRODUCTS LIST */}
                        <div>
                          <span className="font-bold text-slate-700 block mb-1">Products / Items:</span>
                          <div className="font-mono text-[11px] bg-white p-2.5 rounded border border-slate-200 max-h-36 overflow-y-auto whitespace-pre-wrap">
                            {loadingExpandedId === sale.id ? (
                              <div className="flex items-center gap-2 text-slate-500 py-1 font-sans">
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-600" /> Loading item details...
                              </div>
                            ) : (
                              sale.products_text ||
                              (sale.items &&
                                sale.items.length > 0 &&
                                sale.items
                                  .map(
                                    (i: any) =>
                                      `${i.product_name || i.name || i.notes || "Item"} × ${i.quantity || 1}`,
                                  )
                                  .join("\n")) ||
                              sale.items_summary ||
                              "No item details available"
                            )}
                          </div>
                        </div>

                        {/* FINANCIAL SUMMARY */}
                        {!isPurchaseManager && !isLogistics && (
                          <div className="grid grid-cols-2 gap-2 bg-white p-2.5 rounded border border-slate-200">
                            <div>
                              <span className="text-[11px] text-slate-500 block">Total Amount</span>
                              <span className="font-bold text-slate-900">{formatCurrency(Number(sale.total_amount))}</span>
                            </div>
                            <div>
                              <span className="text-[11px] text-slate-500 block">Received Amount</span>
                              <span className="font-bold text-emerald-700">
                                {received > 0 ? formatCurrency(received) : "—"}
                              </span>
                            </div>
                            <div>
                              <span className="text-[11px] text-slate-500 block">Balance Remaining</span>
                              <span className="font-bold text-amber-700">
                                {remaining > 0 ? formatCurrency(remaining) : "0"}
                              </span>
                            </div>
                            <div>
                              <span className="text-[11px] text-slate-500 block">Calculated Profit</span>
                              <span className="font-bold text-emerald-700">{formatCurrency(profitAmount)}</span>
                            </div>
                          </div>
                        )}

                        {/* CUSTOMER & SHIPPING ADDRESS */}
                        <div className="bg-white p-2.5 rounded border border-slate-200 space-y-1">
                          <span className="font-bold text-slate-700 block">Customer & Shipping Details:</span>
                          <p className="font-semibold text-slate-800">{sale.customer_name || "Walk-in Customer"}</p>
                          <PhoneCell
                            saleId={sale.id}
                            phone={sale.customer_phone || sale.customer_phone_override}
                            deviceId={deviceId}
                            onUpdate={onRefreshSales}
                          />
                          {(sale.shipping_street || sale.shipping_address || sale.customer_address) && (
                            <p className="text-slate-600 text-[11px] pt-1">
                              <MapPin className="inline h-3 w-3 mr-1 text-slate-400" />
                              {[sale.shipping_street || sale.shipping_address || sale.customer_address, sale.shipping_landmark ? `Near ${sale.shipping_landmark}` : null, [sale.shipping_area, sale.shipping_city, sale.shipping_district, sale.shipping_state].filter(Boolean).join(", "), sale.shipping_pincode].filter(Boolean).join(", ")}
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>

        {/* SERVER-SIDE PAGINATION FOOTER */}
        {deviceId ? (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-slate-200 bg-[#F1F4F9] px-4 py-3 text-xs font-medium text-slate-600">
            <div>
              Showing {serverSales.length > 0 ? (page - 1) * pageSize + 1 : 0} to{" "}
              {Math.min(page * pageSize, totalServerCount)} of {totalServerCount} sales
            </div>
            <div className="flex items-center gap-2">
              <TableRowsInput
                value={pageSize}
                onChange={handlePageSizeChange}
                disabled={isFetchingServer}
              />
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs bg-white border-slate-200"
                disabled={page <= 1 || isFetchingServer}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="h-3.5 w-3.5 mr-1" />
                Previous
              </Button>
              <span className="px-2 text-slate-700 font-semibold">
                Page {page} of {totalServerPages || 1}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="h-8 px-3 text-xs bg-white border-slate-200"
                disabled={page >= totalServerPages || isFetchingServer}
                onClick={() => setPage((p) => Math.min(totalServerPages, p + 1))}
              >
                Next
                <ChevronRight className="h-3.5 w-3.5 ml-1" />
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {isCreateJobCardOpen && (
        <JobCardModal
          isOpen={true}
          onClose={() => {
            setIsCreateJobCardOpen(false)
            fetchServerSales()
            onRefreshSales?.()
          }}
        />
      )}

      {editingJobCardId && (
        <JobCardModal
          isOpen={true}
          onClose={() => {
            setEditingJobCardId(null)
            fetchServerSales()
            onRefreshSales?.()
          }}
          editSaleId={editingJobCardId}
        />
      )}

      <SalesBreakdownModal
        isOpen={isBreakdownModalOpen}
        onClose={() => setIsBreakdownModalOpen(false)}
        deviceId={deviceId || 0}
        dateRange={globalDateRange || {}}
        periodLabel={periodLabel}
        currency={undefined}
        filters={{ typeFilter }}
        onFilterClick={(type, val) => {
          if (type === "type") {
            setTypeFilter(val as any)
            setIsBreakdownModalOpen(false)
          }
        }}
      />

      {/* FULFILLMENT MODAL (LOGISTICS) */}
      <Dialog open={!!fulfillmentModal} onOpenChange={(open) => !open && handleCloseFulfillmentModal()}>
        <DialogContent className="max-w-4xl p-0 overflow-hidden bg-slate-50 sm:rounded-xl">
          <DialogHeader className="bg-white border-b border-slate-200 px-6 py-4 flex flex-row items-center justify-between sticky top-0 z-10">
            <div>
              <DialogTitle className="text-lg font-bold text-slate-800">
                Fulfillment Details
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-500 mt-1">
                {isJobCardSale(fulfillmentModal?.sale) ? "Job Card Order" : "Normal Order"}{" "}
                <span className="font-semibold text-slate-700 ml-1">#{fulfillmentModal?.sale?.id}</span>
                {fulfillmentModal?.sale?.customer_name && (
                  <span className="ml-2 text-slate-600 font-medium">({fulfillmentModal.sale.customer_name})</span>
                )}
              </DialogDescription>
            </div>
          </DialogHeader>
          <div className="p-6 max-h-[70vh] overflow-y-auto">
            {fulfillmentModal && (
              <SaleShippingSection
                key={fulfillmentModal.sale?.id}
                deviceId={deviceId || fulfillmentModal.sale?.device_id || activeStaff?.device_id || 0}
                value={fulfillmentModal.shippingData}
                onChange={(val) => {
                  setFulfillmentErrors({})
                  setFulfillmentModal((prev) => (prev ? { ...prev, shippingData: val } : null))
                }}
                customerAddress={fulfillmentModal.sale?.shipping_address || fulfillmentModal.sale?.customer_address}
                customerName={fulfillmentModal.sale?.customer_name || fulfillmentModal.sale?.customer_name_override}
                customerPhone={fulfillmentModal.sale?.customer_phone || fulfillmentModal.sale?.customer_phone_override}
                isJobCard={isJobCardSale(fulfillmentModal.sale)}
                forceFullForm={true}
                hidePickupToggle={true}
                isLogisticsFulfillment={true}
                formatCurrency={formatCurrency}
                currency="INR"
                errors={fulfillmentErrors}
              />
            )}
          </div>
          <DialogFooter className="bg-white border-t border-slate-200 px-6 py-4 flex flex-row items-center justify-between sticky bottom-0 z-10">
            <Button 
              variant="outline" 
              onClick={handleCloseFulfillmentModal}
              disabled={isSavingFulfillment}
            >
              Cancel
            </Button>
            <Button 
              onClick={handleMoveToShipped}
              disabled={isSavingFulfillment}
              className="bg-emerald-600 hover:bg-emerald-700 text-white gap-2 font-semibold shadow-xs"
            >
              {isSavingFulfillment ? <Loader2 className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />}
              Move to Shipped
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {moveToDirectSale && (
        <MoveToDirectModal
          isOpen={Boolean(moveToDirectSale)}
          onClose={() => setMoveToDirectSale(null)}
          sale={moveToDirectSale}
          deviceId={deviceId || moveToDirectSale.device_id || activeStaff?.device_id || 0}
          userId={deviceId || moveToDirectSale.device_id || activeStaff?.device_id || activeStaff?.id || 0}
          onSuccess={() => {
            setMoveToDirectSale(null)
            fetchServerSales()
            if (onRefreshSales) {
              onRefreshSales()
            }
          }}
        />
      )}

      {directFulfillmentSale && (
        <DirectFulfillmentModal
          isOpen={Boolean(directFulfillmentSale)}
          onClose={() => setDirectFulfillmentSale(null)}
          sale={directFulfillmentSale}
          deviceId={deviceId || directFulfillmentSale.device_id || activeStaff?.device_id || 0}
          onSuccess={() => {
            setDirectFulfillmentSale(null)
            fetchServerSales()
            if (onRefreshSales) {
              onRefreshSales()
            }
          }}
        />
      )}

      {returnPaymentSale && (
        <ReturnPaymentModal
          isOpen={Boolean(returnPaymentSale)}
          onClose={() => setReturnPaymentSale(null)}
          sale={returnPaymentSale}
          deviceId={deviceId || returnPaymentSale.device_id || 0}
          currency={currency}
          onSuccess={() => {
            const returnedId = returnPaymentSale.id
            setReturnPaymentSale(null)
            setServerSales((prev: any[]) =>
              prev.map((s: any) =>
                s.id === returnedId
                  ? { ...s, payment_status: "Returned", status: "Returned" }
                  : s
              )
            )
            fetchServerSales()
            if (onRefreshSales) {
              onRefreshSales()
            }
          }}
        />
      )}
    </div>
  )
}
