"use client"

import { useMemo, useState, useEffect, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { format } from "date-fns"
import { 
  Loader2, 
  Copy, 
  ImageIcon, 
  Film, 
  Plus, 
  ExternalLink, 
  Package, 
  Tag, 
  MapPin, 
  CheckCircle2, 
  AlertTriangle, 
  XCircle,
  Share2,
  Sparkles,
  Eye
} from "lucide-react"
import { useToast } from "@/components/ui/use-toast"
import { cn } from "@/lib/utils"
import { parseProductMedia } from "@/lib/product-media"
import { parseProductLinks, getEcommerceProductUrl } from "@/lib/product-links"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ShareProductButton } from "@/components/shared/share-product-button"
import { useAppSelector } from "@/store/hooks"
import { selectDevice, selectDeviceCurrency } from "@/store/slices/deviceSlice"
import { selectActiveStaff } from "@/store/slices/staffSlice"
import { 
  updateProductTrendingStatus, 
  updateProductPlatformStatus, 
  type PlatformKey, 
  type PlatformStatus 
} from "@/app/actions/product-actions"
import { notifyError, notifySuccess } from "@/lib/notifications"
import { canManageEcomAndTrending } from "@/lib/staff-restrictions"
import StaffMediaEditModal from "./staff-media-edit-modal"
import { ProductMediaViewerModal } from "@/components/products/product-media-viewer-modal"

interface StaffViewProductModalProps {
  isOpen: boolean
  onClose: () => void
  product: any
  currency?: string
  onProductUpdated?: (updatedProduct: any) => void
  isMediaManager?: boolean
}

