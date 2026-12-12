"use server"

import { sql, getLastError, resetConnectionState } from "@/lib/db"
import { put, del } from "@vercel/blob"
import {
  assertStaffPageAccess,
  assertStaffValueAccess,
  filterProductForStaff,
  filterProductsForStaff,
  resolveStaffSessionContext,
} from "@/lib/staff-restrictions-server"
import { parseProductLinksFromFormData, serializeProductLinks } from "@/lib/product-links"
import { sanitizeMediaItems, syncLegacyMediaFields, type ProductMediaItem } from "@/lib/product-media"
import { getDeviceProductStock, getDeviceVariantStock, adjustDeviceProductStock } from "@/lib/inventory-service"

async function applyProductEditStockDelta(
  productId: number,
  variantId: number,
  deviceId: number,
  delta: number,
  newStock: number,
  costPrice: number,
  sellingPrice: number,
) {
  let remaining = Math.abs(delta)
  const isReduction = delta < 0

  const getOrCreateFallbackBatch = async () => {
    const batches = await sql`
      SELECT id FROM product_batches
      WHERE product_id = ${productId} AND product_variant_id = ${variantId}
      ORDER BY created_at DESC LIMIT 1
    `
    if (batches.length > 0) return Number(batches[0].id)
    const initBatchNo = `ADJ-${productId}-${variantId}-${Date.now().toString().slice(-4)}`
    const initBatch = await sql`
      INSERT INTO product_batches (
        product_id, product_variant_id, batch_no, cost_price, selling_price,
        quantity_purchased, remaining_quantity, status
      ) VALUES (
        ${productId}, ${variantId}, ${initBatchNo}, ${costPrice}, ${sellingPrice},
        ${Math.max(0, newStock)}, ${Math.max(0, newStock)}, 'active'
      ) RETURNING id
    `
    return Number(initBatch[0].id)
  }

  const recordAdjustment = async (batchId: number, qtyDelta: number) => {
    await adjustDeviceProductStock(productId, variantId, batchId, deviceId, qtyDelta)
    await sql`
      INSERT INTO product_stock_history (
        product_id, product_variant_id, batch_id, quantity, type, reference_type, notes, created_by, device_id
      ) VALUES (
        ${productId}, ${variantId}, ${batchId}, ${qtyDelta}, 'adjustment', 'manual', 'Stock adjusted from Product Edit', ${deviceId}, ${deviceId}
      )
    `
  }

  if (isReduction) {
    const posBatches = await sql`
      SELECT pb.id, pbds.stock
      FROM product_batch_device_stock pbds
      JOIN product_batches pb ON pb.id = pbds.batch_id
      WHERE pb.product_id = ${productId}
        AND pb.product_variant_id = ${variantId}
        AND pbds.device_id = ${deviceId}
        AND pbds.stock > 0
      ORDER BY pb.manufacture_date ASC NULLS LAST, pb.created_at ASC, pb.id ASC
    `
    for (const b of posBatches) {
      if (remaining <= 0) break
      const take = Math.min(remaining, Number(b.stock))
      if (take > 0) {
        await recordAdjustment(Number(b.id), -take)
        remaining -= take
      }
    }
    if (remaining > 0) {
      const fallbackId = await getOrCreateFallbackBatch()
      await recordAdjustment(fallbackId, -remaining)
    }
  } else {
    const negBatches = await sql`
      SELECT pb.id, pbds.stock
      FROM product_batch_device_stock pbds
      JOIN product_batches pb ON pb.id = pbds.batch_id
      WHERE pb.product_id = ${productId}
        AND pb.product_variant_id = ${variantId}
        AND pbds.device_id = ${deviceId}
        AND pbds.stock < 0
      ORDER BY pb.manufacture_date ASC NULLS LAST, pb.created_at ASC, pb.id ASC
    `
    for (const b of negBatches) {
      if (remaining <= 0) break
      const add = Math.min(remaining, -Number(b.stock))
      if (add > 0) {
        await recordAdjustment(Number(b.id), add)
        remaining -= add
      }
    }
    if (remaining > 0) {
      const targetId = await getOrCreateFallbackBatch()
      await recordAdjustment(targetId, remaining)
    }
  }
}
import { compareProductsByStockPriority } from "@/lib/product-search"
import { revalidatePath } from "next/cache"
import { getServerActor, resolveAuthorizedDeviceId } from "@/lib/device-access"
import { ECOM_TRENDING_ALLOWED_ROLES } from "@/lib/staff-restrictions"

// Generate a unique barcode for a product
async function generateProductBarcode(productId: number): Promise<string> {
  // Format: PREFIX + PRODUCT_ID + CHECK_DIGIT
  // Using EAN-13 format (12 digits + 1 check digit)
  const prefix = "200" // Company prefix (3 digits)
  const paddedId = productId.toString().padStart(9, "0") // Product ID (9 digits)

  // Combine prefix and ID (12 digits)
  const barcodeWithoutCheck = prefix + paddedId

  // Calculate check digit (for EAN-13)
  let sum = 0
  for (let i = 0; i < 12; i++) {
    sum += Number.parseInt(barcodeWithoutCheck[i]) * (i % 2 === 0 ? 1 : 3)
  }
  const checkDigit = (10 - (sum % 10)) % 10

  // Complete barcode
  return barcodeWithoutCheck + checkDigit
}

// Updated encodeNumberAsLetters function to use Alphabetic Digit Cipher (A=1 to J=0)
export async function encodeNumberAsLetters(num: number): Promise<string> {
  if (num === 0) return "J" // 0 is encoded as J

  const digits = num.toString().split("")
  let result = ""

  for (const digit of digits) {
    const d = Number.parseInt(digit)
    if (d === 0) {
      result += "J" // 0 is encoded as J
    } else {
      // 1-9 are encoded as A-I
      result += String.fromCharCode(64 + d)
    }
  }

  return result
}

// Upload image to Vercel Blob with explicit token handling, or fallback to Data URL
async function uploadProductImage(file: File, productName: string): Promise<string | null> {
  try {
    const token = process.env.BLOB_READ_WRITE_TOKEN

    if (!token) {
      console.warn("BLOB_READ_WRITE_TOKEN environment variable is not set. Using Data URL fallback.")
      const buffer = await file.arrayBuffer()
      const base64 = Buffer.from(buffer).toString("base64")
      const mime = file.type || "image/jpeg"
      return `data:${mime};base64,${base64}`
    }

    // Create a safe filename
    const timestamp = Date.now()
    const safeName = productName.replace(/[^a-zA-Z0-9]/g, "_").substring(0, 50)
    const extension = file.name.split(".").pop()?.toLowerCase() || "jpg"
    const filename = `products/${timestamp}-${safeName}.${extension}`

    console.log("Uploading image:", { filename, fileSize: file.size, fileType: file.type })

    // Upload to Vercel Blob with explicit token
    const blob = await put(filename, file, {
      access: "public",
      token: token, // Explicitly pass the token
    })

    console.log("Image uploaded successfully:", blob.url)
    return blob.url
  } catch (error) {
    console.error("Error uploading image:", error)

    if (error instanceof Error) {
      if (error.message.includes("token")) {
        const buffer = await file.arrayBuffer()
        const base64 = Buffer.from(buffer).toString("base64")
        const mime = file.type || "image/jpeg"
        return `data:${mime};base64,${base64}`
      } else if (error.message.includes("network")) {
        throw new Error("Image upload failed: Network error")
      } else {
        throw new Error(`Image upload failed: ${error.message}`)
      }
    }

    return null
  }
}

async function uploadProductVideo(file: File, productName: string): Promise<string | null> {
  const token = process.env.BLOB_READ_WRITE_TOKEN

  if (!token) {
    throw new Error("BLOB_READ_WRITE_TOKEN is not configured on the server.")
  }

  const timestamp = Date.now()
  const safeName = productName.replace(/[^a-zA-Z0-9]/g, "_").substring(0, 50)
  const extension = file.name.split(".").pop()?.toLowerCase() || "mp4"
  const filename = `products/videos/${timestamp}-${safeName}.${extension}`

  try {
    const blob = await put(filename, file, {
      access: "public",
      token: token,
    })

    return blob.url
  } catch (error) {
    console.error("Error uploading video to Vercel Blob:", error)
    throw new Error(error instanceof Error ? error.message : "Failed to upload product video to Blob storage.")
  }
}


const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024
const MAX_VIDEO_SIZE_BYTES = 50 * 1024 * 1024
const MAX_TOTAL_MEDIA_PAYLOAD_BYTES = 95 * 1024 * 1024

async function deleteProductMediaUrls(urls: string[]) {
  const validUrls = urls.filter((url) => typeof url === "string" && url.trim().length > 0)
  if (!validUrls.length) return

  try {
    const token = process.env.BLOB_READ_WRITE_TOKEN
    if (!token) {
      console.error("BLOB_READ_WRITE_TOKEN environment variable is not set for media deletion")
      return
    }

    await del(validUrls, { token })
  } catch (error) {
    console.error("Error deleting media from blob storage:", error)
  }
}

export async function cleanupProductMediaUrls(urls: string[]) {
  if (!Array.isArray(urls) || urls.length === 0) {
    return { success: true, message: "No media URLs to clean up" }
  }

  try {
    await deleteProductMediaUrls(urls)
    return { success: true, message: "Media cleanup completed" }
  } catch (error) {
    console.error("Cleanup product media error:", error)
    return { success: false, message: "Failed to clean up media" }
  }
}

const PLATFORM_KEYS = ["amazon", "flipkart", "meesho", "own_ecom"] as const
export type PlatformKey = (typeof PLATFORM_KEYS)[number]
export type PlatformStatus = "not_listed" | "active" | "archived"

function normalizePlatformStatus(value: unknown, defaultStatus: PlatformStatus = "active"): PlatformStatus {
  if (value === undefined || value === null || String(value).trim() === "") return defaultStatus
  const normalized = String(value).trim().toLowerCase()
  if (normalized === "not_listed") return "not_listed"
  if (normalized === "archived") return "archived"
  return "active"
}

function resolveDeviceStock(product: any, stockMap: Map<number, number>) {
  if (stockMap.has(product.id)) {
    return Number(stockMap.get(product.id) || 0)
  }

  return 0
}

// Legacy upsertDeviceStock — now a no-op. Stock is tracked via product_batch_device_stock.
async function upsertDeviceStock(_productId: number, _deviceId: number, _stock: number) {
  // Deprecated: batch-wise pricing replaced direct stock writes.
}

// NEW: Updated getProducts function with limit and search functionality
// Add this improved version to your product-actions.ts file
// Replace the existing getProducts function

