"use client"

import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { format } from "date-fns"
import { Loader2, Printer, Copy, Settings, ChevronLeft, Link2, Barcode, ExternalLink, Eye, ZoomIn, Maximize2 } from "lucide-react"
import { getProductStockHistory, getProductStockByDevice, updateProductPlatformStatus, updateProductTrendingStatus, type PlatformKey, type PlatformStatus } from "@/app/actions/product-actions"
import { printBarcodeSticker, printMultipleBarcodeStickers, encodeNumberAsLetters, sendPrintJobToBarTender } from "@/lib/barcode-utils"
import { Label } from "@/components/ui/label"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useDispatch } from "react-redux"
import { updateProduct } from "@/store/slices/productSlice"
import StaffMediaEditModal from "@/components/staff/staff-media-edit-modal"
import { ProductMediaViewerModal } from "@/components/products/product-media-viewer-modal"
import { parseProductMedia } from "@/lib/product-media"

import { ShareProductButton } from "@/components/shared/share-product-button"
import { getDeviceCurrency } from "@/app/actions/dashboard-actions"
import { useStaffRestrictions } from "@/hooks/use-staff-restrictions"
import { useToast } from "@/components/ui/use-toast"
import { notifyError, notifySuccess } from "@/lib/notifications"
import { cn } from "@/lib/utils"
import { parseProductLinks, getEcommerceProductUrl } from "@/lib/product-links"
import { TagPreviewModal } from "@/components/products/tag-preview-modal"
import ViewSaleModal from "@/components/sales/view-sale-modal"
import ViewPurchaseModal from "@/components/purchases/view-purchase-modal"

interface ProductDetailBaseProps {
  onClose: () => void
  product: any
  onAdjustStock?: () => void
  onEdit?: () => void
  onDelete?: () => void
  currency?: string
  privacyMode?: boolean
  userId?: number
  hidePrintTags?: boolean
  hideStockHistory?: boolean
  hideManageMedia?: boolean
  onProductUpdated?: (product: any) => void
}

export type ProductDetailPanelProps = ProductDetailBaseProps