function InfoItem({
  label,
  value,
  icon,
  copyText,
  className = "",
}: {
  label: string
  value: ReactNode
  icon?: ReactNode
  copyText?: string
  className?: string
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
    <div className={cn("p-3 rounded-xl bg-slate-50 border border-slate-100 flex flex-col justify-between min-w-0", className)}>
      <div className="flex items-center gap-1.5 text-slate-400 mb-1">
        {icon}
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{label}</span>
      </div>
      <div className="flex items-center justify-between gap-1.5 text-sm font-semibold text-slate-800 min-w-0">
        <div className="truncate min-w-0 flex-1">{value}</div>
        {copyText && (
          <button
            type="button"
            onClick={handleCopy}
            className="shrink-0 p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-md transition-colors"
            title={`Copy ${label}`}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  )
}

export default function StaffViewProductModal({
  isOpen,
  onClose,
  product,
  currency: currencyProp,
  onProductUpdated,
  isMediaManager: isMediaManagerProp,
}: StaffViewProductModalProps) {
  const { toast } = useToast()
  const device = useAppSelector(selectDevice)
  const deviceCurrency = useAppSelector(selectDeviceCurrency)
  const activeStaff = useAppSelector(selectActiveStaff)
  const isMediaManager = isMediaManagerProp ?? Boolean(activeStaff?.role === "media_manager")
  const canManageEcom = isMediaManagerProp ?? canManageEcomAndTrending(activeStaff)

  const currency = currencyProp || deviceCurrency || "INR"
  const currentDeviceId = device?.id || undefined

  const [localProduct, setLocalProduct] = useState<any>(null)
  useEffect(() => {
    if (product) {
      setLocalProduct(product)
    }
  }, [product])

  const activeProduct = product || localProduct

  const [isMediaEditOpen, setIsMediaEditOpen] = useState(false)
  const [isMediaViewerOpen, setIsMediaViewerOpen] = useState(false)
  const [selectedImageIndex, setSelectedImageIndex] = useState(0)
  const [activeMediaTab, setActiveMediaTab] = useState<"images" | "video">("images")

  const [isUpdatingTrending, setIsUpdatingTrending] = useState(false)
  const [updatingPlatform, setUpdatingPlatform] = useState<string | null>(null)

  const msp = Number(activeProduct?.variants?.[0]?.msp || activeProduct?.msp || 0)
  const retailPrice = Number(activeProduct?.mrp || activeProduct?.price || activeProduct?.msp || 0)
  const barcodeValue = activeProduct?.barcode || activeProduct?.variants?.[0]?.barcode || product?.barcode || ""

  const handleToggleTrending = async () => {
    if (!activeProduct?.id) return
    const nextStatus = !activeProduct.trending
    setIsUpdatingTrending(true)
    try {
      const res = await updateProductTrendingStatus(activeProduct.id, nextStatus, currentDeviceId)
      if (res.success && res.data) {
        const updated = { ...activeProduct, ...res.data, trending: nextStatus }
        setLocalProduct(updated)
        if (onProductUpdated) onProductUpdated(updated)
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

  const handleTogglePlatformStatus = async (platformKey: PlatformKey, currentStatus: string) => {
    if (!activeProduct?.id) return
    const nextStatus: PlatformStatus = currentStatus === "active" ? "not_listed" : "active"
    setUpdatingPlatform(platformKey)
    try {
      const res = await updateProductPlatformStatus(activeProduct.id, platformKey, nextStatus, currentDeviceId)
      if (res.success && res.data) {
        const updated = { ...activeProduct, ...res.data }
        setLocalProduct(updated)
        if (onProductUpdated) onProductUpdated(updated)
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

  const platformStatuses = [
    { key: "amazon" as PlatformKey, label: "Amazon", status: activeProduct?.amazon_status || "not_listed" },
    { key: "flipkart" as PlatformKey, label: "Flipkart", status: activeProduct?.flipkart_status || "not_listed" },
    { key: "meesho" as PlatformKey, label: "Meesho", status: activeProduct?.meesho_status || "not_listed" },
    { key: "own_ecom" as PlatformKey, label: "Own Ecom", status: activeProduct?.own_ecom_status || "active" },
  ]

  const mediaImageUrls = useMemo(() => {
    if (!activeProduct) return []
    let urls: string[] = []
    if (Array.isArray(activeProduct.image_urls)) {
      urls = activeProduct.image_urls.filter((url: unknown) => typeof url === "string" && url.trim().length > 0) as string[]
    } else if (typeof activeProduct.image_urls === "string" && activeProduct.image_urls.trim()) {
      try {
        const parsed = JSON.parse(activeProduct.image_urls)
        if (Array.isArray(parsed)) {
          urls = parsed.filter((url) => typeof url === "string" && url.trim().length > 0)
        }
      } catch {
        urls = []
      }
    }
    if (urls.length === 0 && activeProduct.image_url) {
      urls = [activeProduct.image_url]
    }
    return urls.slice(0, 8)
  }, [activeProduct])

  const mediaVideoUrl = typeof activeProduct?.video_url === "string" && activeProduct.video_url.trim() ? activeProduct.video_url.trim() : null

  const productLinks = useMemo(() => {
    if (!activeProduct) return []
    return parseProductLinks(activeProduct.links || activeProduct.link)
  }, [activeProduct])

  useEffect(() => {
    setSelectedImageIndex(0)
    setActiveMediaTab("images")
  }, [activeProduct?.id])

  useEffect(() => {
    if (!isOpen) {
      setIsMediaViewerOpen(false)
      setIsMediaEditOpen(false)
    }
  }, [isOpen])

  useEffect(() => {
    if (barcodeValue && isOpen && typeof window !== "undefined") {
      import("jsbarcode")
        .then((JsBarcode) => {
          const container = document.getElementById("staffBarcodeContainer")
          if (container) {
            container.innerHTML = ""
            const canvas = document.createElement("canvas")
            container.appendChild(canvas)
            JsBarcode.default(canvas, barcodeValue, {
              format: "CODE128",
              width: 2,
              height: 55,
              displayValue: false,
            })
          }
        })
        .catch((err) => console.error("Failed to load JsBarcode:", err))
    }
  }, [barcodeValue, isOpen])

  const formatMoney = (amount: number | string) => {
    const num = typeof amount === "string" ? Number.parseFloat(amount) : amount
    if (Number.isNaN(num)) return `${currency} 0.00`
    return `${currency} ${num.toFixed(2)}`
  }

  const stockBadge = () => {
    if (activeProduct?.stock === null) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
          Hidden
        </span>
      )
    }
    const stock = Math.max(0, Number(activeProduct?.stock) || 0)
    if (stock <= 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-red-50 text-red-700 border border-red-200 shadow-sm">
          <XCircle className="h-3.5 w-3.5 text-red-500" /> Out of stock
        </span>
      )
    }
    if (stock <= 5) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 shadow-sm">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-500" /> {stock} · Low Stock
        </span>
      )
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 shadow-sm">
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" /> {stock} · In Stock
      </span>
    )
  }

  if (!activeProduct) return null

  const mainImageUrl = mediaImageUrls[selectedImageIndex] || mediaImageUrls[0] || null

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="w-[96vw] max-w-5xl p-0 overflow-hidden bg-slate-50 flex flex-col max-h-[92vh] rounded-2xl shadow-2xl border-slate-200">
          {/* Header */}
          <DialogHeader className="px-5 sm:px-6 py-4 border-b border-slate-200 bg-white shrink-0 flex flex-row items-center justify-between pr-12">
            <div className="flex items-center gap-3 min-w-0">
              <div className="p-2 rounded-xl bg-violet-50 text-violet-600 border border-violet-100 shrink-0">
                <Package className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <DialogTitle className="text-base sm:text-lg font-bold text-slate-900 truncate">
                  {activeProduct.name || "Product Details"}
                </DialogTitle>
                <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-500">
                  {activeProduct.category && (
                    <span className="font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md">
                      {activeProduct.category}
                    </span>
                  )}
                  {activeProduct.company_name && (
                    <span className="font-medium text-slate-500">
                      Brand: <strong className="text-slate-700">{activeProduct.company_name}</strong>
                    </span>
                  )}
                </div>
              </div>
            </div>
          </DialogHeader>

          {/* Main Scrollable Content */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
            
            {/* Top Grid: Hero Media Showcase (Left) vs Specs & Pricing (Right) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              
              {/* LEFT COLUMN: Main Hero Media Showcase */}
              <div className="lg:col-span-5 flex flex-col space-y-3">
                
                {/* Main Hero Viewer Container */}
                <div className="relative w-full aspect-square bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex items-center justify-center group">
                  
                  {/* Floating Top Badges */}
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between z-10 pointer-events-none">
                    <span className="bg-slate-900/70 backdrop-blur-md text-white text-[11px] font-medium px-2.5 py-1 rounded-full shadow">
                      {activeMediaTab === "video" ? "Video View" : `Photo ${mediaImageUrls.length > 0 ? selectedImageIndex + 1 : 0} of ${mediaImageUrls.length}`}
                    </span>
                    <div className="pointer-events-auto">
                      {stockBadge()}
                    </div>
                  </div>

                  {activeMediaTab === "video" && mediaVideoUrl ? (
                    <div className="w-full h-full bg-slate-950 flex items-center justify-center p-2">
                      <video controls className="w-full max-h-full rounded-xl object-contain">
                        <source src={mediaVideoUrl} />
                        Your browser does not support the video tag.
                      </video>
                    </div>
                  ) : mainImageUrl ? (
                    <button
                      type="button"
                      onClick={() => setIsMediaViewerOpen(true)}
                      className="w-full h-full relative cursor-zoom-in group/img"
                      title="Click to view full photo with zoom"
                    >
                      <img
                        src={mainImageUrl}
                        alt={activeProduct.name || "Product"}
                        className="w-full h-full object-contain p-2 transition-transform duration-300 group-hover/img:scale-105"
                      />
                      <div className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 group-hover/img:opacity-100 transition-opacity">
                        <span className="flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-sm shadow">
                          <Eye className="h-3.5 w-3.5" />
                          View Media
                        </span>
                      </div>
                    </button>
                  ) : (
                    <div className="flex flex-col items-center justify-center text-slate-300 p-6 text-center">
                      <Package className="h-16 w-16 mb-2 stroke-[1.2]" />
                      <p className="text-xs text-slate-400 font-medium">No product photo uploaded</p>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setIsMediaEditOpen(true)}
                        className="mt-3 text-xs border-violet-200 text-violet-700 hover:bg-violet-50"
                      >
                        <Plus className="h-3.5 w-3.5 mr-1" />
                        Upload Image
                      </Button>
                    </div>
                  )}
                </div>

                {/* Thumbnails & Video Toggle Toolbar */}
                <div className="flex items-center gap-2 overflow-x-auto pb-1 pt-1">
                  {mediaImageUrls.map((url, idx) => {
                    const itemPriority = parseProductMedia(activeProduct).find((m) => m.url === url)?.priority ?? 1
                    return (
                    <button
                      key={`${url}-${idx}`}
                      type="button"
                      onClick={() => {
                        setSelectedImageIndex(idx)
                        setActiveMediaTab("images")
                      }}
                      className={cn(
                        "relative h-14 w-14 rounded-xl overflow-hidden border-2 bg-white shrink-0 transition-all p-0.5",
                        activeMediaTab === "images" && selectedImageIndex === idx
                          ? "border-violet-600 ring-2 ring-violet-500/20 shadow-sm scale-105"
                          : "border-slate-200 hover:border-slate-300 opacity-70 hover:opacity-100"
                      )}
                    >
                      <img src={url} alt="" className="h-full w-full object-cover rounded-lg" />
                      <span
                        className={cn(
                          "absolute top-0.5 right-0.5 rounded px-1 text-[9px] font-bold text-white shadow",
                          itemPriority === 1 ? "bg-emerald-600" : "bg-amber-600"
                        )}
                      >
                        {itemPriority}
                      </span>
                    </button>
                  )})}

                  {mediaVideoUrl && (
                    <button
                      type="button"
                      onClick={() => setActiveMediaTab("video")}
                      className={cn(
                        "h-14 w-14 rounded-xl border-2 bg-slate-900 text-white shrink-0 transition-all flex flex-col items-center justify-center p-1",
                        activeMediaTab === "video"
                          ? "border-violet-500 ring-2 ring-violet-500/20 shadow-sm scale-105"
                          : "border-slate-700 hover:border-slate-600 opacity-80 hover:opacity-100"
                      )}
                      title="Play video"
                    >
                      <Film className="h-5 w-5 text-violet-400" />
                      <span className="text-[9px] font-semibold mt-0.5">Video</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsMediaEditOpen(true)}
                    className="h-14 px-3 rounded-xl border border-dashed border-violet-300 bg-violet-50/50 text-violet-700 hover:bg-violet-100/60 shrink-0 transition-colors flex flex-col items-center justify-center text-xs font-semibold"
                    title="Manage Photos & Video"
                  >
                    <ImageIcon className="h-4 w-4 mb-0.5 text-violet-600" />
                    <span className="text-[10px]">Edit Media</span>
                  </button>
                </div>
              </div>

              {/* RIGHT COLUMN: Price Cards & Product Information */}
              <div className="lg:col-span-7 flex flex-col justify-between space-y-4">
                
                {/* Price & Primary Metrics Cards */}
                {isMediaManager ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {/* MRP Card */}
                    <div className="rounded-2xl border border-violet-100 bg-violet-50/70 p-3 sm:p-4 shadow-xs flex flex-col justify-between min-h-[85px]">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-violet-700">MRP</span>
                      <p className="text-lg sm:text-xl font-bold text-violet-900 mt-1">
                        {formatMoney(activeProduct.mrp || activeProduct.price || 0)}
                      </p>
                    </div>

                    {/* MSP Card */}
                    <div className="rounded-2xl border border-blue-100 bg-blue-50/70 p-3 sm:p-4 shadow-xs flex flex-col justify-between min-h-[85px]">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-blue-700">MSP</span>
                      <p className="text-lg sm:text-xl font-bold text-blue-900 mt-1">
                        {formatMoney(activeProduct.msp || msp || 0)}
                      </p>
                    </div>

                    {/* Stock Card */}
                    <div className="rounded-2xl border border-emerald-100 bg-emerald-50/70 p-3 sm:p-4 shadow-xs flex flex-col justify-between min-h-[85px]">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700">Stock</span>
                      <p className="text-lg sm:text-xl font-bold text-emerald-900 mt-1">
                        {activeProduct.stock === null ? "—" : Math.max(0, Number(activeProduct.stock) || 0)}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {/* MRP Card */}
                    <div className="col-span-2 sm:col-span-1 rounded-2xl bg-gradient-to-br from-slate-900 via-indigo-950 to-violet-950 text-white p-4 shadow-md flex flex-col justify-between min-h-[90px]">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-violet-200/80">MRP</span>
                      <p className="text-xl sm:text-2xl font-black tracking-tight text-white mt-1">
                        {formatMoney(retailPrice)}
                      </p>
                    </div>

                    {/* Available Stock Card */}
                    <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-sm flex flex-col justify-between min-h-[90px]">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Available Stock</span>
                      <p className="text-xl sm:text-2xl font-black text-slate-800 mt-1">
                        {activeProduct.stock === null ? "—" : Math.max(0, Number(activeProduct.stock) || 0)}
                      </p>
                    </div>

                    {/* MSP Card (if available) */}
                    <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-sm flex flex-col justify-between min-h-[90px]">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">MSP</span>
                      <p className="text-xl sm:text-2xl font-black text-indigo-600 mt-1">
                        {msp > 0 ? formatMoney(msp) : "—"}
                      </p>
                    </div>
                  </div>
                )}

                {/* Trending Enabling Option */}
                {canManageEcom && (
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 flex items-center justify-between shadow-xs">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Trending</p>
                      <p className="mt-0.5 text-xs text-slate-600">
                        {activeProduct.trending ? "This product appears in Trending Products" : "Mark this product as trending"}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <Switch
                        checked={Boolean(activeProduct.trending)}
                        disabled={isUpdatingTrending}
                        onCheckedChange={handleToggleTrending}
                        aria-label="Mark product as trending"
                      />
                      <span
                        className={cn(
                          "inline-flex w-[70px] justify-center items-center rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider",
                          activeProduct.trending
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                            : "border-slate-200 bg-slate-50 text-slate-500",
                        )}
                      >
                        {activeProduct.trending ? "ON ●" : "OFF ○"}
                      </span>
                    </div>
                  </div>
                )}

                {/* Information Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <InfoItem label="Product Name" value={activeProduct.name} copyText={activeProduct.name} className="col-span-2" />
                  <InfoItem label="Category" value={activeProduct.category || "—"} />
                  {activeProduct.shelf ? <InfoItem label="Shelf Location" value={activeProduct.shelf} icon={<MapPin className="h-3.5 w-3.5" />} /> : null}
                  {activeProduct.color ? <InfoItem label="Colour" value={activeProduct.color} /> : null}
                  {activeProduct.size ? <InfoItem label="Size" value={activeProduct.size} /> : null}
                  {activeProduct.suitable_for ? <InfoItem label="Suitable for" value={activeProduct.suitable_for} className="col-span-2 sm:col-span-3" /> : null}
                  {isMediaManager && (
                    <>
                      <InfoItem
                        label="Created Date"
                        value={activeProduct.created_at ? format(new Date(activeProduct.created_at), "dd-MM-yyyy") : "—"}
                      />
                      <InfoItem
                        label="Updated Date"
                        value={activeProduct.updated_at ? format(new Date(activeProduct.updated_at), "dd-MM-yyyy") : "—"}
                      />
                    </>
                  )}
                </div>

                {/* E-Commerce Direct Link Box (Staff) or Full E-Commerce / Marketplace Section */}
                {canManageEcom ? (
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 sm:p-4 space-y-3.5 shadow-xs">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-2">E-Commerce Store Listing</p>
                      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg bg-slate-50/70 border border-slate-200/80">
                        <div className="flex items-center gap-3">
                          <Switch
                            checked={(activeProduct.own_ecom_status || "active") !== "not_listed"}
                            disabled={updatingPlatform === "own_ecom"}
                            onCheckedChange={() => handleTogglePlatformStatus("own_ecom", activeProduct.own_ecom_status || "active")}
                            aria-label="Toggle e-commerce store listing"
                          />
                          <span
                            className={cn(
                              "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium",
                              (activeProduct.own_ecom_status || "active") === "not_listed"
                                ? "border-amber-200 bg-amber-50 text-amber-700"
                                : "border-emerald-200 bg-emerald-50 text-emerald-700",
                            )}
                          >
                            {(activeProduct.own_ecom_status || "active") === "not_listed" ? "○ Unlisted from Store" : "● Listed on Store"}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <a
                            href={getEcommerceProductUrl(activeProduct.id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 break-all text-xs font-medium text-brand-blue hover:underline bg-white px-2.5 py-1 rounded border border-slate-200 shadow-xs"
                          >
                            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                            <span>{getEcommerceProductUrl(activeProduct.id)}</span>
                          </a>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(getEcommerceProductUrl(activeProduct.id))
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

                    {/* Marketplace Platforms (Amazon, Flipkart, Meesho) */}
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-2">Marketplace & Store Listing</p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {platformStatuses
                          .filter((p) => p.key !== "own_ecom")
                          .map((platform) => (
                            <div key={platform.key} className="rounded-lg border border-slate-200 p-2.5 bg-slate-50/50 flex flex-col justify-between gap-1.5">
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold text-slate-700">{platform.label}</span>
                                <Switch
                                  checked={platform.status === "active"}
                                  disabled={updatingPlatform === platform.key}
                                  onCheckedChange={() => handleTogglePlatformStatus(platform.key, platform.status)}
                                  aria-label={`Toggle ${platform.label} listing`}
                                />
                              </div>
                              <span
                                className={cn(
                                  "inline-flex w-fit rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
                                  platform.status === "active"
                                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                    : "border-slate-200 bg-white text-slate-500",
                                )}
                              >
                                {platform.status === "active" ? "Active ●" : "Not Listed ○"}
                              </span>
                            </div>
                          ))}
                      </div>
                    </div>

                    {/* External Product Links */}
                    {productLinks.length > 0 && (
                      <div className="pt-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1">External Links</p>
                        <div className="space-y-1">
                          {productLinks.map((entry, index) => (
                            <div key={index} className="flex items-center gap-2 text-xs">
                              <span className="font-medium text-slate-600">{entry.name}:</span>
                              <a href={entry.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline truncate">
                                {entry.url}
                              </a>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <ExternalLink className="h-4 w-4 text-indigo-600 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-indigo-500">E-Commerce Product Link</p>
                        <a
                          href={getEcommerceProductUrl(activeProduct.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs sm:text-sm font-semibold text-indigo-700 hover:underline truncate block"
                        >
                          {getEcommerceProductUrl(activeProduct.id)}
                        </a>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={async () => {
                        await navigator.clipboard.writeText(getEcommerceProductUrl(activeProduct.id))
                        toast({ title: "Link Copied", description: "Product URL copied to clipboard." })
                      }}
                      className="h-8 text-xs border-indigo-200 text-indigo-700 bg-white hover:bg-indigo-50 shrink-0"
                    >
                      <Copy className="h-3.5 w-3.5 mr-1" /> Copy Link
                    </Button>
                  </div>
                )}

                {/* Description */}
                {activeProduct.description && (
                  <div className="p-3.5 rounded-xl bg-white border border-slate-200">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Description</p>
                    <p className="text-xs sm:text-sm text-slate-700 whitespace-pre-line leading-relaxed">{activeProduct.description}</p>
                  </div>
                )}
              </div>
            </div>

            {/* Barcode Banner */}
            {barcodeValue ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">Product Barcode</h4>
                  <p className="text-sm font-mono font-bold text-slate-800 mt-0.5">{barcodeValue}</p>
                </div>
                <div className="flex flex-col items-center">
                  <div id="staffBarcodeContainer" className="bg-white p-1 rounded" />
                </div>
              </div>
            ) : isMediaManager ? (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-4 flex items-center justify-between">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">Product Barcode</h4>
                  <p className="text-xs text-slate-400 mt-0.5">No barcode assigned to this product</p>
                </div>
              </div>
            ) : null}

            {/* Product Variants Table */}
            {activeProduct.has_variants && activeProduct.variants && activeProduct.variants.length > 0 && (
              <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
                <div className="bg-slate-50 px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Product Variants</h3>
                  <span className="text-xs font-semibold text-slate-500">{activeProduct.variants.length} Variants</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-[#f8fafc] text-slate-600 border-b border-slate-200 text-xs font-semibold uppercase">
                      <tr>
                        <th className="px-4 py-3">Variant Name</th>
                        <th className="px-4 py-3">SKU</th>
                        <th className="px-4 py-3">Barcode</th>
                        <th className="px-4 py-3 text-right">MRP</th>
                        <th className="px-4 py-3 text-right">Stock</th>
                        <th className="px-4 py-3 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeProduct.variants.map((v: any, index: number) => (
                        <tr key={v.id} className={cn("hover:bg-slate-50", index % 2 === 1 && "bg-slate-50/50")}>
                          <td className="px-4 py-2.5 font-semibold text-slate-800">{v.variant_name || v.name}</td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{v.sku || "—"}</td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{v.barcode || "—"}</td>
                          <td className="px-4 py-2.5 text-right font-semibold text-slate-800">
                            {v.mrp !== null && v.mrp !== undefined && Number(v.mrp) > 0 ? formatMoney(v.mrp) : (v.selling_price !== null && v.selling_price !== undefined ? `${currency} ${Number(v.selling_price).toFixed(2)}` : formatMoney(retailPrice))}
                          </td>
                          <td className="px-4 py-2.5 text-right font-bold text-emerald-700">{v.device_stock || 0}</td>
                          <td className="px-4 py-2.5 text-center">
                            <ShareProductButton 
                              product={{
                                ...activeProduct,
                                variantName: v.variant_name || v.name,
                                sellingPrice: v.selling_price !== null && v.selling_price !== undefined ? v.selling_price : retailPrice,
                                stock: v.device_stock || 0,
                                barcode: v.barcode || activeProduct.barcode,
                                sku: v.sku || activeProduct.sku
                              }} 
                              currency={currency} 
                              currentDeviceId={currentDeviceId} 
                              className="h-7 border-violet-200 bg-white px-2.5 text-xs text-violet-700 hover:bg-violet-50"
                              label="Share" 
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Batch Inventory Table */}
            {activeProduct.is_batch_managed && activeProduct.batches && activeProduct.batches.length > 0 && (
              <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm">
                <div className="bg-slate-50 px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Active Inventory Batches</h3>
                  <span className="text-xs font-semibold text-slate-500">{activeProduct.batches.length} Batches</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-[#f8fafc] text-slate-600 border-b border-slate-200 text-xs font-semibold uppercase">
                      <tr>
                        <th className="px-4 py-3">Batch Number</th>
                        <th className="px-4 py-3">Variant</th>
                        <th className="px-4 py-3">Mfg. Date</th>
                        <th className="px-4 py-3">Expiry Date</th>
                        <th className="px-4 py-3 text-right">MRP</th>
                        <th className="px-4 py-3 text-right">Stock</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeProduct.batches.map((b: any, index: number) => {
                        const mfg = b.mfg_date ? format(new Date(b.mfg_date), "dd-MM-yyyy") : "—"
                        const exp = b.expiry_date ? format(new Date(b.expiry_date), "dd-MM-yyyy") : "—"
                        const totalStock = Array.isArray(b.stocks) ? b.stocks.reduce((acc: number, cur: any) => acc + Number(cur.stock || 0), 0) : 0
                        
                        return (
                          <tr key={b.id} className={cn("hover:bg-slate-50", index % 2 === 1 && "bg-slate-50/50")}>
                            <td className="px-4 py-2.5 font-mono font-semibold text-slate-800">{b.batch_number}</td>
                            <td className="px-4 py-2.5 text-slate-600">{b.variant_name || "Default"}</td>
                            <td className="px-4 py-2.5 text-xs text-slate-500">{mfg}</td>
                            <td className="px-4 py-2.5 text-xs text-slate-500">{exp}</td>
                            <td className="px-4 py-2.5 text-right font-semibold text-slate-800">
                              {currency} {Number(b.selling_price || 0).toFixed(2)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-bold text-emerald-700">{totalStock}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

          </div>
          
          {/* Modal Footer */}
          <div className="border-t border-slate-200 bg-white px-6 py-3.5 shrink-0 flex justify-between items-center">
            <div className="flex items-center gap-2">
              <ShareProductButton product={activeProduct} currency={currency} currentDeviceId={currentDeviceId} />
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsMediaViewerOpen(true)}
                disabled={mediaImageUrls.length === 0 && !mediaVideoUrl}
                className="border-slate-200 text-slate-700 bg-white hover:bg-slate-50 text-xs font-semibold h-9"
              >
                <Eye className="h-4 w-4 mr-1.5 text-slate-500" />
                View Media
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsMediaEditOpen(true)}
                className="border-violet-200 text-violet-700 bg-white hover:bg-violet-50 text-xs font-semibold h-9"
              >
                <ImageIcon className="h-4 w-4 mr-1.5 text-violet-600" />
                Edit Media
              </Button>
            </div>
            <Button onClick={onClose} variant="outline" size="sm" className="px-5 font-semibold text-xs h-9">
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ProductMediaViewerModal
        isOpen={isMediaViewerOpen}
        onClose={() => setIsMediaViewerOpen(false)}
        imageUrls={mediaImageUrls}
        videoUrl={mediaVideoUrl}
        initialIndex={activeMediaTab === "video" ? mediaImageUrls.length : selectedImageIndex}
        productName={activeProduct?.name}
        productSku={barcodeValue || activeProduct?.sku}
      />

      {isMediaEditOpen && (
        <StaffMediaEditModal
          isOpen={isMediaEditOpen}
          onClose={() => setIsMediaEditOpen(false)}
          product={activeProduct}
          onSuccess={(updatedProduct) => {
            if (onProductUpdated) {
              onProductUpdated(updatedProduct)
            }
          }}
        />
      )}
    </>
  )
}