export async function getProducts(
  userId?: number,
  limit?: number,
  searchTerm?: string,
  categoryId?: number | null,
  skipRbac?: boolean,
  categoryName?: string | null
) {
  resetConnectionState()

  console.log("getProducts called with:", { userId, limit, searchTerm, categoryId, categoryName })

  try {
    let products

    // Check if searchTerm is a pure number (likely an ID lookup)
    const isIdSearch = searchTerm && /^\d+$/.test(searchTerm.trim())

    if (isIdSearch) {
      // EXACT ID MATCH - highest priority
      const productId = parseInt(searchTerm!.trim(), 10)
      
      console.log('Exact ID search for:', productId)
      
      if (userId) {
        if (categoryId) {
          products = await sql`
            SELECT 
              p.*,
              c.name as category_name
            FROM products p
            LEFT JOIN product_categories c ON p.category_id = c.id
            WHERE p.id = ${productId}
            AND p.category_id = ${categoryId}
            AND p.created_by IN (
              SELECT d2.id
              FROM devices d1
              JOIN devices d2 ON d2.company_id = d1.company_id
              WHERE d1.id = ${userId}
            )
          `
        } else {
          products = await sql`
            SELECT 
              p.*,
              c.name as category_name
            FROM products p
            LEFT JOIN product_categories c ON p.category_id = c.id
            WHERE p.id = ${productId}
            AND p.created_by IN (
              SELECT d2.id
              FROM devices d1
              JOIN devices d2 ON d2.company_id = d1.company_id
              WHERE d1.id = ${userId}
            )
          `
        }
      } else {
        if (categoryId) {
          products = await sql`
            SELECT 
              p.*,
              c.name as category_name
            FROM products p
            LEFT JOIN product_categories c ON p.category_id = c.id
            WHERE p.id = ${productId}
            AND p.category_id = ${categoryId}
          `
        } else {
          products = await sql`
            SELECT 
              p.*,
              c.name as category_name
            FROM products p
            LEFT JOIN product_categories c ON p.category_id = c.id
            WHERE p.id = ${productId}
          `
        }
      }
      
      // Do not return here. The shared hydration below attaches every product's
      // variants and variant-scoped batches in batched queries. Returning early
      // caused ProductSelectSimple's post-selection ID refresh to overwrite the
      // selected product with a raw product object whose variants array was empty.
    }
    if (!isIdSearch && searchTerm && searchTerm.trim() !== "") {
      // Normalize search term: lowercase + remove spaces + raw lowercase pattern
      const trimmedSearch = searchTerm.trim()
      const searchPattern = `%${trimmedSearch.toLowerCase().replace(/\s+/g, "")}%`
      const rawSearchPattern = `%${trimmedSearch.toLowerCase()}%`
      const prefixPattern = `${trimmedSearch.toLowerCase()}%`

      if (limit) {
        if (userId) {
          if (categoryId) {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by IN (
                SELECT d2.id
                FROM devices d1
                JOIN devices d2 ON d2.company_id = d1.company_id
                WHERE d1.id = ${userId}
              )
              AND p.category_id = ${categoryId}
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
              LIMIT ${limit}
            `
          } else {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by IN (
                SELECT d2.id
                FROM devices d1
                JOIN devices d2 ON d2.company_id = d1.company_id
                WHERE d1.id = ${userId}
              )
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
              LIMIT ${limit}
            `
          }
        } else {
          if (categoryId) {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.category_id = ${categoryId}
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
              LIMIT ${limit}
            `
          } else {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
              LIMIT ${limit}
            `
          }
        }
      } else {
        // Search without limit
        if (userId) {
          if (categoryId) {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by IN (
                SELECT d2.id
                FROM devices d1
                JOIN devices d2 ON d2.company_id = d1.company_id
                WHERE d1.id = ${userId}
              )
              AND p.category_id = ${categoryId}
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
            `
          } else {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by IN (
                SELECT d2.id
                FROM devices d1
                JOIN devices d2 ON d2.company_id = d1.company_id
                WHERE d1.id = ${userId}
              )
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
            `
          }
        } else {
          if (categoryId) {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.category_id = ${categoryId}
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
            `
          } else {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
            `
          }
        }
      }
    } else {
      // Regular fetch with optional limit
      if (limit) {
        if (userId) {
          if (categoryId) {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by IN (
                SELECT d2.id
                FROM devices d1
                JOIN devices d2 ON d2.company_id = d1.company_id
                WHERE d1.id = ${userId}
              )
              AND p.category_id = ${categoryId}
              ORDER BY p.created_at DESC
              LIMIT ${limit}
            `
          } else {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by IN (
                SELECT d2.id
                FROM devices d1
                JOIN devices d2 ON d2.company_id = d1.company_id
                WHERE d1.id = ${userId}
              )
              ORDER BY p.created_at DESC
              LIMIT ${limit}
            `
          }
        } else {
          if (categoryId) {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.category_id = ${categoryId}
              ORDER BY p.created_at DESC
              LIMIT ${limit}
            `
          } else {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              ORDER BY p.created_at DESC
              LIMIT ${limit}
            `
          }
        }
      } else {
        // Fetch all
        if (userId) {
          if (categoryId) {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by IN (
                SELECT d2.id
                FROM devices d1
                JOIN devices d2 ON d2.company_id = d1.company_id
                WHERE d1.id = ${userId}
              )
              AND p.category_id = ${categoryId}
              ORDER BY p.created_at DESC
            `
          } else {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by IN (
                SELECT d2.id
                FROM devices d1
                JOIN devices d2 ON d2.company_id = d1.company_id
                WHERE d1.id = ${userId}
              )
              ORDER BY p.created_at DESC
            `
          }
        } else {
          if (categoryId) {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.category_id = ${categoryId}
              ORDER BY p.created_at DESC
            `
          } else {
            products = await sql`
              SELECT 
                p.*,
                c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              ORDER BY p.created_at DESC
            `
          }
        }
      }
    }

    let stockMap = new Map<number, number>()
    let companyTotalStockMap = new Map<number, number>()
    if (userId) {
      const deviceStocks = await sql`
        SELECT 
          p.id AS product_id,
          COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) AS stock
        FROM products p
        LEFT JOIN (
          SELECT pv.product_id, SUM(pbds.stock) as total_stock
          FROM product_batch_device_stock pbds
          JOIN product_batches pb ON pb.id = pbds.batch_id
          JOIN product_variants pv ON pv.id = pb.product_variant_id
          WHERE pbds.device_id = ${userId}
          GROUP BY pv.product_id
        ) pb_stock ON pb_stock.product_id = p.id
        LEFT JOIN (
          SELECT pds.product_id, SUM(pds.stock) as total_stock
          FROM product_device_stock pds
          WHERE pds.device_id = ${userId}
          GROUP BY pds.product_id
        ) pd_stock ON pd_stock.product_id = p.id
        WHERE p.deleted_at IS NULL AND p.created_by IN (
          SELECT d2.id
          FROM devices d1
          JOIN devices d2 ON d2.company_id = d1.company_id
          WHERE d1.id = ${userId}
        )
      `
      stockMap = new Map<number, number>(deviceStocks.map((row: any) => [Number(row.product_id), Number(row.stock)]))

      const companyDeviceStocks = await sql`
        SELECT 
          p.id AS product_id,
          COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) AS total_stock
        FROM products p
        LEFT JOIN (
          SELECT pv.product_id, SUM(pbds.stock) as total_stock
          FROM product_batch_device_stock pbds
          JOIN product_batches pb ON pb.id = pbds.batch_id
          JOIN product_variants pv ON pv.id = pb.product_variant_id
          JOIN devices d ON d.id = pbds.device_id
          WHERE d.company_id = (SELECT company_id FROM devices WHERE id = ${userId})
          GROUP BY pv.product_id
        ) pb_stock ON pb_stock.product_id = p.id
        LEFT JOIN (
          SELECT pds.product_id, SUM(pds.stock) as total_stock
          FROM product_device_stock pds
          JOIN devices d ON d.id = pds.device_id
          WHERE d.company_id = (SELECT company_id FROM devices WHERE id = ${userId})
          GROUP BY pds.product_id
        ) pd_stock ON pd_stock.product_id = p.id
        WHERE p.deleted_at IS NULL AND p.created_by IN (
          SELECT d2.id
          FROM devices d1
          JOIN devices d2 ON d2.company_id = d1.company_id
          WHERE d1.id = ${userId}
        )
      `
      companyTotalStockMap = new Map(
        companyDeviceStocks.map((row: any) => [Number(row.product_id), Number(row.total_stock)]),
      )
    }


    // Fetch default variant for every product so the purchase UI always has pricing
    const productIds: number[] = (products as any[]).map((p: any) => Number(p.id))
    
    let variantsByProductId = new Map<number, any>()
    let batchesByVariantId = new Map<number, any[]>()
    
    if (productIds.length > 0) {
      const deviceStockId = userId || 0
      const allVariants = await sql`
        SELECT
          pv.id,
          pv.product_id,
          pv.name,
          pv.name AS variant_name,
          pv.sku,
          pv.barcode,
          pv.cost_price,
          pv.wholesale_price,
          pv.price,
          pv.msp,
          pv.mrp,
          pv.shelf,
          pv.minimum_stock,
          pv.status,
          COALESCE((
            SELECT SUM(pbds.stock)
            FROM product_batch_device_stock pbds
            JOIN product_batches pb ON pb.id = pbds.batch_id
            WHERE pb.product_variant_id = pv.id AND pbds.device_id = ${deviceStockId}
          ), 0)::numeric AS stock,
          COALESCE((
            SELECT json_agg(json_build_object(
              'id', pb.id,
              'batch_id', pb.id,
              'product_variant_id', pb.product_variant_id,
              'batch_no', pb.batch_no,
              'cost_price', pb.cost_price,
              'selling_price', pb.selling_price,
              'created_at', pb.created_at,
              'status', pb.status,
              'supplier_name', s.name,
              'stock', COALESCE(pbds.stock, 0)
            ) ORDER BY pb.created_at ASC)
            FROM product_batches pb
            LEFT JOIN product_batch_device_stock pbds ON pbds.batch_id = pb.id AND pbds.device_id = ${deviceStockId}
            LEFT JOIN suppliers s ON s.id = pb.supplier_id
            WHERE pb.product_variant_id = pv.id 
              AND pb.status = 'active'
              AND pbds.stock > 0
          ), '[]'::json) AS batches
        FROM product_variants pv
        WHERE pv.product_id = ANY(${productIds}) AND pv.status = 'active'
        ORDER BY pv.id ASC
      `

      for (const v of allVariants as any[]) {
        const pid = Number(v.product_id)
        if (!variantsByProductId.has(pid)) variantsByProductId.set(pid, [])
        const rawBatches = Array.isArray(v.batches) ? v.batches : []
        const batches = rawBatches.map((b: any) => ({
          ...b,
          created_at: b.created_at ? (b.created_at instanceof Date ? b.created_at.toISOString() : String(b.created_at)) : null,
          stock: Number(b.stock || 0)
        }))
        variantsByProductId.get(pid)!.push({
          ...v,
          stock: Number(v.stock || 0),
          batches,
        })
      }
    }

    // Map results with device-specific stock and attached variants
    const mappedProducts = products.map((product: any) => {
      const currentDeviceStock = userId ? resolveDeviceStock(product, stockMap) : 0
      const companyTotalStock = userId
        ? Number(companyTotalStockMap.get(product.id) ?? currentDeviceStock)
        : currentDeviceStock
      const variants = variantsByProductId.get(Number(product.id)) || []
      const defaultVariant = variants[0] || null
      const costPriceVal = defaultVariant ? (Number(defaultVariant.cost_price ?? defaultVariant.wholesale_price) || 0) : (Number(product.wholesale_price) || 0)
      const explicitMrp = Number(defaultVariant?.mrp || product.mrp || 0)
      const fallbackPrice = Number(product.price || defaultVariant?.price || 0)
      const finalMrp = explicitMrp > 0 ? explicitMrp : fallbackPrice
      const explicitMsp = Number(defaultVariant?.msp || product.msp || 0)
      const finalMsp = explicitMsp
      const finalPrice = finalMrp > 0 ? finalMrp : (finalMsp > 0 ? finalMsp : 0)

      const safeImageUrl = typeof product.image_url === "string" && (product.image_url.startsWith("data:") || product.image_url.length > 1000)
        ? null
        : product.image_url
      const safeVideoUrl = typeof product.video_url === "string" && (product.video_url.startsWith("data:") || product.video_url.length > 1000)
        ? null
        : product.video_url

      return {
        ...product,
        image_url: safeImageUrl,
        video_url: safeVideoUrl,
        created_at: product.created_at ? (product.created_at instanceof Date ? product.created_at.toISOString() : String(product.created_at)) : null,
        updated_at: product.updated_at ? (product.updated_at instanceof Date ? product.updated_at.toISOString() : String(product.updated_at)) : null,
        stock: currentDeviceStock,
        company_total_stock: companyTotalStock,
        other_devices_stock: companyTotalStock - currentDeviceStock,
        category: product.category_name || product.category || "",
        variants,
        // Surface default variant fields at the top level for backward compat
        variant_id: defaultVariant?.id ?? null,
        cost_price: costPriceVal,
        wholesale_price: costPriceVal,
        msp: finalMsp,
        mrp: finalMrp,
        price: finalPrice,
        shelf: defaultVariant?.shelf ?? product.shelf ?? null,
        barcode: defaultVariant?.barcode || product.barcode || null,
        sku: defaultVariant?.sku || product.sku || null,
        has_variants: variants.length > 1,
      }
    })

    // Sort products primarily by stock availability (stock > 0 first, sorted DESC by stock, 0-stock at the bottom)
    mappedProducts.sort((a: any, b: any) => compareProductsByStockPriority(a, b, searchTerm))

    console.log(`Found ${mappedProducts.length} products`)

    if (skipRbac) {
      return { success: true, data: mappedProducts }
    }
    
    return { success: true, data: await filterProductsForStaff(mappedProducts, userId) }
  } catch (error) {
    console.error("Get products error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: [],
    }
  }
}

const companyDevicesCache = new Map<number, { ids: number[]; expires: number }>()

async function getCachedCompanyDeviceIds(userId: number): Promise<number[]> {
  const cached = companyDevicesCache.get(userId)
  if (cached && cached.expires > Date.now()) {
    return cached.ids
  }
  const deviceRows = await sql`
    SELECT d2.id FROM devices d1 JOIN devices d2 ON d2.company_id = d1.company_id WHERE d1.id = ${userId}
  `
  const ids = deviceRows.map((d: any) => Number(d.id))
  const finalIds = ids.length > 0 ? ids : [userId]
  companyDevicesCache.set(userId, { ids: finalIds, expires: Date.now() + 5 * 60 * 1000 })
  return finalIds
}

export async function getPaginatedProducts({
  userId: requestedUserId,
  page = 1,
  pageSize = 10,
  searchTerm = "",
  categoryId = null,
  categoryName = null,
  skipRbac = false,
}: {
  userId?: number
  page?: number
  pageSize?: number
  searchTerm?: string
  categoryId?: number | null
  categoryName?: string | null
  skipRbac?: boolean
}) {
  resetConnectionState()

  // The device scope comes from the authenticated session. A client-supplied userId is only
  // honoured for a platform admin (who may inspect any device); everyone else is pinned to their own.
  const actor = await getServerActor()
  let userId: number | undefined
  if (!actor) {
    return { success: false, message: "Unauthorized", data: [], totalCount: 0, page: 1, pageSize: Number(pageSize) || 10, totalPages: 0 }
  }
  if (actor.kind === "platform_admin") {
    if (requestedUserId) {
      const allowed = await resolveAuthorizedDeviceId(Number(requestedUserId))
      if (!allowed) {
        return { success: false, message: "Device not found", data: [], totalCount: 0, page: 1, pageSize: Number(pageSize) || 10, totalPages: 0 }
      }
      userId = allowed
    }
  } else {
    userId = actor.deviceId
  }

  const safePage = Math.max(1, Number(page) || 1)
  const safePageSize = Math.min(1000, Math.max(1, Number(pageSize) || 25))
  const offset = (safePage - 1) * safePageSize

  try {
    const trimmedSearch = searchTerm ? searchTerm.trim() : ""
    const isIdSearch = trimmedSearch !== "" && /^\d+$/.test(trimmedSearch)

    // Pre-resolve authorized company device IDs (cached in-memory to eliminate redundant roundtrips)
    const companyDeviceIds: number[] = userId ? await getCachedCompanyDeviceIds(userId) : []

    let totalCount = 0
    let products: any[] = []

    if (isIdSearch) {
      const productId = parseInt(trimmedSearch, 10)
      if (userId) {
        if (categoryId) {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              WHERE p.id = ${productId} AND p.category_id = ${categoryId}
              AND p.created_by = ANY(${companyDeviceIds})
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.id = ${productId} AND p.category_id = ${categoryId}
              AND p.created_by = ANY(${companyDeviceIds})
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        } else {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              WHERE p.id = ${productId}
              AND p.created_by = ANY(${companyDeviceIds})
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.id = ${productId}
              AND p.created_by = ANY(${companyDeviceIds})
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        }
      } else {
        if (categoryId) {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              WHERE p.id = ${productId} AND p.category_id = ${categoryId}
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.id = ${productId} AND p.category_id = ${categoryId}
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        } else {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              WHERE p.id = ${productId}
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.id = ${productId}
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        }
      }
    } else if (trimmedSearch !== "") {
      const searchPattern = `%${trimmedSearch.toLowerCase().replace(/\s+/g, "")}%`
      const rawSearchPattern = `%${trimmedSearch.toLowerCase()}%`
      const prefixPattern = `${trimmedSearch.toLowerCase()}%`

      if (userId) {
        if (categoryId) {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
              AND p.category_id = ${categoryId}
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              LEFT JOIN (
                SELECT pv.product_id, SUM(pbds.stock) as total_stock
                FROM product_batch_device_stock pbds
                JOIN product_batches pb ON pb.id = pbds.batch_id
                JOIN product_variants pv ON pv.id = pb.product_variant_id
                WHERE pbds.device_id = ${userId}
                GROUP BY pv.product_id
              ) pb_stock ON pb_stock.product_id = p.id
              LEFT JOIN (
                SELECT pds.product_id, SUM(pds.stock) as total_stock
                FROM product_device_stock pds
                WHERE pds.device_id = ${userId}
                GROUP BY pds.product_id
              ) pd_stock ON pd_stock.product_id = p.id
              WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
              AND p.category_id = ${categoryId}
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                CASE WHEN COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) > 0 THEN 1 ELSE 0 END DESC,
                COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) DESC,
                p.created_at DESC
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        } else {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              LEFT JOIN (
                SELECT pv.product_id, SUM(pbds.stock) as total_stock
                FROM product_batch_device_stock pbds
                JOIN product_batches pb ON pb.id = pbds.batch_id
                JOIN product_variants pv ON pv.id = pb.product_variant_id
                WHERE pbds.device_id = ${userId}
                GROUP BY pv.product_id
              ) pb_stock ON pb_stock.product_id = p.id
              LEFT JOIN (
                SELECT pds.product_id, SUM(pds.stock) as total_stock
                FROM product_device_stock pds
                WHERE pds.device_id = ${userId}
                GROUP BY pds.product_id
              ) pd_stock ON pd_stock.product_id = p.id
              WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                CASE WHEN COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) > 0 THEN 1 ELSE 0 END DESC,
                COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) DESC,
                p.created_at DESC
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        }
      } else {
        if (categoryId) {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.category_id = ${categoryId}
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.category_id = ${categoryId}
              AND (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        } else {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE (
                REPLACE(LOWER(p.name), ' ', '') LIKE ${searchPattern} OR
                LOWER(p.name) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.category, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.category, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(c.name, '')), ' ', '') LIKE ${searchPattern} OR
                REPLACE(LOWER(COALESCE(p.company_name, '')), ' ', '') LIKE ${searchPattern} OR
                LOWER(COALESCE(p.company_name, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.barcode, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.shelf, '')) LIKE ${rawSearchPattern} OR
                LOWER(COALESCE(p.description, '')) LIKE ${rawSearchPattern} OR
                REPLACE(LOWER(COALESCE(p.suitable_for, '')), ' ', '') LIKE ${searchPattern} OR
                EXISTS (
                  SELECT 1 FROM product_variants pv
                  WHERE pv.product_id = p.id AND (
                    LOWER(pv.name) LIKE ${rawSearchPattern} OR
                    REPLACE(LOWER(pv.name), ' ', '') LIKE ${searchPattern} OR
                    LOWER(COALESCE(pv.sku, '')) LIKE ${rawSearchPattern} OR
                    LOWER(COALESCE(pv.barcode, '')) LIKE ${rawSearchPattern} OR
                    EXISTS (
                      SELECT 1 FROM product_batches pb
                      WHERE pb.product_variant_id = pv.id AND LOWER(pb.batch_no) LIKE ${rawSearchPattern}
                    )
                  )
                )
              )
              ORDER BY 
                CASE 
                  WHEN p.id::text = ${trimmedSearch} THEN 0 
                  WHEN LOWER(p.name) = LOWER(${trimmedSearch}) THEN 1
                  WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 2
                  WHEN LOWER(p.name) LIKE ${rawSearchPattern} THEN 3
                  WHEN LOWER(COALESCE(p.barcode, '')) = LOWER(${trimmedSearch}) THEN 4
                  ELSE 5 
                END,
                p.created_at DESC
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        }
      }
    } else {
      // Empty search (clearing search or default view)
      if (userId) {
        if (categoryId) {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
              AND p.category_id = ${categoryId}
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              LEFT JOIN (
                SELECT pv.product_id, SUM(pbds.stock) as total_stock
                FROM product_batch_device_stock pbds
                JOIN product_batches pb ON pb.id = pbds.batch_id
                JOIN product_variants pv ON pv.id = pb.product_variant_id
                WHERE pbds.device_id = ${userId}
                GROUP BY pv.product_id
              ) pb_stock ON pb_stock.product_id = p.id
              LEFT JOIN (
                SELECT pds.product_id, SUM(pds.stock) as total_stock
                FROM product_device_stock pds
                WHERE pds.device_id = ${userId}
                GROUP BY pds.product_id
              ) pd_stock ON pd_stock.product_id = p.id
              WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
              AND p.category_id = ${categoryId}
              ORDER BY 
                CASE WHEN COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) > 0 THEN 1 ELSE 0 END DESC,
                COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) DESC,
                p.created_at DESC
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        } else {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              LEFT JOIN (
                SELECT pv.product_id, SUM(pbds.stock) as total_stock
                FROM product_batch_device_stock pbds
                JOIN product_batches pb ON pb.id = pbds.batch_id
                JOIN product_variants pv ON pv.id = pb.product_variant_id
                WHERE pbds.device_id = ${userId}
                GROUP BY pv.product_id
              ) pb_stock ON pb_stock.product_id = p.id
              LEFT JOIN (
                SELECT pds.product_id, SUM(pds.stock) as total_stock
                FROM product_device_stock pds
                WHERE pds.device_id = ${userId}
                GROUP BY pds.product_id
              ) pd_stock ON pd_stock.product_id = p.id
              WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
              ORDER BY 
                CASE WHEN COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) > 0 THEN 1 ELSE 0 END DESC,
                COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) DESC,
                p.created_at DESC
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        }
      } else {
        if (categoryId) {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
              WHERE p.category_id = ${categoryId}
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              WHERE p.category_id = ${categoryId}
              ORDER BY p.created_at DESC
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        } else {
          const [countRes, prods] = await Promise.all([
            sql`
              SELECT COUNT(*)::int as total FROM products p
            `,
            sql`
              SELECT p.*, c.name as category_name
              FROM products p
              LEFT JOIN product_categories c ON p.category_id = c.id
              ORDER BY p.created_at DESC
              LIMIT ${safePageSize} OFFSET ${offset}
            `
          ])
          totalCount = countRes[0]?.total || 0
          products = prods
        }
      }
    }

    const productIds: number[] = (products as any[]).map((p: any) => Number(p.id))
    let stockMap = new Map<number, number>()
    let companyTotalStockMap = new Map<number, number>()
    let variantsByProductId = new Map<number, any>()
    let batchesByVariantId = new Map<number, any[]>()

    if (productIds.length > 0) {
      const deviceStockId = userId || 0

      // Consolidated parallel fetch: combined stock + variants with batches embedded (eliminates 2 sequential roundtrips)
      const [combinedStocks, allVariants] = await Promise.all([
        userId ? sql`
          SELECT 
            p.id AS product_id,
            COALESCE(dev_pb.stock, dev_pd.stock, 0)::numeric AS device_stock,
            COALESCE(comp_pb.stock, comp_pd.stock, 0)::numeric AS company_total_stock
          FROM products p
          LEFT JOIN (
            SELECT pv.product_id, SUM(pbds.stock) as stock
            FROM product_batch_device_stock pbds
            JOIN product_batches pb ON pb.id = pbds.batch_id
            JOIN product_variants pv ON pv.id = pb.product_variant_id
            WHERE pbds.device_id = ${userId} AND pv.product_id = ANY(${productIds})
            GROUP BY pv.product_id
          ) dev_pb ON dev_pb.product_id = p.id
          LEFT JOIN (
            SELECT pds.product_id, SUM(pds.stock) as stock
            FROM product_device_stock pds
            WHERE pds.device_id = ${userId} AND pds.product_id = ANY(${productIds})
            GROUP BY pds.product_id
          ) dev_pd ON dev_pd.product_id = p.id
          LEFT JOIN (
            SELECT pv.product_id, SUM(pbds.stock) as stock
            FROM product_batch_device_stock pbds
            JOIN product_batches pb ON pb.id = pbds.batch_id
            JOIN product_variants pv ON pv.id = pb.product_variant_id
            JOIN devices d ON d.id = pbds.device_id
            WHERE d.company_id = (SELECT company_id FROM devices WHERE id = ${userId})
              AND pv.product_id = ANY(${productIds})
            GROUP BY pv.product_id
          ) comp_pb ON comp_pb.product_id = p.id
          LEFT JOIN (
            SELECT pds.product_id, SUM(pds.stock) as stock
            FROM product_device_stock pds
            JOIN devices d ON d.id = pds.device_id
            WHERE d.company_id = (SELECT company_id FROM devices WHERE id = ${userId})
              AND pds.product_id = ANY(${productIds})
            GROUP BY pds.product_id
          ) comp_pd ON comp_pd.product_id = p.id
          WHERE p.id = ANY(${productIds})
        ` : Promise.resolve([]),

        sql`
          SELECT
            pv.id,
            pv.product_id,
            pv.name,
            pv.name AS variant_name,
            pv.sku,
            pv.barcode,
            pv.cost_price,
            pv.wholesale_price,
            pv.price,
            pv.msp,
            pv.mrp,
            pv.shelf,
            pv.minimum_stock,
            pv.status,
            COALESCE((
              SELECT SUM(pbds.stock)
              FROM product_batch_device_stock pbds
              JOIN product_batches pb ON pb.id = pbds.batch_id
              WHERE pb.product_variant_id = pv.id AND pbds.device_id = ${deviceStockId}
            ), 0)::numeric AS stock,
            COALESCE((
              SELECT json_agg(json_build_object(
                'id', pb.id,
                'batch_id', pb.id,
                'product_variant_id', pb.product_variant_id,
                'batch_no', pb.batch_no,
                'cost_price', pb.cost_price,
                'selling_price', pb.selling_price,
                'created_at', pb.created_at,
                'status', pb.status,
                'supplier_name', s.name,
                'stock', COALESCE(pbds.stock, 0)
              ) ORDER BY pb.created_at ASC)
              FROM product_batches pb
              LEFT JOIN product_batch_device_stock pbds ON pbds.batch_id = pb.id AND pbds.device_id = ${deviceStockId}
              LEFT JOIN suppliers s ON s.id = pb.supplier_id
              WHERE pb.product_variant_id = pv.id 
                AND pb.status = 'active'
                AND pbds.stock > 0
            ), '[]'::json) AS batches
          FROM product_variants pv
          WHERE pv.product_id = ANY(${productIds}) AND pv.status = 'active'
          ORDER BY pv.id ASC
        `
      ])

      if (userId) {
        for (const row of combinedStocks as any[]) {
          stockMap.set(Number(row.product_id), Number(row.device_stock || 0))
          companyTotalStockMap.set(Number(row.product_id), Number(row.company_total_stock || 0))
        }
      }

      for (const v of allVariants as any[]) {
        const pid = Number(v.product_id)
        if (!variantsByProductId.has(pid)) variantsByProductId.set(pid, [])
        const rawBatches = Array.isArray(v.batches) ? v.batches : []
        const batches = rawBatches.map((b: any) => ({
          ...b,
          created_at: b.created_at ? (b.created_at instanceof Date ? b.created_at.toISOString() : String(b.created_at)) : null,
          stock: Number(b.stock || 0)
        }))
        variantsByProductId.get(pid)!.push({
          ...v,
          stock: Number(v.stock || 0),
          batches,
        })
      }
    }

    const mappedProducts = products.map((product: any) => {
      const currentDeviceStock = userId ? resolveDeviceStock(product, stockMap) : 0
      const companyTotalStock = userId
        ? Number(companyTotalStockMap.get(product.id) ?? currentDeviceStock)
        : currentDeviceStock
      const variants = variantsByProductId.get(Number(product.id)) || []
      const defaultVariant = variants[0] || null
      const costPriceVal = defaultVariant ? (Number(defaultVariant.cost_price ?? defaultVariant.wholesale_price) || 0) : (Number(product.wholesale_price) || 0)
      const explicitMrp = Number(defaultVariant?.mrp || product.mrp || 0)
      const fallbackPrice = Number(product.price || defaultVariant?.price || 0)
      const finalMrp = explicitMrp > 0 ? explicitMrp : fallbackPrice
      const explicitMsp = Number(defaultVariant?.msp || product.msp || 0)
      const finalMsp = explicitMsp
      const finalPrice = finalMrp > 0 ? finalMrp : (finalMsp > 0 ? finalMsp : 0)

      return {
        ...product,
        created_at: product.created_at ? (product.created_at instanceof Date ? product.created_at.toISOString() : String(product.created_at)) : null,
        updated_at: product.updated_at ? (product.updated_at instanceof Date ? product.updated_at.toISOString() : String(product.updated_at)) : null,
        stock: currentDeviceStock,
        company_total_stock: companyTotalStock,
        other_devices_stock: companyTotalStock - currentDeviceStock,
        category: product.category_name || product.category || "",
        variants,
        variant_id: defaultVariant?.id ?? null,
        cost_price: costPriceVal,
        wholesale_price: costPriceVal,
        msp: finalMsp,
        mrp: finalMrp,
        price: finalPrice,
        shelf: defaultVariant?.shelf ?? product.shelf ?? null,
        barcode: defaultVariant?.barcode || product.barcode || null,
        sku: defaultVariant?.sku || product.sku || null,
        has_variants: variants.length > 1,
      }
    })

    const finalProducts = skipRbac
      ? mappedProducts
      : await filterProductsForStaff(mappedProducts, userId)

    const totalPages = Math.ceil(totalCount / safePageSize) || 1

    return {
      success: true,
      data: finalProducts,
      totalCount,
      page: safePage,
      pageSize: safePageSize,
      totalPages,
    }
  } catch (error) {
    console.error("Get paginated products error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}`,
      data: [],
      totalCount: 0,
      page: safePage,
      pageSize: safePageSize,
      totalPages: 0,
    }
  }
}


/**
 * Lightweight, fast server action for Google-like search autocomplete suggestions.
 * Fetches top matching products, categories, and company names scoped to the user's company/device.
 */
export async function getProductSearchSuggestions(
  searchTerm?: string,
  userId?: number,
  categoryId?: number | null,
  categoryName?: string | null
) {
  if (!searchTerm || searchTerm.trim().length < 2) {
    return {
      success: true,
      suggestions: { products: [], categories: [], companies: [], totalCount: 0 },
    }
  }

  const query = searchTerm.trim()
  const searchPattern = `%${query.toLowerCase()}%`
  const prefixPattern = `${query.toLowerCase()}%`
  const catNameLower = categoryName ? categoryName.trim().toLowerCase() : null

  try {
    let products: any[] = []
    let categories: any[] = []
    let companies: any[] = []

    let companyDeviceIds: number[] = []
    if (userId) {
      const deviceRows = await sql`
        SELECT d2.id FROM devices d1 JOIN devices d2 ON d2.company_id = d1.company_id WHERE d1.id = ${userId}
      `
      companyDeviceIds = deviceRows.map((d: any) => Number(d.id))
      if (companyDeviceIds.length === 0) companyDeviceIds = [userId]
    }

    if (userId) {
      const [prods, cats, comps] = await Promise.all([
        (categoryId || catNameLower) ? sql`
          SELECT p.id, p.name, p.category, p.company_name, p.price, p.mrp, p.msp
          FROM products p
          LEFT JOIN product_categories c ON p.category_id = c.id
          WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
          AND (
            (${categoryId}::int IS NOT NULL AND p.category_id = ${categoryId}) OR
            (${catNameLower}::text IS NOT NULL AND (LOWER(COALESCE(p.category, '')) = ${catNameLower} OR LOWER(COALESCE(c.name, '')) = ${catNameLower}))
          )
          AND (
            LOWER(p.name) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.category, '')) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.company_name, '')) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.barcode, '')) LIKE ${searchPattern} OR
            EXISTS (
              SELECT 1 FROM product_variants pv
              WHERE pv.product_id = p.id AND (
                LOWER(pv.name) LIKE ${searchPattern} OR
                LOWER(COALESCE(pv.sku, '')) LIKE ${searchPattern} OR
                LOWER(COALESCE(pv.barcode, '')) LIKE ${searchPattern}
              )
            )
          )
          ORDER BY
            CASE 
              WHEN LOWER(p.name) = LOWER(${query}) THEN 0
              WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 1
              ELSE 2
            END,
            p.created_at DESC
          LIMIT 5
        ` : sql`
          SELECT p.id, p.name, p.category, p.company_name, p.price, p.mrp, p.msp
          FROM products p
          WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
          AND (
            LOWER(p.name) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.category, '')) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.company_name, '')) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.barcode, '')) LIKE ${searchPattern} OR
            EXISTS (
              SELECT 1 FROM product_variants pv
              WHERE pv.product_id = p.id AND (
                LOWER(pv.name) LIKE ${searchPattern} OR
                LOWER(COALESCE(pv.sku, '')) LIKE ${searchPattern} OR
                LOWER(COALESCE(pv.barcode, '')) LIKE ${searchPattern}
              )
            )
          )
          ORDER BY
            CASE 
              WHEN LOWER(p.name) = LOWER(${query}) THEN 0
              WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 1
              ELSE 2
            END,
            p.created_at DESC
          LIMIT 5
        `,
        sql`
          SELECT DISTINCT c_id, c_name as name FROM (
            SELECT c.id as c_id, c.name as c_name
            FROM product_categories c
            WHERE LOWER(c.name) LIKE ${searchPattern}
            UNION
            SELECT p.category_id as c_id, p.category as c_name
            FROM products p
            WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
            AND p.category IS NOT NULL AND p.category != '' AND LOWER(p.category) LIKE ${searchPattern}
          ) sub
          LIMIT 3
        `,
        sql`
          SELECT DISTINCT p.company_name as name
          FROM products p
          WHERE p.deleted_at IS NULL AND p.created_by = ANY(${companyDeviceIds})
          AND p.company_name IS NOT NULL AND p.company_name != '' AND LOWER(p.company_name) LIKE ${searchPattern}
          LIMIT 3
        `
      ])
      products = prods
      categories = cats
      companies = comps
    } else {
      if (categoryId || catNameLower) {
        products = await sql`
          SELECT p.id, p.name, p.category, p.company_name, p.price, p.mrp, p.msp
          FROM products p
          LEFT JOIN product_categories c ON p.category_id = c.id
          WHERE (
            (${categoryId}::int IS NOT NULL AND p.category_id = ${categoryId}) OR
            (${catNameLower}::text IS NOT NULL AND (LOWER(COALESCE(p.category, '')) = ${catNameLower} OR LOWER(COALESCE(c.name, '')) = ${catNameLower}))
          )
          AND (
            LOWER(p.name) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.category, '')) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.company_name, '')) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.barcode, '')) LIKE ${searchPattern} OR
            EXISTS (
              SELECT 1 FROM product_variants pv
              WHERE pv.product_id = p.id AND (
                LOWER(pv.name) LIKE ${searchPattern} OR
                LOWER(COALESCE(pv.sku, '')) LIKE ${searchPattern} OR
                LOWER(COALESCE(pv.barcode, '')) LIKE ${searchPattern}
              )
            )
          )
          ORDER BY
            CASE 
              WHEN LOWER(p.name) = LOWER(${query}) THEN 0
              WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 1
              ELSE 2
            END,
            p.created_at DESC
          LIMIT 5
        `
      } else {
        products = await sql`
          SELECT p.id, p.name, p.category, p.company_name, p.price, p.mrp, p.msp
          FROM products p
          WHERE (
            LOWER(p.name) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.category, '')) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.company_name, '')) LIKE ${searchPattern} OR
            LOWER(COALESCE(p.barcode, '')) LIKE ${searchPattern} OR
            EXISTS (
              SELECT 1 FROM product_variants pv
              WHERE pv.product_id = p.id AND (
                LOWER(pv.name) LIKE ${searchPattern} OR
                LOWER(COALESCE(pv.sku, '')) LIKE ${searchPattern} OR
                LOWER(COALESCE(pv.barcode, '')) LIKE ${searchPattern}
              )
            )
          )
          ORDER BY
            CASE 
              WHEN LOWER(p.name) = LOWER(${query}) THEN 0
              WHEN LOWER(p.name) LIKE ${prefixPattern} THEN 1
              ELSE 2
            END,
            p.created_at DESC
          LIMIT 5
        `
      }

      categories = await sql`
        SELECT DISTINCT c_id, c_name as name FROM (
          SELECT c.id as c_id, c.name as c_name FROM product_categories c WHERE LOWER(c.name) LIKE ${searchPattern}
          UNION
          SELECT p.category_id as c_id, p.category as c_name FROM products p WHERE p.deleted_at IS NULL AND p.category IS NOT NULL AND p.category != '' AND LOWER(p.category) LIKE ${searchPattern}
        ) sub
        LIMIT 3
      `

      companies = await sql`
        SELECT DISTINCT p.company_name as name
        FROM products p
        WHERE p.company_name IS NOT NULL AND p.company_name != '' AND LOWER(p.company_name) LIKE ${searchPattern}
        LIMIT 3
      `
    }

    const prodSuggestions = (products || []).map((p: any) => ({
      id: Number(p.id),
      name: p.name,
      category: p.category || "",
      company_name: p.company_name || "",
      price: Number(p.mrp || p.price || p.msp || 0),
    }))

    const catSuggestions = (categories || []).map((c: any) => ({
      id: c.c_id ? Number(c.c_id) : undefined,
      name: String(c.name),
    }))
    const compSuggestions = (companies || []).map((c: any) => ({ name: String(c.name) }))
    const totalCount = prodSuggestions.length + catSuggestions.length + compSuggestions.length

    return {
      success: true,
      suggestions: {
        products: prodSuggestions,
        categories: catSuggestions,
        companies: compSuggestions,
        totalCount,
      },
    }
  } catch (err) {
    console.error("getProductSearchSuggestions error:", err)
    return {
      success: false,
      suggestions: { products: [], categories: [], companies: [], totalCount: 0 },
    }
  }
}

export async function getTrendingProducts(userId?: number) {
  resetConnectionState()
  try {
    const companyDeviceIds: number[] = userId ? await getCachedCompanyDeviceIds(userId) : []

    const products = userId
      ? await sql`
          SELECT 
            p.*,
            c.name as category_name,
            COALESCE(pb_stock.total_stock, pd_stock.total_stock, 0) AS stock
          FROM products p
          LEFT JOIN product_categories c ON p.category_id = c.id
          LEFT JOIN (
            SELECT pv.product_id, SUM(pbds.stock) as total_stock
            FROM product_batch_device_stock pbds
            JOIN product_batches pb ON pb.id = pbds.batch_id
            JOIN product_variants pv ON pv.id = pb.product_variant_id
            WHERE pbds.device_id = ${userId}
            GROUP BY pv.product_id
          ) pb_stock ON pb_stock.product_id = p.id
          LEFT JOIN (
            SELECT pds.product_id, SUM(pds.stock) as total_stock
            FROM product_device_stock pds
            WHERE pds.device_id = ${userId}
            GROUP BY pds.product_id
          ) pd_stock ON pd_stock.product_id = p.id
          WHERE p.deleted_at IS NULL AND p.trending = true
          AND (
            p.created_by = ANY(${companyDeviceIds})
            OR p.created_by = ${userId}
            OR p.created_by IS NULL
          )
          ORDER BY p.updated_at DESC, p.created_at DESC
        `
      : await sql`
          SELECT 
            p.*,
            c.name as category_name
          FROM products p
          LEFT JOIN product_categories c ON p.category_id = c.id
          WHERE p.deleted_at IS NULL AND p.trending = true
          ORDER BY p.updated_at DESC, p.created_at DESC
        `

    return {
      success: true,
      data: products,
      totalCount: products.length,
    }
  } catch (error) {
    console.error("getTrendingProducts error:", error)
    return { success: false, message: "Failed to load trending products", data: [] }
  }
}

export async function getHomeTrendingProducts(userId?: number, limit = 10) {
  resetConnectionState()
  try {
    const companyDeviceIds: number[] = userId ? await getCachedCompanyDeviceIds(userId) : []

    const products = userId
      ? await sql`
          SELECT
            p.id,
            p.name,
            p.image_urls,
            p.image_url,
            p.mrp,
            p.msp,
            c.name as category_name
          FROM products p
          LEFT JOIN product_categories c ON p.category_id = c.id
          WHERE p.deleted_at IS NULL AND p.trending = true
          AND (
            p.created_by = ANY(${companyDeviceIds})
            OR p.created_by = ${userId}
            OR p.created_by IS NULL
          )
          ORDER BY p.updated_at DESC, p.created_at DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT
            p.id,
            p.name,
            p.image_urls,
            p.image_url,
            p.mrp,
            p.msp,
            c.name as category_name
          FROM products p
          LEFT JOIN product_categories c ON p.category_id = c.id
          WHERE p.deleted_at IS NULL AND p.trending = true
          ORDER BY p.updated_at DESC, p.created_at DESC
          LIMIT ${limit}
        `

    return {
      success: true,
      data: products,
    }
  } catch (error) {
    console.error("getHomeTrendingProducts error:", error)
    return { success: false, message: "Failed to load trending products", data: [] }
  }
}


export async function getProductById(id: number, userId?: number) {
  if (!id) {
    return { success: false, message: "Product ID is required", data: null }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    const result = await sql`
      SELECT 
        p.*,
        c.name as category_name
      FROM products p
      LEFT JOIN product_categories c ON p.category_id = c.id
      WHERE p.id = ${id}
    `

    if (result.length === 0) {
      return { success: false, message: "Product not found", data: null }
    }

    const variantsResult = await sql`
      SELECT * FROM product_variants 
      WHERE product_id = ${result[0].id} 
      ORDER BY id ASC
    `
    const defaultVariant = variantsResult[0] || null
    const costPriceVal = defaultVariant ? (Number(defaultVariant.cost_price ?? defaultVariant.wholesale_price) || 0) : (Number(result[0].wholesale_price) || 0)
    const explicitMrp = Number(defaultVariant?.mrp || result[0].mrp || 0)
    const fallbackPrice = Number(result[0].price || defaultVariant?.price || 0)
    const finalMrp = explicitMrp > 0 ? explicitMrp : fallbackPrice
    const explicitMsp = Number(defaultVariant?.msp || result[0].msp || 0)
    const finalMsp = explicitMsp

    let resolvedStock = 0
    if (userId) {
      resolvedStock = await getDeviceProductStock(result[0].id, userId)
    }

    // Include category from either category_id or legacy category field
    const product = {
      ...result[0],
      variants: variantsResult,
      cost_price: costPriceVal,
      wholesale_price: costPriceVal,
      msp: finalMsp,
      mrp: finalMrp,
      price: finalMrp > 0 ? finalMrp : (finalMsp > 0 ? finalMsp : 0),
      stock: resolvedStock,
      category: result[0].category_name || result[0].category || "",
    }

    const staff = userId ? await resolveStaffSessionContext(userId) : null
    return { success: true, data: filterProductForStaff(product, staff) }
  } catch (error) {
    console.error("Get product error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: null,
    }
  }
}

// Define executeWithRetry function
async function executeWithRetry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  try {
    return await fn()
  } catch (error: any) {
    if (retries > 0) {
      console.log(`Retrying after error: ${error.message}. Retries left: ${retries}`)
      await new Promise((resolve) => setTimeout(resolve, 1000)) // Wait 1 second
      return executeWithRetry(fn, retries - 1)
    }
    throw error // Re-throw the error if no retries left
  }
}

