"use server"

import { sql, getLastError } from "@/lib/db"
import {
  parseProductMedia,
  sanitizeMediaItems,
  syncLegacyMediaFields,
  type ProductMediaItem,
} from "@/lib/product-media"
import { getStaffSession } from "@/lib/staff-session"
import { getServerActor } from "@/lib/device-access"
import { getPaginatedProducts } from "@/app/actions/product-actions"
import { getCategories } from "@/app/actions/category-actions"
import { revalidatePath } from "next/cache"

export async function getStaffInventory(
  options?: { page?: number; pageSize?: number; searchTerm?: string; categoryId?: number | null; categoryName?: string | null } | string
) {
  try {
    const session = await getStaffSession()
    if (!session || !session.deviceId || !session.companyId) {
      return {
        success: false,
        message: "Unauthorized or device not assigned",
        data: [],
        totalCount: 0,
        page: 1,
        pageSize: 10,
        totalPages: 1,
      }
    }
    const deviceId = session.deviceId

    let page = 1
    let pageSize = 10
    let searchTerm = ""
    let categoryId: number | null = null
    let categoryName: string | null = null

    if (typeof options === "string") {
      searchTerm = options
    } else if (options && typeof options === "object") {
      page = options.page ?? 1
      pageSize = options.pageSize ?? 10
      searchTerm = options.searchTerm ?? ""
      categoryId = options.categoryId ?? null
      categoryName = options.categoryName ?? null
    }

    const [deviceRow] = await sql`SELECT name FROM devices WHERE id = ${deviceId}`
    const branchName = deviceRow?.name || "Main"

    // Delegate entirely to the shared paginated inventory query
    // Pass skipRbac=true because the inventory page explicitly exists for viewing stock and locations.
    const res = await getPaginatedProducts({
      userId: deviceId,
      page,
      pageSize,
      searchTerm,
      categoryId,
      categoryName,
      skipRbac: true,
    })

    if (res.success && res.data) {
      const isCostHidden = session.role === "media_manager" || session.role === "staff"
      res.data = res.data.map((p: any) => ({
        ...p,
        branch_name: branchName,
        ...(isCostHidden
          ? {
              cost_price: null,
              wholesale_price: null,
              cost: null,
              variants: Array.isArray(p.variants)
                ? p.variants.map((v: any) => ({
                    ...v,
                    cost_price: null,
                    wholesale_price: null,
                    batches: Array.isArray(v.batches)
                      ? v.batches.map((b: any) => ({
                          ...b,
                          cost_price: null,
                          purchase_price: null,
                        }))
                      : v.batches,
                  }))
                : p.variants,
            }
          : {}),
      }))
    }

    return res
  } catch (error) {
    console.error("Get staff inventory error:", error)
    return {
      success: false,
      message: "Failed to fetch inventory",
      data: [],
      totalCount: 0,
      page: 1,
      pageSize: 10,
      totalPages: 1,
    }
  }
}

