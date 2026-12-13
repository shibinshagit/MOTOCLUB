export type ProductMediaType = "image" | "video"
export type ProductMediaPriority = 1 | 2

export interface ProductMediaItem {
  url: string
  type: ProductMediaType
  priority: ProductMediaPriority
}

function normalizePriority(value: unknown): ProductMediaPriority {
  return value === 2 || value === "2" ? 2 : 1
}

function normalizeMediaType(value: unknown): ProductMediaType {
  return value === "video" ? "video" : "image"
}

export function sortProductMedia(items: ProductMediaItem[]): ProductMediaItem[] {
  return [...items].sort((a, b) => a.priority - b.priority)
}

export function sanitizeMediaItems(raw: unknown): ProductMediaItem[] {
  let parsed: unknown = raw
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (!trimmed) return []
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return []
    }
  }

  if (!Array.isArray(parsed)) return []

  const seen = new Set<string>()
  const result: ProductMediaItem[] = []

  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue
    const record = entry as Record<string, unknown>
    const url = typeof record.url === "string" ? record.url.trim() : ""
    if (!url || url.startsWith("data:") || url.length > 2000) continue
    if (seen.has(url)) continue
    seen.add(url)

    result.push({
      url,
      type: normalizeMediaType(record.type),
      priority: normalizePriority(record.priority),
    })
  }

  return sortProductMedia(result)
}

export function parseProductMedia(product: {
  media_items?: unknown
  image_urls?: unknown
  image_url?: string | null
  video_url?: string | null
}): ProductMediaItem[] {
  const fromMediaItems = sanitizeMediaItems(product.media_items)
  if (fromMediaItems.length > 0) {
    return fromMediaItems
  }

  const fallback: ProductMediaItem[] = []
  let imageUrls: string[] = []

  if (Array.isArray(product.image_urls)) {
    imageUrls = product.image_urls.filter(
      (u): u is string => typeof u === "string" && u.trim().length > 0
    )
  } else if (typeof product.image_urls === "string" && product.image_urls.trim()) {
    try {
      const parsed = JSON.parse(product.image_urls)
      if (Array.isArray(parsed)) {
        imageUrls = parsed.filter(
          (u): u is string => typeof u === "string" && u.trim().length > 0
        )
      }
    } catch {
      // ignore invalid JSON
    }
  }

  if (imageUrls.length === 0 && typeof product.image_url === "string" && product.image_url.trim()) {
    imageUrls = [product.image_url.trim()]
  }

  for (const url of imageUrls) {
    const clean = url.trim()
    if (clean && !clean.startsWith("data:")) {
      fallback.push({ url: clean, type: "image", priority: 1 })
    }
  }

  if (typeof product.video_url === "string" && product.video_url.trim()) {
    const cleanVideo = product.video_url.trim()
    if (!cleanVideo.startsWith("data:")) {
      fallback.push({ url: cleanVideo, type: "video", priority: 1 })
    }
  }

  return sortProductMedia(fallback)
}

export function syncLegacyMediaFields(mediaItems: ProductMediaItem[]): {
  image_url: string | null
  image_urls: string[]
  video_url: string | null
} {
  const sorted = sortProductMedia(mediaItems)
  const priority1Images = sorted
    .filter((item) => item.type === "image" && item.priority === 1)
    .map((item) => item.url)
  const allImages = sorted
    .filter((item) => item.type === "image")
    .map((item) => item.url)

  const effectiveImages = priority1Images.length > 0 ? priority1Images : allImages
  const priority1Video = sorted.find((item) => item.type === "video" && item.priority === 1)?.url ?? null
  const anyVideo = sorted.find((item) => item.type === "video")?.url ?? null

  return {
    image_url: effectiveImages[0] ?? null,
    image_urls: effectiveImages,
    video_url: priority1Video ?? anyVideo,
  }
}