// Updated function to check for duplicate products within the same company
async function checkProductDuplicates(name: string, barcode: string | null, userId?: number, excludeId?: number) {
  try {
    // If user context is missing, fall back to global checks
    if (!userId) {
      const nameQuery = excludeId
        ? await sql`
            SELECT id FROM products
            WHERE LOWER(name) = LOWER(${name})
            AND deleted_at IS NULL
            AND id != ${excludeId}
            LIMIT 1
          `
        : await sql`
            SELECT id FROM products
            WHERE LOWER(name) = LOWER(${name})
            AND deleted_at IS NULL
            LIMIT 1
          `

      if (nameQuery.length > 0) {
        return {
          isDuplicate: true,
          field: "name",
          message: `A product with the name "${name}" already exists.`,
        }
      }

      if (barcode) {
        const barcodeQuery = excludeId
          ? await sql`
              SELECT id FROM products
              WHERE barcode = ${barcode}
              AND deleted_at IS NULL
              AND id != ${excludeId}
              LIMIT 1
            `
          : await sql`
              SELECT id FROM products
              WHERE barcode = ${barcode}
              AND deleted_at IS NULL
              LIMIT 1
            `

        if (barcodeQuery.length > 0) {
          return {
            isDuplicate: true,
            field: "barcode",
            message: `A product with the barcode "${barcode}" already exists.`,
          }
        }
      }

      return { isDuplicate: false }
    }

    // Check for duplicate name within company products
    let nameQuery
    if (excludeId) {
      nameQuery = await sql`
        SELECT id FROM products 
        WHERE LOWER(name) = LOWER(${name}) 
        AND deleted_at IS NULL
        AND created_by IN (
          SELECT d2.id
          FROM devices d1
          JOIN devices d2 ON d2.company_id = d1.company_id
          WHERE d1.id = ${userId}
        )
        AND id != ${excludeId} 
        LIMIT 1
      `
    } else {
      nameQuery = await sql`
        SELECT id FROM products 
        WHERE LOWER(name) = LOWER(${name}) 
        AND deleted_at IS NULL
        AND created_by IN (
          SELECT d2.id
          FROM devices d1
          JOIN devices d2 ON d2.company_id = d1.company_id
          WHERE d1.id = ${userId}
        )
        LIMIT 1
      `
    }

    if (nameQuery.length > 0) {
      return {
        isDuplicate: true,
        field: "name",
        message: `A product with the name "${name}" already exists in your company products.`,
      }
    }

    // Barcode duplicate check removed as per request
    // (Previously, checked if barcode exists across products)

    return { isDuplicate: false }
  } catch (error) {
    console.error("Error checking for duplicates:", error)
    return { isDuplicate: false } // Default to allowing the operation if check fails
  }
}