function InfoCell({
  label,
  value,
  className = "",
  copyText,
}: {
  label: string
  value: ReactNode
  className?: string
  copyText?: string
}) {
  const { toast } = useToast()

  const handleCopy = async () => {
    if (!copyText) return
    try {
      await navigator.clipboard.writeText(copyText)
      toast({ title: "Copied", description: `${label} copied to clipboard.` })
    } catch {
      toast({ title: "Copy failed", description: "Could not copy to clipboard.", variant: "destructive" })
    }
  }

  return (
    <div className={cn("border-b border-slate-200 px-4 py-3", className)}>
      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <div className="mt-1 flex items-start gap-1.5 text-sm font-medium text-slate-800">
        <div className="min-w-0 flex-1">{value}</div>
        {copyText ? (
          <button
            type="button"
            onClick={handleCopy}
            className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label={`Copy ${label.toLowerCase()}`}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  )
}

function SummaryCard({
  label,
  value,
  tone,
}: {
  label: string
  value: ReactNode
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
    <div className={cn("rounded-lg border px-3 py-2", tones[tone])}>
      <p className="text-[11px] font-medium uppercase tracking-wide opacity-80">{label}</p>
      <div className="text-sm font-bold">{value}</div>
    </div>
  )
}

function PanelSection({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-card">
      <div className="flex items-center justify-between border-b border-slate-200 bg-[#F1F4F9] px-4 py-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">{title}</h3>
        {action}
      </div>
      {children}
    </div>
  )
}

export function ProductDetailPanel({
  onClose,
  product,
  onAdjustStock,
  onEdit,
  onDelete,
  currency: currencyProp,
  privacyMode = false,
  userId,
  hidePrintTags = false,
  hideStockHistory = false,
  hideManageMedia = false,
  onProductUpdated,
}: ProductDetailPanelProps) {
  const { isValueHidden, canManageEcomAndTrending } = useStaffRestrictions()
  const hideCogs = isValueHidden("cogs")
  const hideStockCount = isValueHidden("stock_count")
  const [stockHistory, setStockHistory] = useState<any[]>([])
  const [selectedSaleId, setSelectedSaleId] = useState<number | null>(null)
  const [selectedPurchaseId, setSelectedPurchaseId] = useState<number | null>(null)
  const [deviceStocks, setDeviceStocks] = useState<any[]>([])
  const [historyFilter, setHistoryFilter] = useState<"current" | "other" | "all">("current")
  const [isLoading, setIsLoading] = useState(false)
  const [isLoadingAllHistory, setIsLoadingAllHistory] = useState(false)
  const [hasMoreHistory, setHasMoreHistory] = useState(false)
  const [isHistoryLimited, setIsHistoryLimited] = useState(true)
  const [printCopies, setPrintCopies] = useState(1)
  const [showPrintOptions, setShowPrintOptions] = useState(false)
  const [isPrinting, setIsPrinting] = useState(false)
  const [isTagPreviewOpen, setIsTagPreviewOpen] = useState(false)
  const [currency, setCurrency] = useState(currencyProp || "AED") // Use prop or default to AED
  const { toast } = useToast()

  const [currentProduct, setCurrentProduct] = useState(product)
  const [isMediaManageOpen, setIsMediaManageOpen] = useState(false)
  const [isMediaViewerOpen, setIsMediaViewerOpen] = useState(false)
  const [selectedMediaIndex, setSelectedMediaIndex] = useState(0)
  const [updatingPlatform, setUpdatingPlatform] = useState<string | null>(null)
  const dispatch = useDispatch()

  useEffect(() => {
    setCurrentProduct(product)
  }, [product])

  const handleTogglePlatformStatus = async (platformKey: PlatformKey, currentStatus: string) => {
    if (!currentProduct?.id) return
    const nextStatus: PlatformStatus = currentStatus === "not_listed" ? "active" : "not_listed"
    setUpdatingPlatform(platformKey)
    try {
      const res = await updateProductPlatformStatus(currentProduct.id, platformKey, nextStatus, userId)
      if (res.success && res.data) {
        setCurrentProduct(res.data)
        dispatch(updateProduct(res.data))
        if (onProductUpdated) onProductUpdated(res.data)
        notifySuccess(
          toast,
          `Updated ${platformKey === "own_ecom" ? "E-Commerce" : platformKey.toUpperCase()} status to ${nextStatus === "active" ? "Listed" : "Not Listed"}`,
        )
      } else {
        notifyError(toast, res.message || "Failed to update platform status")
      }
    } catch (err) {
      notifyError(toast, "Failed to update platform status")
    } finally {
      setUpdatingPlatform(null)
    }
  }

  const [isUpdatingTrending, setIsUpdatingTrending] = useState(false)
  
  const handleToggleTrending = async () => {
    if (!currentProduct?.id) return
    const nextStatus = !currentProduct.trending
    setIsUpdatingTrending(true)
    try {
      const res = await updateProductTrendingStatus(currentProduct.id, nextStatus, userId)
      if (res.success && res.data) {
        setCurrentProduct(res.data)
        dispatch(updateProduct(res.data))
        if (onProductUpdated) onProductUpdated(res.data)
        notifySuccess(toast, res.message || (nextStatus ? "Product marked as trending" : "Product removed from trending"))
      } else {
        notifyError(toast, res.message || "Failed to update trending status")
      }
    } catch (err) {
      notifyError(toast, "Failed to update trending status")
    } finally {
      setIsUpdatingTrending(false)
    }
  }

  // Get encoded wholesale price
  const wholesalePrice =
    typeof currentProduct.wholesale_price === "number"
      ? currentProduct.wholesale_price
      : Number.parseFloat(currentProduct.wholesale_price || "0") || 0

  const encodedWholesalePrice = encodeNumberAsLetters(Math.round(wholesalePrice))

  // Get MSP (Minimum Selling Price)
  const msp = typeof currentProduct.msp === "number" ? currentProduct.msp : Number.parseFloat(currentProduct.msp || "0") || 0
  const currentDeviceId = Number(userId || currentProduct.created_by || 1)
  const mediaImageUrls = useMemo(() => {
    let urls: string[] = []
    if (Array.isArray(currentProduct.image_urls)) {
      urls = currentProduct.image_urls.filter((url: unknown) => typeof url === "string" && url.trim().length > 0) as string[]
    } else if (typeof currentProduct.image_urls === "string" && currentProduct.image_urls.trim()) {
      try {
        const parsed = JSON.parse(currentProduct.image_urls)
        if (Array.isArray(parsed)) {
          urls = parsed.filter((url) => typeof url === "string" && url.trim().length > 0)
        }
      } catch {
        urls = []
      }
    }
    if (urls.length === 0 && currentProduct.image_url) {
      urls = [currentProduct.image_url]
    }
    return urls.slice(0, 4)
  }, [currentProduct.image_urls, currentProduct.image_url])
  const productLinks = useMemo(() => parseProductLinks(currentProduct.link), [currentProduct.link])
  const mediaVideoUrl = typeof currentProduct.video_url === "string" && currentProduct.video_url.trim() ? currentProduct.video_url : null
  const mediaItems = useMemo(() => {
    return parseProductMedia(currentProduct).map((item, i) => ({
      type: item.type,
      url: item.url,
      title: `${currentProduct?.name || "Product"} - ${item.type === "video" ? "Video" : "Photo"} ${i + 1}`,
    }))
  }, [currentProduct])
  const platformStatuses = [
    { key: "amazon", label: "Amazon", status: currentProduct.amazon_status || "not_listed" },
    { key: "flipkart", label: "Flipkart", status: currentProduct.flipkart_status || "not_listed" },
    { key: "meesho", label: "Meesho", status: currentProduct.meesho_status || "not_listed" },
    { key: "own_ecom", label: "Own Ecom", status: currentProduct.own_ecom_status || "active" },
  ]

  const getPlatformStatusLabel = (status: string) => {
    if (status === "active") return "Active"
    if (status === "archived") return "Archived"
    return "Not Listed"
  }

  const loadStockHistory = async (limit?: number) => {
    const result = await getProductStockHistory(product.id, limit)
    if (result.success) {
      setStockHistory(result.data)
      setIsHistoryLimited(typeof limit === "number")
      setHasMoreHistory(Boolean(result.hasMore))
    }
  }

  useEffect(() => {
    const fetchStockHistory = async () => {
      if (!product?.id) return

      try {
        setIsLoading(true)
        if (!hideStockHistory) {
          await loadStockHistory(5)
        }

        const stockByDevice = await getProductStockByDevice(product.id, userId || product.created_by || 1)
        if (stockByDevice.success) {
          setDeviceStocks(stockByDevice.data)
        } else {
          setDeviceStocks([])
        }

        // If currency is not provided as a prop, fetch it
        if (!currencyProp) {
          try {
            const deviceCurrency = await getDeviceCurrency(userId || product.created_by || 1)
            setCurrency(deviceCurrency)
          } catch (err) {
            console.error("Error fetching currency:", err)
          }
        }
      } catch (error) {
        console.error("Error fetching stock history:", error)
      } finally {
        setIsLoading(false)
      }
    }

    fetchStockHistory()

    if (product.barcode && typeof window !== "undefined") {
      // Use dynamic import for JsBarcode
      import("jsbarcode")
        .then((JsBarcode) => {
          const container = document.getElementById("barcodeContainer")
          if (container) {
            container.innerHTML = "" // Clear previous barcode
            const canvas = document.createElement("canvas")
            container.appendChild(canvas)
            JsBarcode.default(canvas, product.barcode, {
              format: "CODE128",
              width: 2,
              height: 50,
              displayValue: false,
            })
          }
        })
        .catch((err) => console.error("Failed to load JsBarcode:", err))
    }
  }, [product?.id, currencyProp, product.barcode, userId, product.created_by, hideStockHistory])

  useEffect(() => {
    setHistoryFilter("current")
    setIsHistoryLimited(true)
  }, [product?.id])

  const handleLoadAllHistory = async () => {
    if (!product?.id || isLoadingAllHistory) return
    try {
      setIsLoadingAllHistory(true)
      await loadStockHistory()
    } catch (error) {
      console.error("Error loading full stock history:", error)
    } finally {
      setIsLoadingAllHistory(false)
    }
  }

  const filteredHistory = useMemo(() => {
    if (historyFilter === "all") {
      return stockHistory
    }
    if (historyFilter === "current") {
      return stockHistory.filter((item) => Number(item.device_id) === currentDeviceId)
    }
    return stockHistory.filter((item) => Number(item.device_id) !== currentDeviceId)
  }, [stockHistory, historyFilter, currentDeviceId])

  // Helper function to get type label and color
  const getTypeInfo = (
    type: string,
    referenceType: string,
    referenceId?: number,
    notes?: string,
    quantity?: number,
  ) => {
    // regular purchase (green) or "purchase update" (blue)
    if (type === "purchase") {
      const isUpdate = notes?.toLowerCase().includes("update")
      return {
        label: `${isUpdate ? "Purchase Update" : "Purchase"} #${referenceId ?? "N/A"}`,
        color: isUpdate
          ? "bg-blue-100 text-blue-800"
          : "bg-green-100 text-green-800",
      }
    }

    // negative adjustment from a purchase delete / reduce  (red),
    // or other manual adjustments (purple)
    if (type === "adjustment") {
      if (referenceType === "purchase") {
        return {
          label: `Purchase Deleted #${referenceId ?? "N/A"}`,
          color: "bg-red-100 text-red-800",
        }
      }
      return {
        label: "Manual Adjustment",
        color: "bg-purple-100 text-purple-800",
      }
    }

    // sale stays red
    if (type === "sale") {
      return {
        label: `Sale #${referenceId ?? "N/A"}`,
        color: "bg-red-100 text-red-800",
      }
    }

    if (type === "transfer_out") {
      return {
        label: `Transfer Out #${referenceId ?? "N/A"}`,
        color: "bg-orange-100 text-orange-800",
      }
    }

    if (type === "transfer_in") {
      return {
        label: `Transfer In #${referenceId ?? "N/A"}`,
        color: "bg-teal-100 text-teal-800",
      }
    }

    // fallback
    return {
      label: type,
      color: "bg-gray-100 text-gray-800",
    }
  }

  const formatMoney = (amount: number | string) => {
    const num = typeof amount === "string" ? Number.parseFloat(amount) : amount
    if (Number.isNaN(num)) return `${currency} 0.00`
    return `${currency} ${num.toFixed(2)}`
  }

  const stockDisplay = () => {
    if (privacyMode) return "***"
    const stock = Math.max(0, Number(product.stock) || 0)
    if (stock <= 0) return "Out of stock"
    if (stock < 5) return `${stock} · Low`
    return `${stock} · In stock`
  }

  const costDisplay = () => {
    if (privacyMode) return "***"
    const costValue = formatMoney(product.cost_price ?? product.wholesale_price ?? 0)
    const code = encodedWholesalePrice ? (
      <span className="ml-2 text-[11px] font-normal text-slate-500">Code: {encodedWholesalePrice}</span>
    ) : null
    return (
      <span className="group/cost relative inline-grid items-center justify-items-start">
        <span className="col-start-1 row-start-1 group-hover/cost:opacity-0 transition-opacity">****</span>
        <span className="col-start-1 row-start-1 opacity-0 group-hover/cost:opacity-100 transition-opacity">
          {costValue}
          {code}
        </span>
      </span>
    )
  }

  const tableHeadClass =
    "border-b border-slate-200 bg-[#F1F4F9] text-xs font-semibold uppercase tracking-wide text-slate-600"

  if (!product) return null

  const toolbarActions = !hidePrintTags && showPrintOptions ? (
    <>
      <div className="flex items-center gap-2">
        <Label htmlFor="copies" className="sr-only">
          Number of copies
        </Label>
        <Input
          id="copies"
          type="number"
          min="1"
          max="100"
          value={printCopies}
          onChange={(e) => setPrintCopies(Number.parseInt(e.target.value) || 1)}
          className="h-8 w-20 border-slate-200 bg-white text-xs"
        />
      </div>
      <Button
        size="sm"
        onClick={() => {
          setIsTagPreviewOpen(true)
          setShowPrintOptions(false)
        }}
        className="h-8 px-3 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
      >
        <Printer className="mr-1.5 h-3.5 w-3.5" />
        Print {printCopies}
      </Button>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setShowPrintOptions(false)}
        className="h-8 border-slate-200 bg-white px-3 text-xs"
      >
        Cancel
      </Button>
    </>
  ) : (
    <>
      {!hidePrintTags ? (
        <>
          <Button
            size="sm"
            onClick={() => setIsTagPreviewOpen(true)}
            className="h-8 px-3 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-sm"
          >
            <Printer className="mr-1.5 h-3.5 w-3.5" />
            Print Tag
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowPrintOptions(true)}
            className="h-8 border-slate-200 bg-white px-3 text-xs"
          >
            <Copy className="mr-1.5 h-3.5 w-3.5" />
            Multiple
          </Button>
        </>
      ) : null}
      <ShareProductButton product={product} currency={currency} currentDeviceId={currentDeviceId} />
      {onAdjustStock && !hideStockCount ? (
        <Button
          variant="outline"
          size="sm"
          onClick={onAdjustStock}
          className="h-8 border-slate-200 bg-white px-3 text-xs"
        >
          <Settings className="mr-1.5 h-3.5 w-3.5" />
          Adjust stock
        </Button>
      ) : null}
    </>
  )

  const detailBody = (
    <>
      <div className={cn("grid grid-cols-2 gap-2", (product.msp || msp) > 0 ? "md:grid-cols-4" : "md:grid-cols-3")}>
            <SummaryCard label="MRP" value={formatMoney(product.mrp || product.price || 0)} tone="violet" />
            {!hideCogs ? <SummaryCard label="Cost" value={costDisplay()} tone="slate" /> : null}
            {!hideStockCount ? (
              <SummaryCard label="Stock" value={stockDisplay()} tone="emerald" />
            ) : (
              <SummaryCard label="Stock" value="—" tone="slate" />
            )}
            {(product.msp || msp) > 0 ? (
              <SummaryCard label="MSP" value={formatMoney(product.msp || msp)} tone="blue" />
            ) : null}
          </div>

          <PanelSection title="Product information">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
              <InfoCell
                label="Name"
                value={product.name || "—"}
                copyText={product.name || undefined}
                className="sm:col-span-2"
              />
              <InfoCell label="Company" value={product.company_name || "—"} />
              <InfoCell label="Category" value={product.category || "—"} />
              <div className="border-b border-slate-200 px-4 py-3 sm:col-span-2">
                <div className="flex items-center justify-between h-full">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Trending</p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {currentProduct.trending ? "This product appears in Trending Products" : "Mark this product as trending"}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {canManageEcomAndTrending && (
                      <Switch
                        checked={Boolean(currentProduct.trending)}
                        disabled={isUpdatingTrending}
                        onCheckedChange={handleToggleTrending}
                        aria-label="Mark product as trending"
                      />
                    )}
                    <span
                      className={cn(
                        "inline-flex w-[70px] justify-center items-center rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider",
                        currentProduct.trending
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-slate-200 bg-slate-50 text-slate-500",
                      )}
                    >
                      {currentProduct.trending ? "ON ●" : "OFF ○"}
                    </span>
                  </div>
                </div>
              </div>
              {product.shelf ? <InfoCell label="Shelf" value={product.shelf} /> : null}
              {product.color ? <InfoCell label="Colour" value={product.color} /> : null}
              {product.size ? <InfoCell label="Size" value={product.size} /> : null}
              {product.suitable_for ? <InfoCell label="Suitable for" value={product.suitable_for} /> : null}
              <InfoCell
                label="Created"
                value={product.created_at ? format(new Date(product.created_at), "dd-MM-yyyy") : "—"}
              />
              <InfoCell
                label="Updated"
                value={product.updated_at ? format(new Date(product.updated_at), "dd-MM-yyyy") : "—"}
              />
              <div className="border-b border-slate-200 px-4 py-3 sm:col-span-2 lg:col-span-4 bg-slate-50/50">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">E-Commerce Store Listing</p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    {canManageEcomAndTrending && (
                      <Switch
                        checked={(currentProduct.own_ecom_status || "active") !== "not_listed"}
                        disabled={updatingPlatform === "own_ecom"}
                        onCheckedChange={() => handleTogglePlatformStatus("own_ecom", currentProduct.own_ecom_status || "active")}
                        aria-label="Toggle e-commerce store listing"
                      />
                    )}
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
                        (currentProduct.own_ecom_status || "active") === "not_listed"
                          ? "border-amber-200 bg-amber-50 text-amber-700"
                          : "border-emerald-200 bg-emerald-50 text-emerald-700",
                      )}
                    >
                      {(currentProduct.own_ecom_status || "active") === "not_listed" ? "○ Unlisted from Store" : "● Listed on Store"}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <a
                      href={getEcommerceProductUrl(currentProduct.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 break-all text-xs font-medium text-brand-blue hover:underline bg-white px-2.5 py-1 rounded border border-slate-200 shadow-xs"
                    >
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                      <span>{getEcommerceProductUrl(currentProduct.id)}</span>
                    </a>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(getEcommerceProductUrl(currentProduct.id))
                          toast({ title: "Copied", description: "E-Commerce product link copied to clipboard." })
                        } catch {
                          toast({ title: "Copy failed", description: "Could not copy link to clipboard.", variant: "destructive" })
                        }
                      }}
                      className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-700 border border-slate-200 bg-white"
                      title="Copy e-commerce link"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
              {productLinks.length > 0
                ? productLinks.map((entry, index) => (
                    <InfoCell
                      key={`${entry.name}-${entry.url}-${index}`}
                      label={entry.name}
                      value={
                        <a
                          href={entry.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="break-all text-brand-blue hover:underline"
                        >
                          {entry.url}
                        </a>
                      }
                      className="sm:col-span-2 lg:col-span-4"
                    />
                  ))
                : null}
              {currentProduct.description ? (
                <InfoCell label="Description" value={currentProduct.description} className="sm:col-span-2 lg:col-span-4" />
              ) : null}
            </div>
          </PanelSection>

          <PanelSection title="Media">
              <div className="flex items-center justify-between gap-2 px-4 pt-3">
                <p className="text-xs text-slate-500">
                  {(() => {
                    const allMedia = parseProductMedia(currentProduct)
                    const photoCount = allMedia.filter((m) => m.type === "image").length
                    const videoCount = allMedia.filter((m) => m.type === "video").length
                    return `${photoCount} photo${photoCount === 1 ? "" : "s"}${videoCount > 0 ? ` + ${videoCount} video${videoCount === 1 ? "" : "s"}` : ""}`
                  })()}
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 shrink-0 border-slate-200 bg-white px-3 text-xs flex items-center gap-1.5 hover:bg-slate-50 hover:text-brand-blue"
                    onClick={() => {
                      setSelectedMediaIndex(0)
                      setIsMediaViewerOpen(true)
                    }}
                    disabled={mediaItems.length === 0}
                    title={mediaItems.length === 0 ? "No media available to view" : "View media in fullscreen viewer"}
                  >
                    <Eye className="h-3.5 w-3.5 text-slate-500" />
                    View Media
                  </Button>
                  {!hideManageMedia && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 shrink-0 border-slate-200 bg-white px-3 text-xs"
                      onClick={() => setIsMediaManageOpen(true)}
                    >
                      Manage Media
                    </Button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 p-4 md:grid-cols-4">
                {parseProductMedia(currentProduct).map((item, index) =>
                  item.type === "image" ? (
                    <button
                      key={`${item.url}-${index}`}
                      type="button"
                      onClick={() => {
                        setSelectedMediaIndex(index)
                        setIsMediaViewerOpen(true)
                      }}
                      className="group relative overflow-hidden rounded-lg border border-slate-200 bg-white text-left transition hover:border-brand-blue hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-brand-blue/30"
                      title="Click to view full photo with zoom"
                    >
                      <img
                        src={item.url}
                        alt={`${currentProduct.name} ${index + 1}`}
                        className="h-24 w-full object-cover transition-transform duration-200 group-hover:scale-105"
                      />
                      <span
                        className={`absolute top-1.5 right-1.5 z-10 rounded px-1.5 py-0.5 text-[10px] font-bold text-white shadow ${
                          item.priority === 1 ? "bg-emerald-600" : "bg-amber-600"
                        }`}
                      >
                        {item.priority}
                      </span>
                      <div className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 transition-opacity group-hover:opacity-100">
                        <span className="flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm shadow">
                          <ZoomIn className="h-3 w-3" />
                          View
                        </span>
                      </div>
                    </button>
                  ) : (
                    <div
                      key={`${item.url}-${index}`}
                      className="col-span-2 overflow-hidden rounded-lg border border-slate-200 bg-white p-1 md:col-span-4"
                    >
                      <div className="relative group">
                        <video controls className="max-h-40 w-full rounded-md">
                          <source src={item.url} />
                        </video>
                        <span
                          className={`absolute top-2 left-2 z-10 rounded px-1.5 py-0.5 text-[10px] font-bold text-white shadow ${
                            item.priority === 1 ? "bg-emerald-600" : "bg-amber-600"
                          }`}
                        >
                          Priority {item.priority}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedMediaIndex(index)
                            setIsMediaViewerOpen(true)
                          }}
                          className="absolute top-2 right-2 flex items-center gap-1 rounded bg-black/70 px-2 py-1 text-[11px] font-medium text-white backdrop-blur-sm opacity-90 hover:opacity-100 transition shadow hover:bg-black/90"
                          title="Open video in viewer"
                        >
                          <Maximize2 className="h-3 w-3" />
                          Expand
                        </button>
                      </div>
                    </div>
                  )
                )}
              </div>
          </PanelSection>

          <PanelSection title="Marketplace & Store Listing">
            <div className="grid grid-cols-2 gap-px bg-slate-200 md:grid-cols-4">
              {platformStatuses.map((platform) => (
                <div key={platform.key} className="bg-white px-4 py-3 flex flex-col justify-between">
                  <div className="flex items-center justify-between mb-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                      {platform.label}
                    </p>
                    <Switch
                      checked={platform.status === "active"}
                      disabled={updatingPlatform === platform.key}
                      onCheckedChange={() => handleTogglePlatformStatus(platform.key as PlatformKey, platform.status)}
                    />
                  </div>
                  <span
                    className={cn(
                      "mt-1 inline-flex w-fit rounded-full border px-2.5 py-0.5 text-xs font-medium",
                      platform.status === "active"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                        : platform.status === "archived"
                          ? "border-amber-200 bg-amber-50 text-amber-700"
                          : "border-slate-200 bg-slate-50 text-slate-600",
                    )}
                  >
                    {getPlatformStatusLabel(platform.status)}
                  </span>
                </div>
              ))}
            </div>
          </PanelSection>

          {(() => {
            let attrs: any[] = []
            try {
              if (product.attributes) {
                attrs =
                  typeof product.attributes === "string" ? JSON.parse(product.attributes) : product.attributes
              }
            } catch {
              attrs = []
            }
            return attrs.length > 0 ? (
              <PanelSection title="Attributes">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
                  {attrs.map((attr: any, idx: number) => (
                    <InfoCell key={idx} label={attr.key} value={attr.value || "—"} />
                  ))}
                </div>
              </PanelSection>
            ) : null
          })()}

          {product.barcode ? (
            <PanelSection title="Barcode">
              <div className="flex flex-col items-center px-4 py-4">
                <div id="barcodeContainer" className="w-full max-w-xs" />
                <p className="mt-2 text-sm font-medium text-slate-700">{product.barcode}</p>
              </div>
            </PanelSection>
          ) : null}

          {product.has_variants && product.variants && product.variants.length > 0 && (
            <PanelSection title="Product Variants">
              <div className="overflow-x-auto">
                <table className="min-w-full border-separate border-spacing-0 text-sm">
                  <thead>
                    <tr className={tableHeadClass}>
                      <th className="whitespace-nowrap px-4 py-2.5 text-left">Variant Name</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-left">SKU</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-left">Barcode</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-right">MRP</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-right">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {product.variants.map((v: any, index: number) => (
                      <tr
                        key={v.id}
                        className={cn(
                          "border-b border-slate-200",
                          index % 2 === 0 ? "bg-white" : "bg-slate-50/60",
                        )}
                      >
                        <td className="px-4 py-2.5 font-medium text-slate-800">{v.variant_name}</td>
                        <td className="px-4 py-2.5 text-slate-600">{v.sku || "—"}</td>
                        <td className="px-4 py-2.5 text-slate-600">{v.barcode || "—"}</td>
                        <td className="px-4 py-2.5 text-right text-slate-800">
                          {v.mrp !== null && v.mrp !== undefined && Number(v.mrp) > 0 ? `${currency} ${Number(v.mrp).toFixed(2)}` : (v.price !== null && v.price !== undefined ? `${currency} ${Number(v.price).toFixed(2)}` : `Default (${currency} ${Number(product.mrp || product.price || 0).toFixed(2)})`)}
                        </td>
                        <td className="px-4 py-2.5 text-right text-slate-800">
                          {!hideCogs && (v.wholesale_price !== null && v.wholesale_price !== undefined ? `${currency} ${Number(v.wholesale_price).toFixed(2)}` : `Default (${currency} ${Number(product.wholesale_price || 0).toFixed(2)})`)}
                          {hideCogs && "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </PanelSection>
          )}

          {product.is_batch_managed && product.batches && product.batches.length > 0 && (
            <PanelSection title="Active Inventory Batches">
              <div className="overflow-x-auto">
                <table className="min-w-full border-separate border-spacing-0 text-sm">
                  <thead>
                    <tr className={tableHeadClass}>
                      <th className="whitespace-nowrap px-4 py-2.5 text-left">Batch Number</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-left">Variant</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-left">Mfg. Date</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-left">Expiry Date</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-right">Purchase Price</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-right">MRP</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-right">Stock</th>
                    </tr>
                  </thead>
                  <tbody>
                    {product.batches.map((b: any, index: number) => {
                      const mfg = b.manufacture_date ? format(new Date(b.manufacture_date), "dd-MM-yyyy") : "—"
                      const exp = b.expiry_date ? format(new Date(b.expiry_date), "dd-MM-yyyy") : "—"
                      const totalStock = Array.isArray(b.stocks) ? b.stocks.reduce((acc: number, cur: any) => acc + Number(cur.stock || 0), 0) : 0
                      return (
                        <tr
                          key={b.id}
                          className={cn(
                            "border-b border-slate-200",
                            index % 2 === 0 ? "bg-white" : "bg-slate-50/60",
                          )}
                        >
                          <td className="px-4 py-2.5 font-medium text-slate-800">{b.batch_no || b.batch_number}</td>
                          <td className="px-4 py-2.5 text-slate-600">{b.variant_name || "Default"}</td>
                          <td className="px-4 py-2.5 text-slate-600">{mfg}</td>
                          <td className="px-4 py-2.5 text-slate-600">{exp}</td>
                          <td className="px-4 py-2.5 text-right text-slate-800">
                            {!hideCogs && `${currency} ${Number(b.cost_price || b.purchase_price || 0).toFixed(2)}`}
                            {hideCogs && "—"}
                          </td>
                          <td className="px-4 py-2.5 text-right text-slate-800">
                            {currency} {Number(b.selling_price || 0).toFixed(2)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold text-emerald-700">{totalStock}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </PanelSection>
          )}

          {!hideStockCount && !privacyMode && deviceStocks.length > 0 ? (
            <PanelSection title="Stock by device">
              <div className="overflow-x-auto">
                <table className="min-w-full border-separate border-spacing-0 text-sm">
                  <thead>
                    <tr className={tableHeadClass}>
                      <th className="whitespace-nowrap px-4 py-2.5 text-left">Device</th>
                      <th className="whitespace-nowrap px-4 py-2.5 text-right">Stock</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deviceStocks.map((row, index) => (
                      <tr
                        key={row.device_id}
                        className={cn(
                          "border-b border-slate-200",
                          index % 2 === 0 ? "bg-white" : "bg-slate-50/60",
                        )}
                      >
                        <td className="px-4 py-2.5 text-slate-800">
                          {row.device_name}
                          {row.is_current_device ? (
                            <span className="ml-2 text-xs text-violet-700">Current</span>
                          ) : null}
                          {row.variant_name && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {row.variant_name} {row.batch_no ? `| ${row.batch_no}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium text-slate-800">{row.stock}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </PanelSection>
          ) : null}

          {!hideStockHistory && !hideStockCount ? (
            <PanelSection
              title="Stock history"
              action={
                <div className="flex flex-wrap items-center gap-2">
                  {isHistoryLimited && hasMoreHistory ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleLoadAllHistory}
                      disabled={isLoadingAllHistory}
                      className="h-7 border-slate-200 bg-white px-2 text-[11px]"
                    >
                      {isLoadingAllHistory ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
                      Show all
                    </Button>
                  ) : null}
                  <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
                    {(["current", "other", "all"] as const).map((filter) => (
                      <button
                        key={filter}
                        type="button"
                        onClick={() => setHistoryFilter(filter)}
                        className={cn(
                          "rounded px-2 py-1 text-[11px] font-medium transition-colors",
                          historyFilter === filter
                            ? "bg-violet-600 text-white"
                            : "text-slate-600 hover:text-slate-900",
                        )}
                      >
                        {filter === "current" ? "Current" : filter === "other" ? "Other" : "All"}
                      </button>
                    ))}
                  </div>
                </div>
              }
            >
              {isLoading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
                </div>
              ) : filteredHistory.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="min-w-full border-separate border-spacing-0 text-sm">
                    <thead>
                      <tr className={tableHeadClass}>
                        <th className="whitespace-nowrap px-4 py-2.5 text-left">Date</th>
                        <th className="whitespace-nowrap px-4 py-2.5 text-left">Type</th>
                        <th className="whitespace-nowrap px-4 py-2.5 text-left">Device</th>
                        <th className="whitespace-nowrap px-4 py-2.5 text-center">Qty</th>
                        <th className="whitespace-nowrap px-4 py-2.5 text-left">Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredHistory.map((item, index) => {
                        const typeInfo = getTypeInfo(
                          item.type,
                          item.reference_type,
                          item.reference_id,
                          item.notes,
                          item.quantity,
                        )
                        const isDecrease =
                          item.quantity < 0 ||
                          (item.type === "adjustment" &&
                            typeof item.notes === "string" &&
                            /\b(decrease|decreased|reduction|deduct)\b/i.test(item.notes))
                        const displayQty = Math.abs(item.quantity)

                        return (
                          <tr
                            key={item.id}
                            className={cn(
                              "border-b border-slate-200",
                              index % 2 === 0 ? "bg-white" : "bg-slate-50/60",
                            )}
                          >
                            <td className="whitespace-nowrap px-4 py-2.5 text-slate-700 align-top">
                              {format(new Date(item.date), "dd-MM-yyyy")}
                            </td>
                            <td className="px-4 py-2.5 align-top">
                              <span
                                className={cn(
                                   "inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium",
                                  privacyMode ? "bg-slate-100 text-slate-500" : typeInfo.color,
                                )}
                              >
                                {privacyMode ? "***" : typeInfo.label}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-slate-700 align-top">
                              {privacyMode ? "***" : item.device_name || "Unknown"}
                            </td>
                            <td className="px-4 py-2.5 text-center align-top">
                              {privacyMode ? (
                                <span className="text-slate-400">***</span>
                              ) : (
                                <span className={isDecrease ? "text-rose-600" : "text-emerald-700"}>
                                  {isDecrease ? "-" : "+"}
                                  {displayQty}
                                </span>
                              )}
                            </td>
                            <td
                              className="min-w-[240px] max-w-xl px-4 py-2.5 text-slate-700 whitespace-pre-wrap break-words leading-relaxed align-top"
                              title={item.notes || undefined}
                            >
                              {privacyMode
                                ? "***"
                                : item.notes
                                  ? item.notes
                                      .split(/((?:Sale|Job Card|Purchase)\s*#\d+)/gi)
                                      .map((part: string, partIdx: number) => {
                                        const match = part.match(/^(Sale|Job Card|Purchase)\s*#(\d+)$/i)
                                        if (!match) return part
                                        const kind = match[1].toLowerCase()
                                        const refId = Number(match[2])
                                        return (
                                          <button
                                            key={partIdx}
                                            type="button"
                                            onClick={() => {
                                              if (kind === "purchase") {
                                                setSelectedPurchaseId(refId)
                                              } else {
                                                setSelectedSaleId(refId)
                                              }
                                            }}
                                            className="font-medium text-violet-600 underline decoration-violet-300 underline-offset-2 hover:text-violet-800"
                                          >
                                            {part}
                                          </button>
                                        )
                                      })
                                  : "—"}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                  {historyFilter === "current"
                    ? "No stock history for current device"
                    : historyFilter === "other"
                      ? "No stock history for other devices"
                      : "No stock history available"}
                </p>
              )}
            </PanelSection>
          ) : null}
      <ViewSaleModal
        isOpen={selectedSaleId !== null}
        onClose={() => setSelectedSaleId(null)}
        saleId={selectedSaleId}
        currency={currency}
      />
      <ViewPurchaseModal
        isOpen={selectedPurchaseId !== null}
        onClose={() => setSelectedPurchaseId(null)}
        purchaseId={selectedPurchaseId}
        currency={currency}
      />
    </>
  )

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
        <div className="shrink-0 border-b border-slate-200 bg-[#F1F4F9] px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">{toolbarActions}</div>
            <div className="flex shrink-0 items-center gap-2">
              {onEdit ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 border-slate-200 bg-white px-3 text-xs"
                  onClick={onEdit}
                >
                  Edit
                </Button>
              ) : null}
              {onDelete ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 border-red-200 bg-white px-3 text-xs text-red-600 hover:bg-red-50"
                  onClick={onDelete}
                >
                  Delete
                </Button>
              ) : null}
              <button
                type="button"
                onClick={onClose}
                className="rounded-md p-1 text-slate-500 hover:bg-white hover:text-slate-800"
                aria-label="Back"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            </div>
          </div>
        </div>
        <div
          className="min-h-0 flex-1 touch-pan-y space-y-3 overflow-y-auto overscroll-contain p-4"
        >
          {detailBody}
        </div>
        <TagPreviewModal
          isOpen={isTagPreviewOpen}
          onClose={() => setIsTagPreviewOpen(false)}
          product={product}
          copies={printCopies}
          currency={currency}
        />
        <ProductMediaViewerModal
          isOpen={isMediaViewerOpen}
          onClose={() => setIsMediaViewerOpen(false)}
          mediaItems={mediaItems}
          initialIndex={selectedMediaIndex}
          productName={currentProduct?.name}
          productSku={currentProduct?.barcode || currentProduct?.sku}
        />
        {!hideManageMedia && isMediaManageOpen && (
          <StaffMediaEditModal
            isOpen={isMediaManageOpen}
            onClose={() => setIsMediaManageOpen(false)}
            product={currentProduct}
            onSuccess={(updated) => {
              const merged = { ...currentProduct, ...updated }
              setCurrentProduct(merged)
              dispatch(updateProduct(merged))
            }}
          />
        )}
      </div>
    )
}
