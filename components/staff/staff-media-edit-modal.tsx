"use client"

import { useState, useEffect, useRef, useTransition } from "react"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { useToast } from "@/components/ui/use-toast"
import { notifyError, notifySuccess } from "@/lib/notifications"
import { updateStaffProductMedia, getStaffProductMedia } from "@/app/actions/staff-inventory-actions"
import {
  parseProductMedia,
  sortProductMedia,
  syncLegacyMediaFields,
  type ProductMediaItem,
} from "@/lib/product-media"
import { uploadProductFileFromClient } from "@/lib/blob-client-upload"
import {
  compressImageForUpload,
  MAX_IMAGE_SIZE_BYTES,
  MAX_VIDEO_SIZE_BYTES,
} from "@/lib/media-upload-utils"
import {
  ImageIcon,
  Film,
  Upload,
  Trash2,
  Loader2,
  Plus,
  Package,
} from "lucide-react"
import { cn } from "@/lib/utils"

interface StaffMediaEditModalProps {
  isOpen: boolean
  onClose: () => void
  product: any
  onSuccess?: (updatedProduct: any) => void
}

export default function StaffMediaEditModal({
  isOpen,
  onClose,
  product,
  onSuccess,
}: StaffMediaEditModalProps) {
  const { toast } = useToast()
  const imageInputRef = useRef<HTMLInputElement>(null)
  const videoInputRef = useRef<HTMLInputElement>(null)

  const [imageUrls, setImageUrls] = useState<string[]>([])
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [mediaItems, setMediaItems] = useState<ProductMediaItem[]>([])
  const [isUploadingImage, setIsUploadingImage] = useState(false)
  const [imageUploadProgress, setImageUploadProgress] = useState(0)
  const [imageUploadStatus, setImageUploadStatus] = useState("")
  const [isUploadingVideo, setIsUploadingVideo] = useState(false)
  const [videoUploadProgress, setVideoUploadProgress] = useState(0)
  const [videoUploadStatus, setVideoUploadStatus] = useState("")
  const [isPending, startTransition] = useTransition()

  useEffect(() => {
    if (!product || !isOpen) return

    let urls: string[] = []
    if (Array.isArray(product.image_urls)) {
      urls = product.image_urls.filter(
        (url: unknown) => typeof url === "string" && url.trim().length > 0,
      ) as string[]
    } else if (typeof product.image_urls === "string" && product.image_urls.trim()) {
      try {
        const parsed = JSON.parse(product.image_urls)
        if (Array.isArray(parsed)) {
          urls = parsed.filter((url) => typeof url === "string" && url.trim().length > 0)
        }
      } catch {
        urls = []
      }
    }
    if (urls.length === 0 && product.image_url) {
      urls = [product.image_url]
    }
    setImageUrls(urls)

    const vUrl = typeof product.video_url === "string" && product.video_url.trim() ? product.video_url.trim() : null
    setVideoUrl(vUrl)
    setMediaItems(parseProductMedia(product))

    // The product object can be stale list state (another user may have saved media since it was loaded),
    // and saving writes the whole media set, so always start from what the database holds now.
    let cancelled = false
    getStaffProductMedia(product.id).then((res) => {
      if (cancelled || !res.success) return
      setImageUrls(res.media.image_urls)
      setVideoUrl(res.media.video_url)
      if (Array.isArray(res.media.media_items)) {
        setMediaItems(sortProductMedia(res.media.media_items))
      }
    })
    return () => {
      cancelled = true
    }
  }, [product?.id, isOpen])

  const handleImageSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    if (!files.length || !product) return

    const filesToUpload = files
    setIsUploadingImage(true)
    setImageUploadProgress(0)
    setImageUploadStatus("Optimizing images...")

    try {
      const validFiles: File[] = []
      for (const file of filesToUpload) {
        if (!file.type.startsWith("image/") && !/\.(jpe?g|png|webp|avif)$/i.test(file.name)) {
          notifyError(toast, `${file.name} is not a valid image file.`, "Invalid file")
          continue
        }
        validFiles.push(file)
      }

      if (validFiles.length === 0) {
        setIsUploadingImage(false)
        return
      }

      // 1. Optimize images in parallel
      const compressedFiles = await Promise.all(
        validFiles.map((file) => compressImageForUpload(file))
      )

      const filesUnderLimit: File[] = []
      for (const comp of compressedFiles) {
        if (comp.size > MAX_IMAGE_SIZE_BYTES) {
          notifyError(toast, `${comp.name} exceeds 10MB limit after compression.`, "File too large")
          continue
        }
        filesUnderLimit.push(comp)
      }

      if (filesUnderLimit.length === 0) {
        setIsUploadingImage(false)
        return
      }

      // 2. Upload in parallel with aggregated progress
      const totalCount = filesUnderLimit.length
      let completedCount = 0
      const progressMap = new Map<number, number>()

      const updateOverallProgress = () => {
        let totalPercent = 0
        progressMap.forEach((val) => { totalPercent += val })
        const overall = Math.round(totalPercent / totalCount)
        setImageUploadProgress(overall)
        setImageUploadStatus(`Uploading ${completedCount} of ${totalCount} photos (${overall}%)...`)
      }

      setImageUploadStatus(`Uploading ${totalCount} photo${totalCount > 1 ? "s" : ""} in parallel...`)

      const uploadPromises = filesUnderLimit.map((file, idx) => {
        progressMap.set(idx, 0)
        return uploadProductFileFromClient(
          file,
          product.name || "product",
          "image",
          (p) => {
            progressMap.set(idx, p.percentage)
            updateOverallProgress()
          }
        ).then((url) => {
          completedCount++
          progressMap.set(idx, 100)
          updateOverallProgress()
          return url
        })
      })

      const newUrls = await Promise.all(uploadPromises)
      const validUrls = newUrls.filter((u): u is string => typeof u === "string" && !!u)

      if (validUrls.length > 0) {
        setImageUrls((prev) => [...prev, ...validUrls])
        setMediaItems((prev) =>
          sortProductMedia([
            ...prev,
            ...validUrls.map((url) => ({ url, type: "image" as const, priority: 1 as const })),
          ])
        )
        notifySuccess(toast, `Uploaded ${validUrls.length} image${validUrls.length > 1 ? "s" : ""}.`)
      }
    } catch (error) {
      console.error("Staff image upload error:", error)
      notifyError(
        toast,
        error instanceof Error ? error.message : "Failed to upload image. Please try again.",
        "Upload failed",
      )
    } finally {
      setIsUploadingImage(false)
      setImageUploadProgress(0)
      setImageUploadStatus("")
      if (imageInputRef.current) imageInputRef.current.value = ""
    }
  }

  const handleVideoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    if (!files.length || !product) return

    const validFiles: File[] = []
    for (const file of files) {
      const isVideo = file.type.startsWith("video/") || /\.(mp4|mov|webm|m4v|mkv|avi)$/i.test(file.name)
      if (!isVideo) {
        notifyError(toast, `${file.name} is not a valid video file (MP4, WebM, MOV).`, "Invalid file")
        continue
      }
      if (file.size > MAX_VIDEO_SIZE_BYTES) {
        const sizeMB = (file.size / (1024 * 1024)).toFixed(1)
        notifyError(toast, `${file.name} exceeds 50MB limit (selected: ${sizeMB}MB).`, "File too large")
        continue
      }
      validFiles.push(file)
    }

    if (validFiles.length === 0) {
      if (videoInputRef.current) videoInputRef.current.value = ""
      return
    }

    setIsUploadingVideo(true)
    setVideoUploadProgress(0)
    setVideoUploadStatus(`Uploading ${validFiles.length} video${validFiles.length > 1 ? "s" : ""}: 0%...`)
    try {
      const progressMap = new Map<number, number>()
      const updateOverallProgress = () => {
        const total = Array.from(progressMap.values()).reduce((sum, v) => sum + v, 0)
        const pct = Math.round(total / validFiles.length)
        setVideoUploadProgress(pct)
        setVideoUploadStatus(`Uploading ${validFiles.length} video${validFiles.length > 1 ? "s" : ""}: ${pct}%...`)
      }

      const uploadedUrls = await Promise.all(
        validFiles.map((file, idx) => {
          progressMap.set(idx, 0)
          return uploadProductFileFromClient(
            file,
            product.name || "product",
            "video",
            (p) => {
              progressMap.set(idx, p.percentage)
              updateOverallProgress()
            }
          )
        })
      )
      const validUrls = uploadedUrls.filter((u): u is string => typeof u === "string" && !!u)
      if (validUrls.length > 0) {
        setVideoUrl(validUrls[0])
        setMediaItems((prev) =>
          sortProductMedia([
            ...prev,
            ...validUrls.map((url) => ({ url, type: "video" as const, priority: 1 as const })),
          ])
        )
        notifySuccess(toast, `Uploaded ${validUrls.length} video${validUrls.length > 1 ? "s" : ""} successfully.`)
      }
    } catch (error) {
      console.error("Staff video upload error:", error)
      notifyError(
        toast,
        error instanceof Error ? error.message : "Failed to upload video.",
        "Upload failed",
      )
    } finally {
      setIsUploadingVideo(false)
      setVideoUploadProgress(0)
      setVideoUploadStatus("")
      if (videoInputRef.current) videoInputRef.current.value = ""
    }
  }

  const handleTogglePriority = (url: string) => {
    setMediaItems((prev) =>
      sortProductMedia(
        prev.map((item) =>
          item.url === url ? { ...item, priority: item.priority === 1 ? 2 : 1 } : item
        )
      )
    )
  }

  const handleRemoveMediaItem = (url: string) => {
    setMediaItems((prev) => prev.filter((item) => item.url !== url))
    setImageUrls((prev) => prev.filter((u) => u !== url))
    if (videoUrl === url) setVideoUrl(null)
  }

  const handleRemoveImage = (index: number) => {
    const targetUrl = imageUrls[index]
    setImageUrls((prev) => prev.filter((_, i) => i !== index))
    if (targetUrl) {
      setMediaItems((prev) => prev.filter((item) => item.url !== targetUrl))
    }
  }

  const handleRemoveVideo = () => {
    if (videoUrl) {
      setMediaItems((prev) => prev.filter((item) => item.url !== videoUrl))
    }
    setVideoUrl(null)
  }

  const handleSave = () => {
    if (!product) return

    startTransition(async () => {
      const legacy = syncLegacyMediaFields(mediaItems)
      const res = await updateStaffProductMedia(product.id, legacy.image_urls, legacy.video_url, mediaItems)
      if (res.success && res.product) {
        notifySuccess(toast, "Product photos and videos updated successfully.")
        if (onSuccess) {
          onSuccess(res.product)
        }
        onClose()
      } else {
        notifyError(toast, res.message || "Failed to update product media.")
      }
    })
  }

  if (!product) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !isUploadingImage && !isUploadingVideo && !isPending && onClose()}>
      <DialogContent
        overlayClassName="z-[300] bg-black/60"
        className="z-[300] flex w-[95vw] max-h-[90dvh] flex-col gap-0 p-0 overflow-hidden bg-slate-50 sm:max-w-2xl"
      >
        {/* Header */}
        <DialogHeader className="shrink-0 px-4 sm:px-6 py-4 border-b bg-white">
          <DialogTitle className="text-base font-bold text-slate-800 flex items-center gap-2">
            <Package className="h-5 w-5 text-indigo-600" />
            Manage Product Media - {product.name}
          </DialogTitle>
          <p className="text-xs text-slate-500 mt-0.5">
            Add or update photos and videos for this product in inventory
          </p>
        </DialogHeader>

        {/* Content Body */}
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain p-4 sm:p-6">
          {/* Photos Section */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <ImageIcon className="h-4 w-4 text-violet-600" />
                  Product Photos ({imageUrls.length} of 4 added)
                </h4>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Upload up to 4 high quality photos (PNG, JPG, WebP)
                </p>
              </div>
              {imageUrls.length < 4 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isUploadingImage || isPending}
                  onClick={() => imageInputRef.current?.click()}
                  className="h-10 w-full shrink-0 border-violet-200 text-violet-700 hover:bg-violet-50 sm:h-8 sm:w-auto"
                >
                  {isUploadingImage ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                  ) : (
                    <Plus className="h-3.5 w-3.5 mr-1.5" />
                  )}
                  Add Photos
                </Button>
              )}
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={handleImageSelect}
              />
            </div>

            {isUploadingImage && (
              <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-3 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-violet-800">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-600" />
                    {imageUploadStatus || "Uploading photos..."}
                  </span>
                  <span className="font-semibold">{imageUploadProgress}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-violet-200">
                  <div
                    className="h-full bg-violet-600 transition-all duration-300 ease-out"
                    style={{ width: `${imageUploadProgress}%` }}
                  />
                </div>
              </div>
            )}

            {/* Photo Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
              {mediaItems
                .filter((item) => item.type === "image")
                .map((item, idx) => (
                  <div
                    key={`${item.url}-${idx}`}
                    className="relative group rounded-lg border border-slate-200 overflow-hidden bg-slate-100 aspect-square shadow-sm"
                  >
                    <img
                      src={item.url}
                      alt={`Photo ${idx + 1}`}
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => handleTogglePriority(item.url)}
                      disabled={isPending}
                      title="Click to toggle Priority 1 / 2"
                      className={cn(
                        "absolute top-1.5 right-1.5 z-10 rounded px-1.5 py-0.5 text-[10px] font-bold text-white shadow transition-transform hover:scale-105",
                        item.priority === 1 ? "bg-emerald-600 hover:bg-emerald-700" : "bg-amber-600 hover:bg-amber-700"
                      )}
                    >
                      {item.priority}
                    </button>
                    <div className="absolute inset-0 bg-slate-900/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleRemoveMediaItem(item.url)}
                        disabled={isPending}
                        className="p-1.5 bg-rose-600 text-white rounded-full hover:bg-rose-700 transition-colors shadow"
                        title="Delete photo"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    {idx === 0 && (
                      <span className="absolute bottom-1 left-1 bg-black/70 text-white text-[9px] font-medium px-1.5 py-0.5 rounded backdrop-blur-sm">
                        Primary
                      </span>
                    )}
                  </div>
                ))}

              <button
                type="button"
                  disabled={isUploadingImage || isPending}
                  onClick={() => imageInputRef.current?.click()}
                  className={cn(
                    "flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-200 bg-slate-50/50 p-4 text-slate-400 hover:border-violet-300 hover:bg-violet-50/50 hover:text-violet-600 transition-colors aspect-square",
                    isUploadingImage && "opacity-50 cursor-not-allowed"
                  )}
                >
                  {isUploadingImage ? (
                    <Loader2 className="h-6 w-6 animate-spin text-violet-600 mb-1" />
                  ) : (
                    <Upload className="h-6 w-6 mb-1" />
                  )}
                  <span className="text-[11px] font-medium text-center">
                    {isUploadingImage ? "Uploading..." : "Click to upload"}
                  </span>
                </button>
            </div>
          </div>

          {/* Video Section */}
          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Film className="h-4 w-4 text-indigo-600" />
                  Product Video
                </h4>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Upload a demonstration or showcase video (MP4, WebM, max 50MB)
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isUploadingVideo || isPending}
                onClick={() => videoInputRef.current?.click()}
                className="h-10 w-full shrink-0 border-indigo-200 text-indigo-700 hover:bg-indigo-50 sm:h-8 sm:w-auto"
              >
                {isUploadingVideo ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                ) : (
                  <Plus className="h-3.5 w-3.5 mr-1.5" />
                )}
                Add Video
              </Button>
              <input
                ref={videoInputRef}
                type="file"
                accept="video/*"
                multiple
                className="hidden"
                onChange={handleVideoSelect}
              />
            </div>

            {isUploadingVideo && (
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-indigo-800">
                  <span className="flex items-center gap-1.5 font-medium">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
                    {videoUploadStatus || "Uploading video..."}
                  </span>
                  <span className="font-semibold">{videoUploadProgress}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-indigo-200">
                  <div
                    className="h-full bg-indigo-600 transition-all duration-300 ease-out"
                    style={{ width: `${videoUploadProgress}%` }}
                  />
                </div>
              </div>
            )}

            {mediaItems.filter((item) => item.type === "video").length > 0 ? (
              <div className="space-y-3">
                {mediaItems
                  .filter((item) => item.type === "video")
                  .map((item, idx) => (
                    <div key={`${item.url}-${idx}`} className="relative rounded-lg border border-slate-200 overflow-hidden bg-slate-900 pt-2">
                      <video controls className="w-full max-h-48 rounded-b-lg object-contain">
                        <source src={item.url} />
                        Your browser does not support the video tag.
                      </video>
                      <div className="absolute top-2 right-2 z-10 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleTogglePriority(item.url)}
                          disabled={isPending}
                          title="Click to toggle Priority 1 / 2"
                          className={cn(
                            "rounded px-2 py-1 text-[11px] font-bold text-white shadow transition-transform hover:scale-105",
                            item.priority === 1 ? "bg-emerald-600 hover:bg-emerald-700" : "bg-amber-600 hover:bg-amber-700"
                          )}
                        >
                          Priority {item.priority}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveMediaItem(item.url)}
                          disabled={isPending}
                          className="p-1.5 bg-rose-600 text-white rounded-full hover:bg-rose-700 transition-colors shadow"
                          title="Remove video"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            ) : (
              <button
                type="button"
                disabled={isUploadingVideo || isPending}
                onClick={() => videoInputRef.current?.click()}
                className={cn(
                  "w-full flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-200 bg-slate-50/50 py-6 text-slate-400 hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-600 transition-colors",
                  isUploadingVideo && "opacity-50 cursor-not-allowed"
                )}
              >
                {isUploadingVideo ? (
                  <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
                ) : (
                  <Film className="h-5 w-5" />
                )}
                <span className="text-xs font-medium">
                  {isUploadingVideo ? "Uploading video..." : "Click to select product video"}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="shrink-0 flex flex-col-reverse gap-2 border-t bg-slate-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-end sm:gap-3 sm:px-6 sm:py-4">
          <Button
            type="button"
            variant="outline"
            disabled={isUploadingImage || isUploadingVideo || isPending}
            onClick={onClose}
            className="w-full sm:w-auto"
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={isUploadingImage || isUploadingVideo || isPending}
            onClick={handleSave}
            className="w-full bg-indigo-600 text-white hover:bg-indigo-700 sm:w-auto"
          >
            {isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
                Saving Changes...
              </>
            ) : (
              "Save Media Changes"
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