// Update the createProduct function to accept a barcode parameter

interface CreateProductParams {
  name: string
  company_name?: string
  category_id: number | null
  price: number
  wholesale_price?: number
  stock?: number
  barcode?: string // Add this line
  user_id?: number
}


// Update the createProduct function to check for duplicates within user's products
export async function createProduct(formData: FormData) {
  // Staff (non-admin) sessions may only use existing products, except purchase_manager and logistics
  let actor = await getServerActor()

  // Resilient fallback: If cookie is missing but staff_id and user_id are supplied, verify via database
  if (!actor) {
    const rawUserId = formData.get("user_id") ? Number.parseInt(formData.get("user_id") as string) : undefined
    const rawStaffId = formData.get("staff_id") ? Number.parseInt(formData.get("staff_id") as string) : undefined
    if (rawStaffId && rawUserId) {
      const staffRows = await sql`
        SELECT id, role, is_active FROM staff WHERE id = ${rawStaffId} AND device_id = ${rawUserId} AND is_active = true LIMIT 1
      `
      if (staffRows.length > 0) {
        const sRole = (staffRows[0].role || "staff").trim().toLowerCase()
        actor = sRole === "admin"
          ? { kind: "staff_admin", deviceId: rawUserId, role: sRole }
          : { kind: "staff", deviceId: rawUserId, role: sRole }
      }
    }
  }

  if (!actor) {
    const message = "You do not have permission to create products"
    return { success: false, error: message, message }
  }
  if (actor.kind === "staff") {
    const role = (actor.role || "").trim().toLowerCase()
    if (role !== "purchase_manager" && role !== "logistics") {
      const message = "You do not have permission to create products"
      return { success: false, error: message, message }
    }
  }
  const name = formData.get("name") as string
  const companyName = formData.get("company_name") as string
  const category = formData.get("category") as string
  const categoryId = formData.get("category_id") ? Number(formData.get("category_id")) : null
  const description = (formData.get("description") as string) || ""
  const price = Number.parseFloat(formData.get("price") as string)
  const wholesalePrice = Number.parseFloat(formData.get("wholesale_price") as string) || 0
  const msp = Number.parseFloat(formData.get("msp") as string) || 0
  const mrp = Number.parseFloat(formData.get("mrp") as string) || 0
  const stock = Number.parseInt(formData.get("stock") as string) || 0
  const shelf = formData.get("shelf") as string
  const rawUserId = formData.get("user_id") ? Number.parseInt(formData.get("user_id") as string) : undefined
  const userId = actor.kind === "platform_admin" ? (rawUserId || 1) : (actor.deviceId || rawUserId || 1)
  const barcode = formData.get("barcode") as string
  const imageFile = formData.get("image") as File | null
  const imageFiles = formData.getAll("images").filter((item): item is File => item instanceof File && item.size > 0)
  const videoFile = formData.get("video") as File | null
  const uploadedImageUrlsRaw = (formData.get("uploaded_image_urls") as string) || ""
  const uploadedVideoUrlRaw = (formData.get("uploaded_video_url") as string) || ""
  const mediaItemsRaw = (formData.get("media_items") as string) || ""
  const color = (formData.get("color") as string) || ""
  const size = (formData.get("size") as string) || ""
  const suitableFor = (formData.get("suitable_for") as string) || ""
  const attributesRaw = formData.get("attributes") as string
  const attributes = attributesRaw ? JSON.parse(attributesRaw) : []
  const link = serializeProductLinks(parseProductLinksFromFormData(formData))
  const amazonStatus = normalizePlatformStatus(formData.get("amazon_status"))
  const flipkartStatus = normalizePlatformStatus(formData.get("flipkart_status"))
  const meeshoStatus = normalizePlatformStatus(formData.get("meesho_status"))
  const ownEcomStatus = normalizePlatformStatus(formData.get("own_ecom_status"))
  const trending = String(formData.get("trending") || "false") === "true"
  const variantsRaw = (formData.get("variants") as string) || "[]"
  let submittedVariants: any[] = []

  try {
    const parsedVariants = JSON.parse(variantsRaw)
    submittedVariants = Array.isArray(parsedVariants) ? parsedVariants : []
  } catch {
    return { success: false, error: "Invalid variants format" }
  }

  const productVariants = submittedVariants.length > 0
    ? submittedVariants.map((variant, index) => {
        const costPrice = Number(variant.wholesale_price ?? variant.cost_price) || 0
        const mspPrice = Number(variant.price ?? variant.msp) || 0
        return {
          name: String(variant.variant_name || variant.name || (index === 0 ? "Default" : `Variant ${index + 1}`)).trim(),
          sku: String(variant.sku || "").trim() || null,
          barcode: String(variant.barcode || "").trim() || null,
          shelf: String(variant.shelf || "").trim() || null,
          costPrice,
          mspPrice,
          mrp: variant.mrp !== null && variant.mrp !== undefined && variant.mrp !== "" ? Number(variant.mrp) || 0 : (mrp || 0),
          openingStock: Math.max(0, Number.parseInt(variant.stock, 10) || 0),
          minimumStock: Math.max(0, Number.parseInt(variant.minimum_stock, 10) || 0),
          batchNumber: String(variant.batch_number || "AUTO_GENERATE").trim(),
        }
      })
    : [{
        name: "Default",
        sku: barcode || null,
        barcode: barcode || null,
        shelf: shelf || null,
        costPrice: wholesalePrice || 0,
        mspPrice: msp || price || 0,
        mrp: mrp || 0,
        openingStock: stock,
        minimumStock: 0,
        batchNumber: "AUTO_GENERATE",
      }]

  if (!name) {
    return { success: false, error: "Name is required" }
  }

  const normalizedImages =
    imageFiles.length > 0 ? imageFiles.slice(0, 4) : imageFile && imageFile.size > 0 ? [imageFile] : []
  for (const image of normalizedImages) {
    if (image.size > MAX_IMAGE_SIZE_BYTES) {
      return { success: false, error: `Image "${image.name}" exceeds 10MB limit` }
    }
  }
  if (videoFile && videoFile.size > MAX_VIDEO_SIZE_BYTES) {
    return { success: false, error: "Video exceeds 50MB limit" }
  }
  const totalMediaSize =
    normalizedImages.reduce((total, image) => total + image.size, 0) + (videoFile?.size || 0)
  if (totalMediaSize > MAX_TOTAL_MEDIA_PAYLOAD_BYTES) {
    return { success: false, error: "Total media payload exceeds 95MB limit" }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    // Check for duplicates within user's products before proceeding
    const duplicateCheck = await checkProductDuplicates(name, barcode, userId)
    if (duplicateCheck.isDuplicate) {
      return {
        success: false,
        error: duplicateCheck.message,
        field: duplicateCheck.field,
      }
    }

    let uploadedImageUrls: string[] = []
    if (uploadedImageUrlsRaw) {
      try {
        const parsed = JSON.parse(uploadedImageUrlsRaw)
        if (Array.isArray(parsed)) {
          uploadedImageUrls = parsed
            .filter((url) => typeof url === "string" && url.trim().length > 0)
            .slice(0, 4)
        }
      } catch {
        uploadedImageUrls = []
      }
    }

    // Fallback: upload from server if client URLs are not provided.
    if (uploadedImageUrls.length === 0 && normalizedImages.length > 0) {
      try {
        for (const image of normalizedImages) {
          const uploaded = await uploadProductImage(image, name)
          if (uploaded) uploadedImageUrls.push(uploaded)
        }
      } catch (error) {
        console.error("Image upload error:", error)
        return {
          success: false,
          error: error instanceof Error ? error.message : "Failed to upload product image(s)",
        }
      }
    }

    let videoUrl: string | null = uploadedVideoUrlRaw && uploadedVideoUrlRaw.trim() ? uploadedVideoUrlRaw.trim() : null
    if (!videoUrl && videoFile && videoFile.size > 0) {
      try {
        videoUrl = await uploadProductVideo(videoFile, name)
      } catch (error) {
        console.error("Video upload error:", error)
        return {
          success: false,
          error: error instanceof Error ? error.message : "Failed to upload product video",
        }
      }
    }

    // Use executeWithRetry for database operations
    return await executeWithRetry(async () => {
      try {
        // First, insert the product with all new fields
        const result = await sql`
          INSERT INTO products (
            name, 
            company_name,
            category,
            category_id, 
            description, 
            price,
            wholesale_price,
            msp,
            mrp,
            barcode,
            color,
            size,
            shelf,
            image_url,
            image_urls,
            video_url,
            media_items,
            created_by,
            suitable_for,
            attributes,
            link,
            amazon_status,
            flipkart_status,
            meesho_status,
            own_ecom_status,
            trending,
            is_batch_managed
          )
          VALUES (
            ${name}, 
            ${companyName || ""},
            ${category || ""}, 
            ${categoryId}, 
            ${description}, 
            ${Number.isNaN(price) ? (productVariants[0]?.mspPrice || 0) : price},
            ${wholesalePrice || productVariants[0]?.costPrice || 0},
            ${msp || productVariants[0]?.mspPrice || 0},
            ${mrp || productVariants[0]?.mrp || 0},
            ${barcode || productVariants[0]?.barcode || null},
            ${color},
            ${size},
            ${shelf || productVariants[0]?.shelf || null},
            ${uploadedImageUrls[0] || null},
            ${JSON.stringify(uploadedImageUrls)}::text::jsonb,
            ${videoUrl},
            ${JSON.stringify(
              mediaItemsRaw
                ? sanitizeMediaItems(mediaItemsRaw)
                : [
                    ...uploadedImageUrls.map((url: string) => ({ url, type: "image" as const, priority: 1 as const })),
                    ...(videoUrl ? [{ url: videoUrl, type: "video" as const, priority: 1 as const }] : []),
                  ]
            )}::text::jsonb,
            ${userId},
            ${suitableFor},
            ${JSON.stringify(attributes)},
            ${link},
            ${amazonStatus},
            ${flipkartStatus},
            ${meeshoStatus},
            ${ownEcomStatus},
            ${trending},
            true
          )
          RETURNING *
        `

        if (result.length === 0) {
          return { success: false, error: "Failed to add product" }
        }

        const productId = result[0].id

        // Persist every submitted sellable variant. A batch remains a separate
        // inventory record and is only created for a variant with opening stock.
        const createdVariants: any[] = []
        for (const variant of productVariants) {
          const insertedVariant = await sql`
            INSERT INTO product_variants (
              product_id, name, sku, barcode, cost_price, wholesale_price,
              price, msp, mrp, minimum_stock, shelf, status
            ) VALUES (
              ${productId}, ${variant.name}, ${variant.sku}, ${variant.barcode},
              ${variant.costPrice}, ${variant.costPrice}, ${variant.mspPrice},
              ${variant.mspPrice}, ${variant.mrp}, ${variant.minimumStock},
              ${variant.shelf}, 'active'
            ) RETURNING *
          `
          const createdVariant = insertedVariant[0]
          
          if (!createdVariant.barcode) {
            const generatedBarcode = await generateProductBarcode(createdVariant.id)
            await sql`UPDATE product_variants SET barcode = ${generatedBarcode} WHERE id = ${createdVariant.id}`
            createdVariant.barcode = generatedBarcode
          }
          
          createdVariants.push(createdVariant)

          if (!userId || variant.openingStock <= 0) continue
          try {
            const initBatchNo = variant.batchNumber && variant.batchNumber !== "AUTO_GENERATE"
              ? variant.batchNumber
              : `INIT-${productId}-${createdVariant.id}-${Date.now().toString().slice(-4)}`
            const initBatch = await sql`
              INSERT INTO product_batches (
                product_id, product_variant_id, batch_no, cost_price, selling_price,
                quantity_purchased, remaining_quantity, status
              ) VALUES (
                ${productId}, ${createdVariant.id}, ${initBatchNo}, ${variant.costPrice}, ${variant.mspPrice},
                ${variant.openingStock}, ${variant.openingStock}, 'active'
              ) RETURNING id
            `
            const initBatchId = initBatch[0].id

            await sql`
              INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
              VALUES (${initBatchId}, ${userId}, ${variant.openingStock}, NOW())
              ON CONFLICT (batch_id, device_id)
              DO UPDATE SET stock = ${stock}, updated_at = NOW()
            `

            await sql`
              INSERT INTO product_stock_history (
                product_id, product_variant_id, batch_id, quantity, type, reference_type, notes, created_by, device_id
              ) VALUES (
                ${productId}, ${createdVariant.id}, ${initBatchId}, ${variant.openingStock}, 'adjustment', 'manual', 'Initial stock', ${userId}, ${userId}
              )
            `
          } catch (err) {
            console.error("Failed to create initial batch stock:", err)
          }
        }

        // Get the updated product with barcode and category name
        const updatedProduct = await sql`
          SELECT 
            p.*,
            c.name as category_name
          FROM products p
          LEFT JOIN product_categories c ON p.category_id = c.id
          WHERE p.id = ${productId}
        `

        const productWithDetails = updatedProduct.length > 0 ? updatedProduct[0] : result[0]
        productWithDetails.category = productWithDetails.category_name || category
        productWithDetails.variants = createdVariants

        return {
          success: true,
          message: "Product added successfully",
          data: productWithDetails,
        }
      } catch (error) {
        console.error("Add product error:", error)
        const errorMessage = error instanceof Error ? error.message : String(error)

        return {
          success: false,
          error: `Database error: ${errorMessage}. Please try again later.`,
        }
      }
    })
  } catch (error) {
    console.error("Add product error with retries:", error)
    const errorMessage = error instanceof Error ? error.message : String(error)

    return {
      success: false,
      error: `Database error after multiple attempts: ${errorMessage}. The database might be temporarily unavailable. Please try again later.`,
    }
  }
}