export async function getStaffInventoryStats() {
  try {
    const session = await getStaffSession()
    if (!session || !session.deviceId) {
      return {
        success: false,
        message: "Unauthorized",
        stats: { total: 0, available: 0, low: 0, out: 0, mediaUploaded: 0, mediaNeedUpdate: 0, mediaChangedToday: 0 },
      }
    }
    const deviceId = session.deviceId

    const statsRes = await sql`
      SELECT 
        COUNT(*)::int AS total,
        COUNT(CASE WHEN COALESCE(ds.stock, 0) > 0 THEN 1 END)::int AS available,
        COUNT(CASE WHEN COALESCE(ds.stock, 0) > 0 AND COALESCE(ds.stock, 0) <= 5 THEN 1 END)::int AS low,
        COUNT(CASE WHEN COALESCE(ds.stock, 0) <= 0 THEN 1 END)::int AS out,
        COUNT(CASE WHEN (
          (p.image_url IS NOT NULL AND TRIM(p.image_url) != '')
          OR (p.video_url IS NOT NULL AND TRIM(p.video_url) != '')
          OR (
            p.image_urls IS NOT NULL 
            AND REPLACE(TRIM(p.image_urls::text), ' ', '') NOT IN ('[]', 'null', '""', '')
            AND LENGTH(REPLACE(TRIM(p.image_urls::text), ' ', '')) > 2
          )
        ) THEN 1 END)::int AS media_uploaded,
        COUNT(CASE WHEN NOT (
          (p.image_url IS NOT NULL AND TRIM(p.image_url) != '')
          OR (p.video_url IS NOT NULL AND TRIM(p.video_url) != '')
          OR (
            p.image_urls IS NOT NULL 
            AND REPLACE(TRIM(p.image_urls::text), ' ', '') NOT IN ('[]', 'null', '""', '')
            AND LENGTH(REPLACE(TRIM(p.image_urls::text), ' ', '')) > 2
          )
        ) THEN 1 END)::int AS media_need_update,
        COUNT(CASE WHEN (
          p.updated_at IS NOT NULL 
          AND p.updated_at::date = CURRENT_DATE
          AND (
            (p.image_url IS NOT NULL AND TRIM(p.image_url) != '')
            OR (p.video_url IS NOT NULL AND TRIM(p.video_url) != '')
            OR (
              p.image_urls IS NOT NULL 
              AND REPLACE(TRIM(p.image_urls::text), ' ', '') NOT IN ('[]', 'null', '""', '')
              AND LENGTH(REPLACE(TRIM(p.image_urls::text), ' ', '')) > 2
            )
          )
        ) THEN 1 END)::int AS media_changed_today
      FROM products p
      LEFT JOIN (
        SELECT product_id, SUM(stock) as stock FROM (
          SELECT pds.product_id, pds.stock FROM product_device_stock pds WHERE pds.device_id = ${deviceId}
          UNION ALL
          SELECT pv.product_id, pbds.stock FROM product_batch_device_stock pbds
          JOIN product_batches pb ON pb.id = pbds.batch_id
          JOIN product_variants pv ON pv.id = pb.product_variant_id
          WHERE pbds.device_id = ${deviceId}
        ) s GROUP BY product_id
      ) ds ON ds.product_id = p.id
      WHERE p.deleted_at IS NULL
        AND p.created_by IN (
        SELECT id FROM devices WHERE company_id = ${session.companyId || sql`(SELECT company_id FROM devices WHERE id = ${deviceId})`}
      )
    `

    const row = statsRes[0] || {}
    return {
      success: true,
      stats: {
        total: Number(row.total || 0),
        available: Number(row.available || 0),
        low: Number(row.low || 0),
        out: Number(row.out || 0),
        mediaUploaded: Number(row.media_uploaded || 0),
        mediaNeedUpdate: Number(row.media_need_update || 0),
        mediaChangedToday: Number(row.media_changed_today || 0),
      },
    }
  } catch (error) {
    console.error("Get staff inventory stats error:", error)
    return {
      success: false,
      stats: { total: 0, available: 0, low: 0, out: 0, mediaUploaded: 0, mediaNeedUpdate: 0, mediaChangedToday: 0 },
    }
  }
}

/**
 * Who may read/change product media, from the server session only. Staff, device admins and platform
 * admins can; the product must belong to the actor's company (platform admins: any). Media lives on the
 * product row itself, so every authorized user of that company sees the same photos and video.
 */
async function resolveMediaScope(): Promise<{ companyId: number | null } | null> {
  const actor = await getServerActor()
  if (!actor) return null
  if (actor.kind === "platform_admin") return { companyId: null }
  const rows = await sql`SELECT company_id FROM devices WHERE id = ${actor.deviceId} LIMIT 1`
  const companyId = rows[0]?.company_id != null ? Number(rows[0].company_id) : null
  return companyId ? { companyId } : null
}

function parseImageUrls(raw: unknown, fallback: unknown): string[] {
  let urls: string[] = []
  let value = raw
  if (typeof value === "string" && value.trim()) {
    try {
      value = JSON.parse(value)
    } catch {
      value = null
    }
  }
  if (Array.isArray(value)) {
    urls = value.filter((u): u is string => typeof u === "string" && u.trim().length > 0)
  }
  if (urls.length === 0 && typeof fallback === "string" && fallback.trim()) urls = [fallback]
  return urls.slice(0, 4)
}