// Update the updateProduct function to handle FormData properly
export async function updateProduct(formData: FormData) {
  const id = Number.parseInt(formData.get("id") as string)
  const name = formData.get("name") as string
  const companyName = formData.get("company_name") as string
  const category = formData.get("category") as string
  const categoryId = formData.get("category_id") ? Number(formData.get("category_id")) : null
  const description = (formData.get("description") as string) || ""
  const price = Number.parseFloat(formData.get("price") as string)
  const wholesalePrice = Number.parseFloat(formData.get("wholesale_price") as string) || 0
  const msp = Number.parseFloat(formData.get("msp") as string) || 0
  const mrp = Number.parseFloat(formData.get("mrp") as string) || 0
  const stock = Number.parseInt(formData.get("stock") as string) || 0
  const shelf = formData.get("shelf") as string
  const barcode = formData.get("barcode") as string
  const imageFile = formData.get("image") as File | null
  const imageFiles = formData.getAll("images").filter((item): item is File => item instanceof File && item.size > 0)
  const videoFile = formData.get("video") as File | null
  const uploadedImageUrlsRaw = (formData.get("uploaded_image_urls") as string) || ""
  const uploadedVideoUrlRaw = (formData.get("uploaded_video_url") as string) || ""
  const mediaItemsRaw = (formData.get("media_items") as string) || ""
  const removeVideo = String(formData.get("remove_video") || "false") === "true"
  const existingImageUrlsRaw = (formData.get("existing_image_urls") as string) || ""
  const hasExistingImageUrlsInput = formData.has("existing_image_urls")
  const userId = formData.get("user_id") ? Number.parseInt(formData.get("user_id") as string) : undefined
  const color = (formData.get("color") as string) || ""
  const size = (formData.get("size") as string) || ""
  const suitableFor = (formData.get("suitable_for") as string) || ""
  const attributesRaw = formData.get("attributes") as string
  const attributes = attributesRaw ? JSON.parse(attributesRaw) : []
  const link = serializeProductLinks(parseProductLinksFromFormData(formData))
  const amazonStatusRaw = formData.get("amazon_status")
  const flipkartStatusRaw = formData.get("flipkart_status")
  const meeshoStatusRaw = formData.get("meesho_status")
  const ownEcomStatusRaw = formData.get("own_ecom_status")
  const variantsRaw = formData.get("variants") as string
  const productVariants = variantsRaw ? JSON.parse(variantsRaw) : []
  const isBatchManagedRaw = formData.get("is_batch_managed")

  if (!id || !name) {
    return { success: false, message: "ID and name are required" }
  }

  const normalizedNewImages =
    imageFiles.length > 0 ? imageFiles.slice(0, 4) : imageFile && imageFile.size > 0 ? [imageFile] : []
  for (const image of normalizedNewImages) {
    if (image.size > MAX_IMAGE_SIZE_BYTES) {
      return { success: false, message: `Image "${image.name}" exceeds 10MB limit` }
    }
  }
  if (videoFile && videoFile.size > MAX_VIDEO_SIZE_BYTES) {
    return { success: false, message: "Video exceeds 50MB limit" }
  }
  const totalMediaSize =
    normalizedNewImages.reduce((total, image) => total + image.size, 0) + (videoFile?.size || 0)
  if (totalMediaSize > MAX_TOTAL_MEDIA_PAYLOAD_BYTES) {
    return { success: false, message: "Total media payload exceeds 95MB limit" }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    // Get current product to get the userId if not provided
    const currentProduct = await sql`SELECT * FROM products WHERE id = ${id}`

    if (currentProduct.length === 0) {
      return { success: false, message: "Product not found" }
    }

    const productUserId = userId || currentProduct[0].created_by
    const currentVideoUrl = currentProduct[0].video_url || null
    let currentImageUrls: string[] = []
    if (Array.isArray(currentProduct[0].image_urls)) {
      currentImageUrls = currentProduct[0].image_urls.filter(
        (url: unknown) => typeof url === "string" && url.trim().length > 0,
      ) as string[]
    } else if (typeof currentProduct[0].image_urls === "string" && currentProduct[0].image_urls.trim()) {
      try {
        const parsed = JSON.parse(currentProduct[0].image_urls)
        if (Array.isArray(parsed)) {
          currentImageUrls = parsed.filter((url) => typeof url === "string" && url.trim().length > 0)
        }
      } catch {
        currentImageUrls = []
      }
    }
    if (currentImageUrls.length === 0 && currentProduct[0].image_url) {
      currentImageUrls = [currentProduct[0].image_url]
    }

    // Check for duplicates within user's products before proceeding
    const duplicateCheck = await checkProductDuplicates(name, barcode, productUserId, id)
    if (duplicateCheck.isDuplicate) {
      return {
        success: false,
        message: duplicateCheck.message,
        field: duplicateCheck.field,
      }
    }

    const amazonStatus = formData.has("amazon_status")
      ? normalizePlatformStatus(amazonStatusRaw)
      : normalizePlatformStatus(currentProduct[0].amazon_status)
    const flipkartStatus = formData.has("flipkart_status")
      ? normalizePlatformStatus(flipkartStatusRaw)
      : normalizePlatformStatus(currentProduct[0].flipkart_status)
    const meeshoStatus = formData.has("meesho_status")
      ? normalizePlatformStatus(meeshoStatusRaw)
      : normalizePlatformStatus(currentProduct[0].meesho_status)
    let ownEcomStatus = formData.has("own_ecom_status")
      ? normalizePlatformStatus(ownEcomStatusRaw)
      : normalizePlatformStatus(currentProduct[0].own_ecom_status)
    const trending = formData.has("trending")
      ? String(formData.get("trending") || "false") === "true"
      : Boolean(currentProduct[0].trending)

    // Business rule: automatically list on e-commerce if trending changes from false -> true
    if (trending && !currentProduct[0].trending) {
      ownEcomStatus = "active"
    }

    let parsedExistingImageUrls: string[] = []
    try {
      if (existingImageUrlsRaw) {
        const parsed = JSON.parse(existingImageUrlsRaw)
        if (Array.isArray(parsed)) {
          parsedExistingImageUrls = parsed.filter((url) => typeof url === "string" && url.trim().length > 0)
        }
      }
    } catch {
      parsedExistingImageUrls = []
    }

    if (!hasExistingImageUrlsInput && parsedExistingImageUrls.length === 0) {
      if (Array.isArray(currentProduct[0].image_urls)) {
        parsedExistingImageUrls = currentProduct[0].image_urls.filter((url: unknown) => typeof url === "string") as string[]
      } else if (typeof currentProduct[0].image_urls === "string" && currentProduct[0].image_urls.trim()) {
        try {
          const parsed = JSON.parse(currentProduct[0].image_urls)
          if (Array.isArray(parsed)) {
            parsedExistingImageUrls = parsed.filter((url) => typeof url === "string" && url.trim().length > 0)
          }
        } catch {
          parsedExistingImageUrls = []
        }
      }
      if (parsedExistingImageUrls.length === 0 && currentProduct[0].image_url) {
        parsedExistingImageUrls = [currentProduct[0].image_url]
      }
    }

    let uploadedImageUrls: string[] = []
    if (uploadedImageUrlsRaw) {
      try {
        const parsed = JSON.parse(uploadedImageUrlsRaw)
        if (Array.isArray(parsed)) {
          uploadedImageUrls = parsed
            .filter((url) => typeof url === "string" && url.trim().length > 0)
            .slice(0, 4)
        }
      } catch {
        uploadedImageUrls = []
      }
    }

    // Fallback: upload from server if client URLs are not provided.
    if (uploadedImageUrls.length === 0 && normalizedNewImages.length > 0) {
      try {
        for (const img of normalizedNewImages) {
          const uploaded = await uploadProductImage(img, name)
          if (uploaded) uploadedImageUrls.push(uploaded)
        }
      } catch (error) {
        console.error("Image upload error during update:", error)
        return {
          success: false,
          message: error instanceof Error ? error.message : "Failed to upload product image(s)",
        }
      }
    }

    const finalImageUrls = [...parsedExistingImageUrls, ...uploadedImageUrls].slice(0, 4)
    let imageUrl = finalImageUrls[0] || null

    let videoUrl: string | null = currentProduct[0].video_url || null
    if (removeVideo) {
      videoUrl = null
    }
    if (uploadedVideoUrlRaw && uploadedVideoUrlRaw.trim()) {
      videoUrl = uploadedVideoUrlRaw.trim()
    } else if (videoFile && videoFile.size > 0) {
      try {
        const uploadedVideo = await uploadProductVideo(videoFile, name)
        if (uploadedVideo) {
          videoUrl = uploadedVideo
        }
      } catch (error) {
        console.error("Video upload error during update:", error)
        return {
          success: false,
          message: error instanceof Error ? error.message : "Failed to upload product video",
        }
      }
    }

    const stockDeviceId = userId || currentProduct[0].created_by
    const hasMediaItemsInput = formData.has("media_items")
    const updateMediaItemsRaw = (formData.get("media_items") as string) || ""
    let resolvedMediaItems: ProductMediaItem[] = []
    if (hasMediaItemsInput) {
      resolvedMediaItems = sanitizeMediaItems(updateMediaItemsRaw)
      const legacy = syncLegacyMediaFields(resolvedMediaItems)
      imageUrl = legacy.image_url
      finalImageUrls.splice(0, finalImageUrls.length, ...legacy.image_urls)
      videoUrl = legacy.video_url
    } else {
      resolvedMediaItems = [
        ...finalImageUrls.map((url: string) => ({ url, type: "image" as const, priority: 1 as const })),
        ...(videoUrl ? [{ url: videoUrl, type: "video" as const, priority: 1 as const }] : []),
      ]
    }

    const defaultVar = productVariants[0]
    const resolvedCost = defaultVar ? (Number(defaultVar.wholesale_price ?? defaultVar.cost_price ?? defaultVar.costPrice) || 0) : wholesalePrice
    const resolvedMsp = defaultVar ? (Number(defaultVar.msp ?? defaultVar.price ?? defaultVar.mspPrice) || 0) : msp
    const resolvedMrp = defaultVar ? (Number(defaultVar.mrp) || 0) : mrp
    const resolvedPrice = !Number.isNaN(price) && price > 0 ? price : (resolvedMsp > 0 ? resolvedMsp : resolvedMrp)

    // Update the product with all new fields
    let result

    if (userId) {
      result = await sql`
        UPDATE products
        SET 
          name = ${name}, 
          company_name = ${companyName || ""},
          category = ${category || ""},
          category_id = ${categoryId},
          description = ${description}, 
          price = ${resolvedPrice},
          wholesale_price = ${resolvedCost},
          msp = ${resolvedMsp},
          mrp = ${resolvedMrp},
          image_url = ${imageUrl},
          image_urls = ${JSON.stringify(finalImageUrls)}::text::jsonb,
          video_url = ${videoUrl},
          media_items = ${JSON.stringify(resolvedMediaItems)}::text::jsonb,
          suitable_for = ${suitableFor},
          attributes = ${JSON.stringify(attributes)},
          link = ${link},
          amazon_status = ${amazonStatus},
          flipkart_status = ${flipkartStatus},
          meesho_status = ${meeshoStatus},
          own_ecom_status = ${ownEcomStatus},
          trending = ${trending}
        WHERE id = ${id}
        AND created_by IN (
          SELECT d2.id
          FROM devices d1
          JOIN devices d2 ON d2.company_id = d1.company_id
          WHERE d1.id = ${userId}
        )
        RETURNING *
      `
    } else {
      result = await sql`
        UPDATE products
        SET 
          name = ${name}, 
          company_name = ${companyName || ""},
          category = ${category || ""},
          category_id = ${categoryId},
          description = ${description}, 
          price = ${resolvedPrice},
          wholesale_price = ${resolvedCost},
          msp = ${resolvedMsp},
          mrp = ${resolvedMrp},
          image_url = ${imageUrl},
          image_urls = ${JSON.stringify(finalImageUrls)}::text::jsonb,
          video_url = ${videoUrl},
          media_items = ${JSON.stringify(resolvedMediaItems)}::text::jsonb,
          suitable_for = ${suitableFor},
          attributes = ${JSON.stringify(attributes)},
          link = ${link},
          amazon_status = ${amazonStatus},
          flipkart_status = ${flipkartStatus},
          meesho_status = ${meeshoStatus},
          own_ecom_status = ${ownEcomStatus},
          trending = ${trending}
        WHERE id = ${id}
        RETURNING *
      `
    }

    if (result.length > 0) {
      // Clean up removed variants (delete or soft-delete them)
      try {
        const submittedVariantIds = productVariants.map((v: any) => v.id).filter(Boolean)
        if (submittedVariantIds.length > 0) {
          try {
            await sql`
              DELETE FROM product_variants
              WHERE product_id = ${id}
                AND id <> ALL(${submittedVariantIds})
            `
          } catch (delErr) {
            await sql`
              UPDATE product_variants
              SET status = 'inactive', updated_at = NOW()
              WHERE product_id = ${id}
                AND id <> ALL(${submittedVariantIds})
            `
          }
        } else {
          try {
            await sql`
              DELETE FROM product_variants
              WHERE product_id = ${id}
            `
          } catch (delErr) {
            await sql`
              UPDATE product_variants
              SET status = 'inactive', updated_at = NOW()
              WHERE product_id = ${id}
            `
          }
        }
      } catch (cleanupErr) {
        console.error("Error cleaning up removed variants:", cleanupErr)
      }

      if (productVariants.length > 0) {
        for (const variant of productVariants) {
          if (variant.id) {
            await sql`
              UPDATE product_variants SET
                name = ${variant.variant_name || variant.name || ""},
                sku = ${variant.sku || ""},
                barcode = ${variant.barcode || ""},
                cost_price = ${variant.wholesale_price ?? variant.cost_price ?? variant.costPrice ?? 0},
                wholesale_price = ${variant.wholesale_price ?? variant.cost_price ?? variant.costPrice ?? 0},
                price = ${variant.price ?? variant.mspPrice ?? variant.msp ?? 0},
                msp = ${variant.msp ?? variant.mspPrice ?? variant.price ?? 0},
                mrp = ${variant.mrp ?? 0},
                minimum_stock = ${variant.minimum_stock ?? variant.minimumStock ?? 0},
                shelf = ${variant.shelf || ""}
              WHERE id = ${variant.id}
            `
            
            // Adjust stock if it changed
            try {
              const oldStock = await getDeviceVariantStock(variant.id, stockDeviceId)
              const newStock = variant.stock !== undefined && variant.stock !== null ? Math.max(0, Number(variant.stock)) : oldStock
              const delta = newStock - oldStock
              if (delta !== 0) {
                const costPrice = Number(variant.wholesale_price ?? variant.cost_price ?? wholesalePrice ?? 0)
                const sellingPrice = Number(variant.price ?? variant.msp ?? msp ?? price ?? 0)
                await applyProductEditStockDelta(id, variant.id, stockDeviceId, delta, newStock, costPrice, sellingPrice)
              }
            } catch (e) {
              console.error("Failed to adjust stock during product update:", e)
            }
          } else {
            // New variant added during edit
            const insertedVariant = await sql`
              INSERT INTO product_variants (
                product_id, name, sku, barcode, cost_price, wholesale_price,
                price, msp, mrp, minimum_stock, shelf, status
              ) VALUES (
                ${id}, ${variant.variant_name || variant.name || ""}, ${variant.sku || ""}, ${variant.barcode || ""},
                ${variant.wholesale_price ?? variant.cost_price ?? variant.costPrice ?? 0}, ${variant.wholesale_price ?? variant.cost_price ?? variant.costPrice ?? 0}, ${variant.price ?? variant.mspPrice ?? variant.msp ?? 0},
                ${variant.msp ?? variant.mspPrice ?? variant.price ?? 0}, ${variant.mrp ?? 0}, ${variant.minimum_stock ?? variant.minimumStock ?? 0},
                ${variant.shelf || ""}, 'active'
              ) RETURNING *
            `
            const createdVariant = insertedVariant[0]
            
            if (!createdVariant.barcode) {
              const generatedBarcode = await generateProductBarcode(createdVariant.id)
              await sql`UPDATE product_variants SET barcode = ${generatedBarcode} WHERE id = ${createdVariant.id}`
            }

            if (variant.stock && variant.stock > 0) {
              try {
                const initBatchNo = variant.batch_number && variant.batch_number !== "AUTO_GENERATE"
                  ? variant.batch_number
                  : `INIT-${id}-${createdVariant.id}-${Date.now().toString().slice(-4)}`
                
                const initBatch = await sql`
                  INSERT INTO product_batches (
                    product_id, product_variant_id, batch_no, cost_price, selling_price,
                    quantity_purchased, remaining_quantity, status
                  ) VALUES (
                    ${id}, ${createdVariant.id}, ${initBatchNo}, ${createdVariant.cost_price}, ${createdVariant.price},
                    ${variant.stock}, ${variant.stock}, 'active'
                  ) RETURNING id
                `
                const initBatchId = initBatch[0].id

                await sql`
                  INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
                  VALUES (${initBatchId}, ${stockDeviceId}, ${variant.stock}, NOW())
                `

                await sql`
                  INSERT INTO product_stock_history (
                    product_id, product_variant_id, batch_id, quantity, type, reference_type, notes, created_by, device_id
                  ) VALUES (
                    ${id}, ${createdVariant.id}, ${initBatchId}, ${variant.stock}, 'adjustment', 'manual', 'Initial stock from Product Edit', ${stockDeviceId}, ${stockDeviceId}
                  )
                `
              } catch (err) {
                console.error("Failed to create initial batch stock for new variant:", err)
              }
            }
          }
        }
      } else {
        // Handle single product stock adjustment when productVariants array is empty
        try {
          const oldStock = await getDeviceProductStock(id, stockDeviceId)
          const newStock = Number(stock) || 0
          const delta = newStock - oldStock
          if (delta !== 0) {
            const existingVariants = await sql`
              SELECT id FROM product_variants WHERE product_id = ${id} ORDER BY id ASC LIMIT 1
            `
            let variantId = existingVariants.length > 0 ? existingVariants[0].id : null
            if (!variantId) {
              const insertedVariant = await sql`
                INSERT INTO product_variants (
                  product_id, name, sku, barcode, cost_price, wholesale_price,
                  price, msp, mrp, minimum_stock, shelf, status
                ) VALUES (
                  ${id}, ${name}, ${""}, ${barcode || ""},
                  ${wholesalePrice || 0}, ${wholesalePrice || 0}, ${msp || price || 0},
                  ${msp || price || 0}, ${mrp || 0}, 0, ${shelf || ""}, 'active'
                ) RETURNING id
              `
              variantId = insertedVariant[0].id
            }

            await applyProductEditStockDelta(id, variantId, stockDeviceId, delta, newStock, wholesalePrice || 0, msp || price || 0)
          }
        } catch (err) {
          console.error("Failed to adjust single product stock during update:", err)
        }
      }


      // Get the category name
      let categoryName = category
      if (categoryId) {
        const categoryResult = await sql`SELECT name FROM product_categories WHERE id = ${categoryId}`
        if (categoryResult.length > 0) {
          categoryName = categoryResult[0].name
        }
      }

      const updatedProduct = result[0]
      updatedProduct.stock = stock
      updatedProduct.category = categoryName

      const removedImageUrls = currentImageUrls.filter((oldUrl) => !finalImageUrls.includes(oldUrl))
      const removedMediaUrls = [...removedImageUrls]
      if (currentVideoUrl && currentVideoUrl !== videoUrl) {
        removedMediaUrls.push(currentVideoUrl)
      }
      if (removedMediaUrls.length > 0) {
        await deleteProductMediaUrls(removedMediaUrls)
      }

      // Fetch the updated variants and their current stock to attach them to the returned object
      try {
        const fetchStockDeviceId = userId || 0
        const updatedVariants = await sql`
          SELECT
            pv.id,
            pv.product_id,
            pv.name,
            pv.name AS variant_name,
            pv.sku,
            pv.barcode,
            pv.cost_price,
            pv.wholesale_price,
            pv.price,
            pv.msp,
            pv.mrp,
            pv.shelf,
            pv.minimum_stock,
            pv.status,
            COALESCE((
              SELECT SUM(pbds.stock)
              FROM product_batch_device_stock pbds
              JOIN product_batches pb ON pb.id = pbds.batch_id
              WHERE pb.product_variant_id = pv.id AND pbds.device_id = ${fetchStockDeviceId}
            ), 0) AS stock
          FROM product_variants pv
          WHERE pv.product_id = ${id} AND pv.status = 'active'
          ORDER BY pv.id ASC
        `
        
        updatedProduct.variants = updatedVariants.map((v: any) => ({
          ...v,
          stock: Number(v.stock)
        }))
        updatedProduct.has_variants = updatedProduct.variants.length > 0
        
        if (updatedProduct.has_variants) {
          const defaultVariant = updatedProduct.variants[0]
          updatedProduct.stock = updatedProduct.variants.reduce((acc: number, v: any) => acc + (v.stock || 0), 0)
          updatedProduct.msp = defaultVariant.msp ?? defaultVariant.price ?? updatedProduct.price ?? 0
          updatedProduct.wholesale_price = defaultVariant.wholesale_price ?? updatedProduct.wholesale_price ?? 0
          updatedProduct.cost_price = defaultVariant.cost_price ?? updatedProduct.wholesale_price ?? 0
          updatedProduct.mrp = defaultVariant.mrp ?? 0
          updatedProduct.variant_id = defaultVariant.id
          updatedProduct.barcode = defaultVariant.barcode ?? null
        }
      } catch (err) {
        console.error("Failed to fetch updated variants for product:", err)
        updatedProduct.variants = []
        updatedProduct.has_variants = false
      }

      revalidatePath("/dashboard/products")
      revalidatePath("/dashboard/inventory")
      revalidatePath("/dashboard/sales")
      revalidatePath("/dashboard/purchases")

      return { success: true, message: "Product updated successfully", data: updatedProduct }
    }

    return { success: false, message: "Failed to update product" }
  } catch (error) {
    console.error("Update product error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

// Update the deleteProduct function to check for active sales
class ProductDeleteBlocked extends Error {
  constructor(
    public code: "NOT_FOUND" | "HAS_HISTORY" | "HAS_STOCK",
    message: string,
    public blockers: Record<string, number> = {},
  ) {
    super(message)
  }
}

/**
 * Hard-deletes a product only when it has no business footprint at all.
 * Products with transaction history or stock are never deleted (their master data is needed by
 * historical sales, purchases, returns, transfers, reports and CRM/ecommerce references), and
 * cancelled sales still count as history. Runs as one SERIALIZABLE transaction so a concurrent
 * transaction that starts using the product cannot slip in between the checks and the delete.
 */
export async function deleteProduct(id: number) {
  if (!id) {
    return { success: false, message: "Product ID is required" }
  }

  resetConnectionState()

  try {
    const actor = await getServerActor()
    if (!actor) return { success: false, message: "Not authorized to delete products" }
    if (actor.kind === "staff") {
      const role = (actor.role || "").trim().toLowerCase()
      if (role !== "purchase_manager" && role !== "logistics") {
        return { success: false, message: "Only administrators can delete products" }
      }
    }

    const outcome = await sql.begin("isolation level serializable", async (tx: any) => {
      // 1. Ownership: the product must belong to the actor's company (platform admins may act on any)
      const owned =
        actor.kind === "platform_admin"
          ? await tx`SELECT id FROM products WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`
          : await tx`
              SELECT p.id FROM products p
              WHERE p.id = ${id}
                AND p.deleted_at IS NULL
                AND p.created_by IN (
                  SELECT d2.id FROM devices d1 JOIN devices d2 ON d2.company_id = d1.company_id WHERE d1.id = ${actor.deviceId}
                )
              FOR UPDATE OF p
            `
      if (owned.length === 0) throw new ProductDeleteBlocked("NOT_FOUND", "Product not found")

      // 2. Every place that references this product (most have no FK, so a delete would orphan them)
      const [dep] = await tx`
        WITH v AS (SELECT id FROM product_variants WHERE product_id = ${id}),
             b AS (SELECT id FROM product_batches WHERE product_id = ${id} OR product_variant_id IN (SELECT id FROM v))
        SELECT
          (SELECT COUNT(DISTINCT sale_id) + COUNT(*) FILTER (WHERE sale_id IS NULL) FROM sale_items WHERE product_id = ${id})::int AS sales,
          (SELECT COUNT(DISTINCT purchase_id) + COUNT(*) FILTER (WHERE purchase_id IS NULL) FROM purchase_items WHERE product_id = ${id})::int AS purchases,
          (SELECT COUNT(DISTINCT purchase_return_id) + COUNT(*) FILTER (WHERE purchase_return_id IS NULL) FROM purchase_return_items WHERE product_id = ${id})::int AS purchase_returns,
          (SELECT COUNT(DISTINCT sale_return_id) + COUNT(*) FILTER (WHERE sale_return_id IS NULL) FROM sale_return_items WHERE product_id = ${id})::int AS sale_returns,
          (SELECT COUNT(DISTINCT transfer_id) + COUNT(*) FILTER (WHERE transfer_id IS NULL) FROM stock_transfer_items WHERE product_id = ${id})::int AS transfers,
          (SELECT COUNT(DISTINCT replacement_shipment_id) + COUNT(*) FILTER (WHERE replacement_shipment_id IS NULL) FROM replacement_shipment_items WHERE product_id = ${id})::int AS replacements,
          (SELECT COUNT(*) FROM return_request_items WHERE product_id = ${id})::int AS return_requests,
          (SELECT COUNT(*) FROM crm_lead_products WHERE product_id = ${id})::int AS crm_leads,
          (SELECT COUNT(*) FROM product_reviews WHERE product_id = ${id})::int AS reviews,
          (SELECT COUNT(*) FROM wishlists WHERE product_id = ${id})::int AS wishlists,
          (SELECT COUNT(DISTINCT order_id) + COUNT(*) FILTER (WHERE order_id IS NULL) FROM order_items WHERE menu_item_id = ${id} OR variant_id IN (SELECT id FROM v))::int AS ecommerce_orders,
          (SELECT COUNT(*) FROM sale_batch_allocations WHERE batch_id IN (SELECT id FROM b))::int AS batch_allocations,
          (SELECT COUNT(*) FROM product_stock_history WHERE product_id = ${id} AND COALESCE(quantity, 0) <> 0)::int AS stock_movements,
          (SELECT COUNT(*) FROM (SELECT device_id FROM product_device_stock WHERE product_id = ${id} GROUP BY device_id HAVING COALESCE(SUM(stock), 0) > 0) s)::int AS legacy_stock_rows,
          (SELECT COUNT(*) FROM (SELECT device_id FROM product_batch_device_stock WHERE batch_id IN (SELECT id FROM b) GROUP BY device_id HAVING COALESCE(SUM(stock), 0) > 0) s)::int AS batch_stock_rows
      `
      const stockRows = Number(dep.legacy_stock_rows) + Number(dep.batch_stock_rows)
      const historyKeys = [
        "sales", "purchases", "purchase_returns", "sale_returns", "transfers", "replacements",
        "return_requests", "crm_leads", "reviews", "wishlists", "ecommerce_orders", "batch_allocations", "stock_movements",
      ]
      const blockers: Record<string, number> = {}
      for (const key of historyKeys) if (Number(dep[key]) > 0) blockers[key] = Number(dep[key])

      if (stockRows > 0) {
        throw new ProductDeleteBlocked(
          "HAS_STOCK",
          "Product cannot be deleted while stock exists. Adjust or transfer the stock first.",
          { stock: stockRows },
        )
      }

      if (Object.keys(blockers).length > 0) {
        await tx`
          UPDATE products
          SET deleted_at = NOW(), own_ecom_status = 'inactive'
          WHERE id = ${id}
        `
        return { softDeleted: true }
      }

      // 3. Nothing depends on it: remove its own master data (all zero-stock / zero-movement rows)
      await tx`DELETE FROM product_share_links WHERE product_id = ${id}`
      await tx`DELETE FROM product_stock_history WHERE product_id = ${id}`
      await tx`
        DELETE FROM product_batch_device_stock WHERE batch_id IN (
          SELECT id FROM product_batches
          WHERE product_id = ${id} OR product_variant_id IN (SELECT id FROM product_variants WHERE product_id = ${id})
        )
      `
      await tx`
        DELETE FROM product_batches
        WHERE product_id = ${id} OR product_variant_id IN (SELECT id FROM product_variants WHERE product_id = ${id})
      `
      await tx`DELETE FROM product_device_stock WHERE product_id = ${id}`
      await tx`DELETE FROM product_variants WHERE product_id = ${id}`
      await tx`DELETE FROM products WHERE id = ${id}`
      return { softDeleted: false }
    })

    return {
      success: true,
      softDeleted: outcome.softDeleted,
      message: outcome.softDeleted
        ? "Product archived successfully (historical records preserved)"
        : "Product deleted successfully",
    }
  } catch (error: any) {
    if (error instanceof ProductDeleteBlocked) {
      return { success: false, code: error.code, message: error.message, blockers: error.blockers }
    }
    if (error?.code === "40001") {
      return { success: false, message: "The product was being used by another transaction. Please try again." }
    }
    console.error("Delete product error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

export async function updateProductPlatformStatus(
  productId: number,
  platform: PlatformKey,
  status: PlatformStatus,
  userId?: number,
) {
  if (!productId) {
    return { success: false, message: "Product ID is required" }
  }

  if (!PLATFORM_KEYS.includes(platform)) {
    return { success: false, message: "Invalid platform" }
  }

  const normalizedStatus = normalizePlatformStatus(status)

  resetConnectionState()

  try {
    const columnName =
      platform === "amazon"
        ? "amazon_status"
        : platform === "flipkart"
          ? "flipkart_status"
          : platform === "meesho"
            ? "meesho_status"
            : "own_ecom_status"

    let result
    const actor = await getServerActor()
    if (actor && actor.kind === "staff") {
      const role = actor.role?.trim().toLowerCase()
      if (role && !ECOM_TRENDING_ALLOWED_ROLES.includes(role as any)) {
        return {
          success: false,
          message: "Unauthorized: Your role does not have permission to manage e-commerce platform status.",
        }
      }
    }

    const companyDeviceIds: number[] = userId ? await getCachedCompanyDeviceIds(userId) : []

    if (userId) {
      result =
        await sql`
          SELECT *
          FROM products
          WHERE id = ${productId}
          AND (
            created_by = ANY(${companyDeviceIds})
            OR created_by = ${userId}
            OR created_by IS NULL
          )
        `
    } else {
      result = await sql`SELECT * FROM products WHERE id = ${productId}`
    }

    if (!result.length) {
      return { success: false, message: "Product not found" }
    }

    if (columnName === "amazon_status") {
      result = await sql`UPDATE products SET amazon_status = ${normalizedStatus}, updated_at = NOW() WHERE id = ${productId} RETURNING *`
    } else if (columnName === "flipkart_status") {
      result = await sql`UPDATE products SET flipkart_status = ${normalizedStatus}, updated_at = NOW() WHERE id = ${productId} RETURNING *`
    } else if (columnName === "meesho_status") {
      result = await sql`UPDATE products SET meesho_status = ${normalizedStatus}, updated_at = NOW() WHERE id = ${productId} RETURNING *`
    } else {
      result = await sql`UPDATE products SET own_ecom_status = ${normalizedStatus}, updated_at = NOW() WHERE id = ${productId} RETURNING *`
    }

    if (!result.length) {
      return { success: false, message: "Failed to update platform status" }
    }

    return { success: true, data: result[0], message: "Platform status updated" }
  } catch (error) {
    console.error("Update platform status error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

  export async function updateProductTrendingStatus(
  productId: number,
  trending: boolean,
  userId?: number,
) {
  if (!productId) {
    return { success: false, message: "Product ID is required" }
  }

  resetConnectionState()

  try {
    let result
    const actor = await getServerActor()
    if (actor && actor.kind === "staff") {
      const role = actor.role?.trim().toLowerCase()
      if (role && !ECOM_TRENDING_ALLOWED_ROLES.includes(role as any)) {
        return {
          success: false,
          message: "Unauthorized: Your role does not have permission to manage trending products.",
        }
      }
    }

    const companyDeviceIds: number[] = userId ? await getCachedCompanyDeviceIds(userId) : []

    if (userId) {
      result =
        await sql`
          SELECT *
          FROM products
          WHERE id = ${productId}
          AND (
            created_by = ANY(${companyDeviceIds})
            OR created_by = ${userId}
            OR created_by IS NULL
          )
        `
    } else {
      result = await sql`SELECT * FROM products WHERE id = ${productId}`
    }

    if (!result.length) {
      return { success: false, message: "Product not found or unauthorized" }
    }

    if (trending && !result[0].trending) {
      result = await sql`UPDATE products SET trending = ${trending}, own_ecom_status = 'active', updated_at = NOW() WHERE id = ${productId} RETURNING *`
    } else {
      result = await sql`UPDATE products SET trending = ${trending}, updated_at = NOW() WHERE id = ${productId} RETURNING *`
    }

    if (!result.length) {
      return { success: false, message: "Failed to update trending status" }
    }

    return { 
      success: true, 
      data: result[0],
      message: trending ? "Product marked as trending" : "Product removed from trending",
    }
  } catch (error) {
    console.error("Update trending status error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

// Add getProductStockHistory function
export async function getProductStockHistory(productId: number, limit?: number) {
  if (!productId) {
    return { success: false, message: "Product ID is required", data: [], hasMore: false }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    // Get stock history from the dedicated table
    try {
      const safeLimit = typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : undefined
      if (safeLimit) {
        const historyWithExtra = await sql`
          SELECT 
            h.id, 
            h.product_id, 
            h.quantity, 
            h.type, 
            h.reference_id, 
            h.reference_type, 
            h.notes, 
            h.device_id,
            COALESCE(d.name, 'Unknown Device') AS device_name,
            h.created_at as date
          FROM product_stock_history h
          LEFT JOIN devices d ON d.id = h.device_id
          WHERE h.product_id = ${productId}
          ORDER BY h.created_at DESC
          LIMIT ${safeLimit + 1}
        `
        const hasMore = historyWithExtra.length > safeLimit
        return { success: true, data: historyWithExtra.slice(0, safeLimit), hasMore }
      }

      const history =
        await sql`
          SELECT 
            h.id, 
            h.product_id, 
            h.quantity, 
            h.type, 
            h.reference_id, 
            h.reference_type, 
            h.notes, 
            h.device_id,
            COALESCE(d.name, 'Unknown Device') AS device_name,
            h.created_at as date
          FROM product_stock_history h
          LEFT JOIN devices d ON d.id = h.device_id
          WHERE h.product_id = ${productId}
          ORDER BY h.created_at DESC
        `
      return { success: true, data: history, hasMore: false }
    } catch (error) {
      console.error("Stock history table might not exist:", error)
      return { success: true, data: [], hasMore: false }
    }
  } catch (error) {
    console.error("Get product stock history error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: [],
      hasMore: false,
    }
  }
}

export async function getProductStockByDevice(productId: number, userId: number) {
  if (!productId || !userId) {
    return { success: false, message: "Product ID and User ID are required", data: [] }
  }

  resetConnectionState()

  try {
    const productData = await sql`SELECT has_variants FROM products WHERE id = ${productId}`
    const hasVariants = productData.length > 0 ? productData[0].has_variants : false

    let devices;
    if (hasVariants) {
      devices = await sql`
        SELECT 
          d.id AS device_id, 
          d.name AS device_name,
          pv.name AS variant_name,
          pb.batch_no AS batch_no,
          COALESCE(pbds.stock, 0) AS stock
        FROM devices d
        LEFT JOIN product_batch_device_stock pbds ON pbds.device_id = d.id
        LEFT JOIN product_batches pb ON pb.id = pbds.batch_id
        LEFT JOIN product_variants pv ON pv.id = pb.product_variant_id AND pv.product_id = ${productId}
        WHERE d.company_id = (
          SELECT company_id FROM devices WHERE id = ${userId}
        )
        AND (pbds.stock > 0 OR pbds.stock IS NULL)
        ORDER BY d.name ASC, pv.name ASC, pb.created_at ASC
      `
    } else {
      devices = await sql`
        SELECT 
          d.id AS device_id, 
          d.name AS device_name,
          NULL AS variant_name,
          NULL AS batch_no,
          COALESCE(pds.stock, 0) AS stock
        FROM devices d
        LEFT JOIN product_device_stock pds ON pds.device_id = d.id AND pds.product_id = ${productId}
        WHERE d.company_id = (
          SELECT company_id FROM devices WHERE id = ${userId}
        )
        AND (pds.stock > 0 OR pds.stock IS NULL)
        ORDER BY d.name ASC
      `
    }

    const data = devices.map((row: any) => ({
      device_id: Number(row.device_id),
      device_name: row.device_name,
      variant_name: row.variant_name,
      batch_no: row.batch_no,
      stock: Number(row.stock || 0),
      is_current_device: Number(row.device_id) === Number(userId),
    }))

    return { success: true, data }
  } catch (error) {
    console.error("Get product stock by device error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: [],
    }
  }
}

export async function adjustProductStock(formData: FormData) {
  const productId = Number.parseInt(formData.get("product_id") as string)
  const quantity = Number.parseInt(formData.get("quantity") as string)
  const type = formData.get("type") as string // 'increase' or 'decrease'
  const notes = formData.get("notes") as string
  const userId = Number.parseInt(formData.get("user_id") as string)
  
  const variantIdStr = formData.get("variant_id") as string
  const providedVariantId = variantIdStr ? Number.parseInt(variantIdStr) : null

  if (!productId || isNaN(quantity) || quantity <= 0 || !type) {
    return { success: false, message: "Product ID, valid quantity, and adjustment type are required" }
  }

  const pageAccess = await assertStaffPageAccess(userId, "product")
  if (!pageAccess.allowed) {
    return { success: false, message: pageAccess.message }
  }

  const valueAccess = await assertStaffValueAccess(userId, "stock_count")
  if (!valueAccess.allowed) {
    return { success: false, message: valueAccess.message }
  }

  if (type !== "increase" && type !== "decrease") {
    return { success: false, message: "Type must be 'increase' or 'decrease'" }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    // Get current product
    const product = await sql`SELECT * FROM products WHERE id = ${productId}`

    if (product.length === 0) {
      return { success: false, message: "Product not found" }
    }

    // Resolve variant logic
    const variants = await sql`SELECT id FROM product_variants WHERE product_id = ${productId} ORDER BY id ASC`
    let variantId = null;

    if (providedVariantId) {
      if (!variants.find((v: any) => Number(v.id) === providedVariantId)) {
        return { success: false, message: "Selected variant is invalid for this product" }
      }
      variantId = providedVariantId;
    } else {
      if (product[0].has_variants && variants.length > 1) {
        return { success: false, message: "This product has multiple variants. Please select a specific variant to adjust stock." }
      } else if (variants.length > 0) {
        variantId = variants[0].id;
      } else {
        return { success: false, message: "Product variant configuration is missing. Please configure the product variant before adjusting stock." }
      }
    }

    // Compute current stock from batch ledger ONLY for this variant
    const existingDeviceStock = await sql`
      SELECT COALESCE(SUM(pbds.stock), 0) as stock
      FROM product_batch_device_stock pbds
      JOIN product_batches pb ON pb.id = pbds.batch_id
      WHERE pb.product_variant_id = ${variantId} AND pbds.device_id = ${userId}
    `
    const currentStock = Number(existingDeviceStock[0]?.stock || 0)

    // Calculate new stock
    let newStock
    if (type === "increase") {
      newStock = currentStock + quantity
    } else {
      newStock = currentStock - quantity

      // Check if we have enough stock
      if (newStock < 0) {
        return { success: false, message: "Insufficient stock for adjustment on the selected variant" }
      }
    }

    await sql.begin(async (tx: any) => {
      let affectedBatchId: number | null = null

      if (type === "increase") {
        // Resolve cost price and selling price for this product / variant
        const variantRows = await tx`
          SELECT cost_price, wholesale_price, price, msp, mrp
          FROM product_variants
          WHERE id = ${variantId}
        `
        const variantRow = variantRows[0] || {}

        // Fetch latest active batch with cost_price > 0 for this variant
        const latestBatches = await tx`
          SELECT cost_price, selling_price
          FROM product_batches
          WHERE product_variant_id = ${variantId} AND cost_price > 0
          ORDER BY created_at DESC
          LIMIT 1
        `
        const latestBatch = latestBatches[0]

        const costPrice = Number(
          latestBatch?.cost_price ??
          variantRow.cost_price ??
          variantRow.wholesale_price ??
          product[0].wholesale_price ??
          0
        )
        const sellingPrice = Number(
          latestBatch?.selling_price ??
          variantRow.price ??
          variantRow.msp ??
          product[0].price ??
          0
        )

        const adjBatchNo = `ADJ-${productId}-${Date.now().toString().slice(-6)}`
        const adjBatch = await tx`
          INSERT INTO product_batches (
            product_id, product_variant_id, batch_no, cost_price, selling_price,
            quantity_purchased, remaining_quantity, status
          ) VALUES (
            ${productId}, ${variantId}, ${adjBatchNo}, ${costPrice}, ${sellingPrice},
            ${quantity}, ${quantity}, 'active'
          ) RETURNING id
        `
        const adjBatchId = adjBatch[0].id
        affectedBatchId = adjBatchId

        await tx`
          INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
          VALUES (${adjBatchId}, ${userId}, ${quantity}, NOW())
          ON CONFLICT (batch_id, device_id)
          DO UPDATE SET stock = product_batch_device_stock.stock + ${quantity}, updated_at = NOW()
        `
      } else {
        // FIFO deduction across batches for THIS variant only
        const availableBatches = await tx`
          SELECT pbds.batch_id, pbds.stock
          FROM product_batch_device_stock pbds
          JOIN product_batches pb ON pb.id = pbds.batch_id
          WHERE pb.product_variant_id = ${variantId} AND pbds.device_id = ${userId} AND pbds.stock > 0
          ORDER BY pb.manufacture_date ASC NULLS LAST, pb.created_at ASC
        `
        let remaining = quantity
        for (const batch of availableBatches) {
          if (remaining <= 0) break
          if (!affectedBatchId) affectedBatchId = batch.batch_id
          const take = Math.min(remaining, Number(batch.stock))
          const nextStock = Number(batch.stock) - take
          await tx`
            UPDATE product_batch_device_stock
            SET stock = ${nextStock}, updated_at = NOW()
            WHERE batch_id = ${batch.batch_id} AND device_id = ${userId}
          `
          remaining -= take
        }
      }

      // Add stock history record with proper signed quantity (- for decrease, + for increase)
      const historyQuantity = type === "decrease" ? -Math.abs(quantity) : Math.abs(quantity)
      const defaultNotes = type === "increase" ? "Manual stock adjustment (Increase)" : "Manual stock adjustment (Decrease)"
      const historyNotes = notes?.trim() ? notes.trim() : defaultNotes

      try {
        await tx`
          INSERT INTO product_stock_history (
            product_id, product_variant_id, batch_id, quantity, type, reference_type, notes, created_by, device_id
          ) VALUES (
            ${productId}, ${variantId}, ${affectedBatchId}, ${historyQuantity}, 'adjustment', 'manual', ${historyNotes}, ${userId}, ${userId}
          )
        `
      } catch (error) {
        console.error("Stock history insert with batch_id error, falling back:", error)
        try {
          await tx`
            INSERT INTO product_stock_history (
              product_id, product_variant_id, quantity, type, reference_type, notes, created_by, device_id
            ) VALUES (
              ${productId}, ${variantId}, ${historyQuantity}, 'adjustment', 'manual', ${historyNotes}, ${userId}, ${userId}
            )
          `
        } catch (fbError) {
          console.error("Stock history table might not exist:", fbError)
        }
      }
    })

    // Recalculate TOTAL product stock for UI consistency
    const totalProductStockQuery = await sql`
      SELECT COALESCE(SUM(pbds.stock), 0) as stock
      FROM product_batch_device_stock pbds
      JOIN product_batches pb ON pb.id = pbds.batch_id
      JOIN product_variants pv ON pv.id = pb.product_variant_id
      WHERE pv.product_id = ${productId} AND pbds.device_id = ${userId}
    `
    const updatedProduct = { ...product[0], stock: Number(totalProductStockQuery[0]?.stock || 0) }

    return {
      success: true,
      message: `Stock ${type === "increase" ? "increased" : "decreased"} successfully`,
      data: updatedProduct,
    }
  } catch (error) {
    console.error("Adjust product stock error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: null,
    }
  }
}

// Add this function to the existing file
export async function getProductByBarcode(barcode: string, userId?: number) {

  if (!barcode) {
    return { success: false, message: "Barcode is required", data: null }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    const result = userId
      ? await sql`
          SELECT 
            p.*,
            c.name as category_name
          FROM products p
          LEFT JOIN product_categories c ON p.category_id = c.id
          WHERE p.deleted_at IS NULL AND p.barcode = ${barcode}
          AND p.created_by IN (
            SELECT d2.id
            FROM devices d1
            JOIN devices d2 ON d2.company_id = d1.company_id
            WHERE d1.id = ${userId}
          )
        `
      : await sql`
          SELECT 
            p.*,
            c.name as category_name
          FROM products p
          LEFT JOIN product_categories c ON p.category_id = c.id
          WHERE p.deleted_at IS NULL AND p.barcode = ${barcode}
        `

    if (result.length === 0) {
      return { success: false, message: "Product not found", data: null }
    }

    const variantsResult = await sql`
      SELECT * FROM product_variants 
      WHERE product_id = ${result[0].id} 
      ORDER BY id ASC
    `
    const defaultVariant = variantsResult[0] || null
    const costPriceVal = defaultVariant ? (Number(defaultVariant.cost_price ?? defaultVariant.wholesale_price) || 0) : (Number(result[0].wholesale_price) || 0)
    const explicitMrp = Number(defaultVariant?.mrp || result[0].mrp || 0)
    const fallbackPrice = Number(result[0].price || defaultVariant?.price || 0)
    const finalMrp = explicitMrp > 0 ? explicitMrp : fallbackPrice
    const explicitMsp = Number(defaultVariant?.msp || result[0].msp || 0)
    const finalMsp = explicitMsp

    let resolvedStock = 0
    if (userId) {
      resolvedStock = await getDeviceProductStock(result[0].id, userId)
    }

    // Include category from either category_id or legacy category field
    const product = {
      ...result[0],
      variants: variantsResult,
      cost_price: costPriceVal,
      wholesale_price: costPriceVal,
      msp: finalMsp,
      mrp: finalMrp,
      price: finalMrp > 0 ? finalMrp : (finalMsp > 0 ? finalMsp : 0),
      stock: resolvedStock,
      category: result[0].category_name || result[0].category || "",
    }

    const staff = userId ? await resolveStaffSessionContext(userId) : null
    return { success: true, data: filterProductForStaff(product, staff) }
  } catch (error) {
    console.error("Get product by barcode error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: null,
    }
  }
}

export async function getUserProducts(userId: number) {

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    const products = await sql`
      SELECT 
        p.*,
        c.name as category_name
      FROM products p
      LEFT JOIN product_categories c ON p.category_id = c.id
      WHERE p.deleted_at IS NULL AND p.created_by IN (
        SELECT d2.id
        FROM devices d1
        JOIN devices d2 ON d2.company_id = d1.company_id
        WHERE d1.id = ${userId}
      )
      ORDER BY p.name ASC
    `

    const deviceStocks = await sql`
      SELECT 
        p.id AS product_id,
        (
          COALESCE((
            SELECT SUM(pbds.stock)
            FROM product_batch_device_stock pbds
            JOIN product_batches pb ON pb.id = pbds.batch_id
            JOIN product_variants pv ON pv.id = pb.product_variant_id
            WHERE pv.product_id = p.id AND pbds.device_id = ${userId}
          ), 0)
          +
          COALESCE((
            SELECT SUM(pds.stock)
            FROM product_device_stock pds
            WHERE pds.product_id = p.id AND pds.device_id = ${userId}
          ), 0)
        ) AS stock
      FROM products p
      WHERE p.deleted_at IS NULL AND p.created_by IN (
        SELECT d2.id
        FROM devices d1
        JOIN devices d2 ON d2.company_id = d1.company_id
        WHERE d1.id = ${userId}
      )
    `
    const stockMap = new Map<number, number>(deviceStocks.map((row: any) => [Number(row.product_id), Number(row.stock)]))


    // Map the results to include category and device-specific stock
    const mappedProducts = products.map((product: any) => ({
      ...product,
      price: Number(product.mrp || product.price || product.msp || 0),
      stock: resolveDeviceStock(product, stockMap),
      category: product.category_name || product.category || "",
    }))

    // Sort products primarily by stock availability (stock > 0 first, sorted DESC by stock, 0-stock at the bottom)
    mappedProducts.sort((a: any, b: any) => compareProductsByStockPriority(a, b))

    return { success: true, data: await filterProductsForStaff(mappedProducts, userId) }
  } catch (error) {
    console.error("Get user products error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: [],
    }
  }
}

export async function hideTrendingProducts(productIds: number[], userId: number) {
  if (!productIds || productIds.length === 0) return { success: false, message: "No products selected" }
  if (!userId) return { success: false, message: "User ID is required" }

  resetConnectionState()
  try {
    const actor = await getServerActor()
    if (actor && actor.kind === "staff") {
      const role = actor.role?.trim().toLowerCase()
      if (role && !ECOM_TRENDING_ALLOWED_ROLES.includes(role as any)) {
        return {
          success: false,
          message: "Unauthorized: Your role does not have permission to manage trending products.",
        }
      }
    }

    const companyDeviceIds: number[] = userId ? await getCachedCompanyDeviceIds(userId) : []

    const result = await sql`
      UPDATE products 
      SET trending = false 
      WHERE id = ANY(${productIds as any})
      AND (
        created_by = ANY(${companyDeviceIds})
        OR created_by = ${userId}
        OR created_by IS NULL
      )
      RETURNING id
    `
    return { success: true, count: result.length, message: `${result.length} products removed from Trending.` }
  } catch (error: any) {
    console.error("Bulk hide trending products error:", error)
    return { 
      success: false, 
      message: `Database error: ${getLastError()?.message || error.message || "Unknown error"}. Please try again.` 
    }
  }
}