/** Fresh photos/video for one product straight from the database (never from list state). */
export async function getStaffProductMedia(productId: number) {
  try {
    const scope = await resolveMediaScope()
    if (!scope) return { success: false as const, message: "Unauthorized" }
    if (!productId || typeof productId !== "number") return { success: false as const, message: "Invalid product ID" }

    const rows = await sql`
      SELECT p.id, p.image_url, p.image_urls, p.video_url, p.media_items
      FROM products p
      WHERE p.id = ${productId}
        AND (${scope.companyId}::int IS NULL OR p.created_by IN (SELECT d.id FROM devices d WHERE d.company_id = ${scope.companyId}))
    `
    if (rows.length === 0) return { success: false as const, message: "Product not found" }
    const r = rows[0]
    return {
      success: true as const,
      media: {
        image_urls: parseImageUrls(r.image_urls, r.image_url),
        video_url: typeof r.video_url === "string" && r.video_url.trim() ? r.video_url.trim() : null,
        media_items: parseProductMedia(r),
      },
    }
  } catch (error) {
    console.error("Get product media error:", error)
    return { success: false as const, message: "Failed to load product media" }
  }
}

export async function updateStaffProductMedia(
  productId: number,
  imageUrls: string[],
  videoUrl?: string | null,
  mediaItems?: ProductMediaItem[]
) {
  try {
    const scope = await resolveMediaScope()
    if (!scope) {
      return { success: false, message: "Unauthorized or device not assigned" }
    }

    if (!productId || typeof productId !== "number") {
      return { success: false, message: "Invalid product ID" }
    }

    let cleanMediaItems: ProductMediaItem[] = []
    if (Array.isArray(mediaItems)) {
      cleanMediaItems = sanitizeMediaItems(mediaItems)
    } else {
      const cleanImageUrls = Array.isArray(imageUrls)
        ? imageUrls.filter((url) => typeof url === "string" && url.trim().length > 0)
        : []
      const cleanVideoUrl = typeof videoUrl === "string" && videoUrl.trim().length > 0 ? videoUrl.trim() : null
      cleanMediaItems = [
        ...cleanImageUrls.map((url) => ({ url: url.trim(), type: "image" as const, priority: 1 as const })),
        ...(cleanVideoUrl ? [{ url: cleanVideoUrl, type: "video" as const, priority: 1 as const }] : []),
      ]
    }

    const legacy = syncLegacyMediaFields(cleanMediaItems)

    // Only the media columns change, and only for a product of the caller's own company
    const result = await sql`
      UPDATE products
      SET
        image_url = ${legacy.image_url},
        image_urls = ${JSON.stringify(legacy.image_urls)}::text::jsonb,
        video_url = ${legacy.video_url},
        media_items = ${JSON.stringify(cleanMediaItems)}::text::jsonb,
        updated_at = NOW()
      WHERE id = ${productId}
        AND (${scope.companyId}::int IS NULL OR created_by IN (SELECT d.id FROM devices d WHERE d.company_id = ${scope.companyId}))
      RETURNING id, image_url, image_urls, video_url, media_items
    `

    if (result.length === 0) {
      return { success: false, message: "Product not found or update failed" }
    }

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")

    return {
      success: true,
      message: "Product media updated successfully",
      // Same shape callers already merge into their product state; image_urls is always a real array here
      product: {
        id: result[0].id,
        image_url: result[0].image_url,
        image_urls: parseImageUrls(result[0].image_urls, result[0].image_url),
        video_url: result[0].video_url,
        media_items: parseProductMedia(result[0]),
      },
    }
  } catch (error) {
    console.error("Update staff product media error:", error)
    return { success: false, message: "Failed to update product media" }
  }
}

export async function getStaffCategories() {
  try {
    const session = await getStaffSession()
    const companyId = session?.companyId
    const deviceId = session?.deviceId

    if (companyId) {
      const categories = await sql`
        SELECT 
          c.*,
          p.name as parent_name
        FROM product_categories c
        LEFT JOIN product_categories p ON c.parent_id = p.id
        WHERE (c.company_id = ${companyId} OR c.company_id IS NULL)
        ORDER BY COALESCE(c.parent_id, c.id), c.parent_id NULLS FIRST, c.name ASC
      `
      return { success: true, data: categories || [] }
    }

    if (deviceId) {
      return await getCategories(deviceId)
    }

    return await getCategories()
  } catch (error) {
    console.error("Get staff categories error:", error)
    return { success: false, data: [] }
  }
}

