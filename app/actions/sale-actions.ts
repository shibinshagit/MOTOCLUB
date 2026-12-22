"use server"

import { addDays, parseISO, format } from "date-fns"
import { sql, getLastError, resetConnectionState, executeWithRetry } from "@/lib/db"
import { revalidatePath, unstable_noStore as noStore } from "next/cache"
import { recordSaleTransaction, recordSaleAdjustment, deleteSaleTransaction, syncSaleShippingTransactions, recordPurchaseTransaction } from "./simplified-accounting"
import { filterSalesForStaff } from "@/lib/staff-restrictions-server"
import { normalizeSaleShippingInput } from "@/lib/sale-shipping"
import { getStaffSession } from "@/lib/staff-session"
import { ensureReturnTablesExist } from "./sale-return-actions"
import { getReplacementShipmentsForSale } from "./replacement-actions"
import { syncCustomerShippingAddress } from "./customer-actions"
import { getAuthoritativeProfitSummary, type AuthoritativeProfitSummary } from "@/lib/profit-calculation"
import { applyStockTransition, getSaleStockLines, applyStockDelta } from "@/lib/sale-stock"
import { allocatePurchaseCosts } from "@/lib/purchase-courier"
import { getDeviceCompanyId } from "@/lib/device-company"
import { syncActiveBatchCost } from "@/lib/inventory-ledger"

function getShippingAmounts(shipping: ReturnType<typeof normalizeSaleShippingInput>) {
  if (shipping.fulfillment_type !== "ship") {
    return { courierPaidExtra: 0, expenseCourier: 0, expensePacking: 0 }
  }

  return {
    courierPaidExtra: Number(shipping.courier_paid_extra) || 0,
    expenseCourier: Number(shipping.expense_courier) || 0,
    expensePacking: Number(shipping.expense_packing) || 0,
  }
}

async function resolveCourierServiceName(
  deviceId: number,
  courierServiceId?: number | null,
  fallbackName?: string | null,
) {
  if (fallbackName?.trim()) return fallbackName.trim()
  if (!courierServiceId || !deviceId) return null

  const rows = await sql`
    SELECT name
    FROM master_data
    WHERE id = ${courierServiceId}
      AND device_id = ${deviceId}
    LIMIT 1
  `

  return rows[0]?.name || null
}

async function resolvePackagingTypeName(
  deviceId: number,
  packagingTypeId?: number | null,
  fallbackName?: string | null,
) {
  if (fallbackName?.trim()) return fallbackName.trim()
  if (!packagingTypeId || !deviceId) return null

  const rows = await sql`
    SELECT name
    FROM master_data
    WHERE id = ${packagingTypeId}
      AND device_id = ${deviceId}
    LIMIT 1
  `

  return rows[0]?.name || null
}

async function buildShippingFieldsForSave(saleData: any, deviceId: number, existing?: any) {
  const normalized = normalizeSaleShippingInput(saleData)

  if (normalized.fulfillment_type === "ship") {
    normalized.courier_service_name = await resolveCourierServiceName(
      deviceId,
      normalized.courier_service_id,
      normalized.courier_service_name,
    )
    normalized.packaging_type_name = await resolvePackagingTypeName(
      deviceId,
      normalized.packaging_type_id,
      normalized.packaging_type_name,
    )

    if (existing?.shipped_at) {
      normalized.shipped_at = existing.shipped_at
    }
    if (existing?.delivered_at) {
      normalized.delivered_at = existing.delivered_at
    }

    if (
      ["Shipped", "In transit", "Courier", "Shipping", "Delivered"].includes(String(normalized.delivery_status)) &&
      !normalized.shipped_at
    ) {
      normalized.shipped_at = new Date().toISOString()
    }
    if (normalized.delivery_status === "Delivered" && !normalized.delivered_at) {
      normalized.delivered_at = new Date().toISOString()
    }
  }

  return normalized
}

function shippingFieldsChanged(original: any, shipping: ReturnType<typeof normalizeSaleShippingInput>) {
  return (
    (original.fulfillment_type || "pickup") !== shipping.fulfillment_type ||
    (original.delivery_status || null) !== shipping.delivery_status ||
    (original.courier_partner_id || null) !== shipping.courier_partner_id ||
    (original.courier_service_id || null) !== shipping.courier_service_id ||
    (original.courier_service_name || null) !== shipping.courier_service_name ||
    (original.packaging_type_id || null) !== shipping.packaging_type_id ||
    (original.packaging_type_name || null) !== shipping.packaging_type_name ||
    (original.tracking_id || null) !== shipping.tracking_id ||
    (original.shipping_address || null) !== shipping.shipping_address ||
    (original.shipping_city || null) !== shipping.shipping_city ||
    (original.shipping_district || null) !== shipping.shipping_district ||
    (original.shipping_state || null) !== shipping.shipping_state ||
    (original.shipping_street || null) !== shipping.shipping_street ||
    (original.shipping_landmark || null) !== shipping.shipping_landmark ||
    (original.shipping_address_type || null) !== shipping.shipping_address_type ||
    (original.shipping_pincode || null) !== shipping.shipping_pincode ||
    Number(original.weight_kg || 0) !== Number(shipping.weight_kg || 0) ||
    Number(original.length_cm || 0) !== Number(shipping.length_cm || 0) ||
    Number(original.width_cm || 0) !== Number(shipping.width_cm || 0) ||
    Number(original.height_cm || 0) !== Number(shipping.height_cm || 0) ||
    Number(original.courier_paid_extra || 0) !== Number(shipping.courier_paid_extra || 0) ||
    Number(original.expense_courier || 0) !== Number(shipping.expense_courier || 0) ||
    Number(original.expense_packing || 0) !== Number(shipping.expense_packing || 0) ||
    (original.shipping_notes || null) !== shipping.shipping_notes
  )
}

export async function isSaleStockDeducted(
  status: string | null | undefined,
  deliveryStatus: string | null | undefined,
  fulfillmentType?: string | null | undefined
): Promise<boolean> {
  const normStatus = String(status || "").toLowerCase()
  if (normStatus === "cancelled") return false

  const normDelivery = String(deliveryStatus || "").toLowerCase()
  if (normDelivery === "returned" || normDelivery === "cancelled" || normDelivery === "failed") return false

  // All sales and job cards deduct stock immediately upon creation,
  // regardless of payment status, payment method, or fulfillment type (walk-in or courier).
  return true
}

// Helper function to safely update product stock with proper validation
export async function updateProductStock(
  productId: number,
  variantId: number | null,
  batchId: number | null,
  quantityChange: number,
  operation: "subtract" | "add",
  deviceId: number,
  query: any = sql, // pass a transaction handle to make the stock change part of that transaction
) {
  try {
    // First, verify this is actually a product (not a service)
    const productCheck = await query`
      SELECT id, name FROM products WHERE id = ${productId}
    `

    if (productCheck.length === 0) {
      console.log(`Skipping stock update for ID ${productId} - not found in products table (likely a service)`)
      return { success: true, message: "Item is not a product, stock update skipped" }
    }

    const product = productCheck[0]

    const delta = operation === "subtract" ? -Math.abs(quantityChange) : Math.abs(quantityChange)

    let resolvedVariantId = variantId
    if (resolvedVariantId) {
      // Validate that the variant exists, belongs to this product, and is active
      const variantCheck = await query`
        SELECT id FROM product_variants 
        WHERE id = ${resolvedVariantId} AND product_id = ${productId} AND status = 'active'
        LIMIT 1
      `
      if (variantCheck.length === 0) {
        resolvedVariantId = null
      }
    }

    if (!resolvedVariantId) {
      const defaultVariant = await query`
        SELECT id FROM product_variants 
        WHERE product_id = ${productId} AND status = 'active'
        ORDER BY id ASC LIMIT 1
      `
      if (defaultVariant.length > 0) {
        resolvedVariantId = defaultVariant[0].id
      }
    }

    // 1. Always update product_device_stock (legacy/device stock)
    await query`
      INSERT INTO product_device_stock (product_id, device_id, stock, updated_at)
      VALUES (${productId}, ${deviceId}, ${delta}, NOW())
      ON CONFLICT (product_id, device_id)
      DO UPDATE SET stock = product_device_stock.stock + EXCLUDED.stock, updated_at = NOW()
    `

    // 2. Update product_batch_device_stock (batch stock)
    if (resolvedVariantId) {
      if (batchId) {
        // Specific batch provided
        await query`
          INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
          VALUES (${batchId}, ${deviceId}, ${delta}, NOW())
          ON CONFLICT (batch_id, device_id)
          DO UPDATE SET stock = product_batch_device_stock.stock + EXCLUDED.stock, updated_at = NOW()
        `
      } else if (delta < 0) {
        // Subtracting stock without a specific batch: deduct FIFO from product's batches
        let remainingToDeduct = Math.abs(delta)
        const availableBatches = await query`
          SELECT pb.id as batch_id, COALESCE(pbds.stock, pb.remaining_quantity, 0) as stock, pbds.id as pbds_id
          FROM product_batches pb
          JOIN product_variants pv ON pv.id = pb.product_variant_id
          LEFT JOIN product_batch_device_stock pbds ON pbds.batch_id = pb.id AND pbds.device_id = ${deviceId}
          WHERE pv.product_id = ${productId} AND pb.product_variant_id = ${resolvedVariantId}
            AND COALESCE(pbds.stock, pb.remaining_quantity, 0) > 0
          ORDER BY pb.created_at ASC
        `

        for (const batch of availableBatches) {
          if (remainingToDeduct <= 0) break
          const currentStock = Number(batch.stock || 0)
          const take = Math.min(remainingToDeduct, currentStock)
          const nextStock = currentStock - take
          remainingToDeduct -= take

          if (batch.pbds_id) {
            await query`
              UPDATE product_batch_device_stock
              SET stock = ${nextStock}, updated_at = NOW()
              WHERE id = ${batch.pbds_id}
            `
          } else {
            await query`
              INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
              VALUES (${batch.batch_id}, ${deviceId}, ${nextStock}, NOW())
            `
          }
        }

        if (remainingToDeduct > 0 || availableBatches.length === 0) {
          const defaultBatches = await query`
            SELECT pb.id as batch_id, COALESCE(pbds.stock, pb.remaining_quantity, 0) as stock, pbds.id as pbds_id
            FROM product_batches pb
            JOIN product_variants pv ON pv.id = pb.product_variant_id
            LEFT JOIN product_batch_device_stock pbds ON pbds.batch_id = pb.id AND pbds.device_id = ${deviceId}
            WHERE pv.product_id = ${productId} AND pb.product_variant_id = ${resolvedVariantId}
            ORDER BY pb.created_at ASC LIMIT 1
          `
          if (defaultBatches.length > 0) {
            const defBatchId = defaultBatches[0].batch_id
            const currentStock = Number(defaultBatches[0].stock || 0)
            const nextStock = currentStock - remainingToDeduct
            
            if (defaultBatches[0].pbds_id) {
              await query`
                UPDATE product_batch_device_stock
                SET stock = ${nextStock}, updated_at = NOW()
                WHERE id = ${defaultBatches[0].pbds_id}
              `
            } else {
              await query`
                INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
                VALUES (${defBatchId}, ${deviceId}, ${nextStock}, NOW())
              `
            }
          } else {
            const newBatchNo = `DEF-${productId}-${Date.now().toString().slice(-6)}`
            const newB = await query`
              INSERT INTO product_batches (
                product_id, product_variant_id, batch_no, cost_price, selling_price, quantity_purchased, remaining_quantity, status
              ) VALUES (
                ${productId}, ${resolvedVariantId}, ${newBatchNo}, 0, 0, ${delta}, ${delta}, 'active'
              ) RETURNING id
            `
            const defBatchId = newB[0].id
            
            await query`
              INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
              VALUES (${defBatchId}, ${deviceId}, ${delta}, NOW())
              ON CONFLICT (batch_id, device_id)
              DO UPDATE SET stock = product_batch_device_stock.stock + EXCLUDED.stock, updated_at = NOW()
            `
          }
        }
      } else if (delta > 0) {
        // Adding stock without a batch (returns / adjustments / sale edit restore)
        const availableBatches = await query`
          SELECT pb.id as batch_id, COALESCE(pbds.stock, pb.remaining_quantity, 0) as stock, pbds.id as pbds_id
          FROM product_batches pb
          JOIN product_variants pv ON pv.id = pb.product_variant_id
          LEFT JOIN product_batch_device_stock pbds ON pbds.batch_id = pb.id AND pbds.device_id = ${deviceId}
          WHERE pv.product_id = ${productId} AND pb.product_variant_id = ${resolvedVariantId}
          ORDER BY pb.created_at DESC LIMIT 1
        `
        if (availableBatches.length > 0) {
          const bId = availableBatches[0].batch_id
          const currentStock = Number(availableBatches[0].stock || 0)
          const nextStock = currentStock + delta
          
          if (availableBatches[0].pbds_id) {
            await query`
              UPDATE product_batch_device_stock
              SET stock = ${nextStock}, updated_at = NOW()
              WHERE id = ${availableBatches[0].pbds_id}
            `
          } else {
            await query`
              INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
              VALUES (${bId}, ${deviceId}, ${nextStock}, NOW())
            `
          }
        } else {
          const adjBatchNo = `RET-${productId}-${Date.now().toString().slice(-6)}`
          const adjBatch = await query`
            INSERT INTO product_batches (
              product_id, product_variant_id, batch_no, cost_price, selling_price, quantity_purchased, remaining_quantity, status
            ) VALUES (
              ${productId}, ${resolvedVariantId}, ${adjBatchNo}, 0, 0, ${delta}, ${delta}, 'active'
            ) RETURNING id
          `
          const adjBatchId = adjBatch[0].id
          
          await query`
            INSERT INTO product_batch_device_stock (batch_id, device_id, stock, updated_at)
            VALUES (${adjBatchId}, ${deviceId}, ${delta}, NOW())
            ON CONFLICT (batch_id, device_id)
            DO UPDATE SET stock = product_batch_device_stock.stock + EXCLUDED.stock, updated_at = NOW()
          `
        }
      }
    }

    await syncActiveBatchCost(query, productId, variantId || null)
    return { success: true, message: "Stock updated successfully" }
  } catch (error) {
    console.error(`Error updating stock for product ${productId}:`, error)
    return { success: false, message: error instanceof Error ? error.message : String(error) }
  }
}

// Add this helper function at the top of the file, after the existing helper functions
async function createStockHistoryEntry(
  productId: number,
  variantId: number | null,
  batchId: number | null,
  changeType: string,
  quantity: number,
  referenceId: number | null,
  referenceType: string,
  deviceId: number,
  notes?: string,
  query: any = sql,
) {
  try {
    // Check if it's actually a product (not a service)
    const productCheck = await query`
      SELECT id, name FROM products WHERE id = ${productId}
    `

    if (productCheck.length === 0) {
      console.log(`Skipping stock history for ID ${productId} - not found in products table (likely a service)`)
      return { success: true, message: "Item is not a product, stock history skipped" }
    }

    let resolvedVariantId = variantId
    if (!resolvedVariantId) {
      const defaultVariant = await query`
        SELECT id FROM product_variants WHERE product_id = ${productId} ORDER BY id ASC LIMIT 1
      `
      if (defaultVariant.length > 0) {
        resolvedVariantId = defaultVariant[0].id
      }
    }

    await query`
      INSERT INTO product_stock_history (
        product_id, product_variant_id, batch_id, quantity, type, reference_id, reference_type, notes, created_by, device_id
      ) VALUES (
        ${productId},
        ${resolvedVariantId || null},
        ${batchId || null},
        ${quantity},
        ${changeType},
        ${referenceId},
        ${referenceType},
        ${notes || ""},
        ${deviceId},
        ${deviceId}
      )
    `

    console.log(
      `Stock history created for product ${productId} (variant: ${resolvedVariantId}): ${changeType} ${quantity} units (${referenceType} #${referenceId}, device ${deviceId})`,
    )
    return { success: true, message: "Stock history created successfully" }
  } catch (error) {
    console.error(`Error creating stock history for product ${productId}:`, error)
    return { success: false, message: error instanceof Error ? error.message : String(error) }
  }
}


// Calculate COGS for sale items using actual sale item costs (including services)
async function calculateCOGS(items: any[], saleId?: number) {
  let totalCogs = 0

  if (saleId) {
    try {
      // Updated query to include service costs and use actual costs from sale_items with variant fallback
      const saleItems = await sql`
        SELECT 
          si.quantity, 
          COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0) as cost_price,
          CASE 
            WHEN s.id IS NOT NULL THEN 'service'
            WHEN p.id IS NOT NULL THEN 'product'
            ELSE 'unknown'
          END as item_type
        FROM sale_items si
        LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s WHERE s.id = si.product_id)
        LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
        LEFT JOIN services s ON si.product_id = s.id
        WHERE si.sale_id = ${saleId}
      `

      totalCogs = saleItems.reduce((sum: number, item: any) => {
        return sum + Number(item.quantity) * Number(item.cost_price)
      }, 0)
    } catch (error) {
      console.error("Error calculating COGS from sale_items:", error)
      // Fallback to items array if database query fails
      for (const item of items) {
        const costPrice = Number(item.cost || item.wholesalePrice || 0)
        totalCogs += costPrice * Number(item.quantity)
      }
    }
  } else {
    // Calculate from items array (includes both products and services)
    for (const item of items) {
      const costPrice = Number(item.cost || item.wholesalePrice || 0)
      totalCogs += costPrice * Number(item.quantity)
    }
  }

  return totalCogs
}

export type GetUserSalesOptions = {
  limit?: number
  searchTerm?: string
  dateFrom?: string
  dateTo?: string
}

function getExclusiveEndDate(dateTo: string): string {
  return format(addDays(parseISO(dateTo), 1), "yyyy-MM-dd")
}

function isEcomAllowedDevice(deviceId: number): boolean {
  const allowed = process.env.ECOMMERCE_DEVICE_IDS
    ? process.env.ECOMMERCE_DEVICE_IDS.split(",").map((id) => Number(id.trim()))
    : [1, 4] // 1: Development Mode, 4: Online Moto Cart / motocart warehouse
  return allowed.includes(Number(deviceId))
}

async function queryDeviceSales(deviceId: number, options: GetUserSalesOptions = {}) {
  const { limit, searchTerm, dateFrom, dateTo } = options
  const normalizedSearch = searchTerm?.trim() || null
  const searchPattern = normalizedSearch ? `%${normalizedSearch.toLowerCase()}%` : null
  const endExclusive = dateTo ? getExclusiveEndDate(dateTo) : null
  const allowEcom = isEcomAllowedDevice(deviceId)

  return sql`
    SELECT 
      s.*, 
      COALESCE(NULLIF(s.customer_name_override, ''), c.name) as customer_name, 
      COALESCE(NULLIF(s.customer_phone_override, ''), c.phone, '') as customer_phone,
      c.street as customer_street,
      c.city as customer_city,
      c.district as customer_district,
      c.state as customer_state,
      c.pincode as customer_pincode,
      c.landmark as customer_landmark,
      c.address as customer_address,
      st.name as staff_name,
      COALESCE(
        (SELECT STRING_AGG(
           CONCAT(
             COALESCE(p.name, sv.name, si.notes, 'Item'),
              CASE WHEN pv.name IS NOT NULL AND pv.name != '' AND LOWER(TRIM(pv.name)) NOT IN ('default', 'default variant', 'default-variant') THEN CONCAT(' - ', pv.name) ELSE '' END,
             ' × ',
             si.quantity
           ),
           E'\n'
         )
         FROM sale_items si
         LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
         LEFT JOIN services sv ON si.product_id = sv.id
         LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
         WHERE si.sale_id = s.id), ''
      ) as products_text,
      COALESCE(
        (SELECT STRING_AGG(COALESCE(p.name, sv.name, si.notes, ''), ', ')
         FROM sale_items si
         LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
         LEFT JOIN services sv ON si.product_id = sv.id
         WHERE si.sale_id = s.id), ''
      ) as items_summary,
      COALESCE(
        (SELECT SUM(si.quantity * COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0))
         FROM sale_items si 
         LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
         LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
         WHERE si.sale_id = s.id), 0
      ) as total_cost,
      COALESCE(
        (SELECT SUM(sri.returned_quantity)
         FROM sale_return_items sri
         WHERE sri.sale_id = s.id), 0
      ) as total_returned_qty,
      COALESCE(
        (SELECT COUNT(sr.id)
         FROM sale_returns sr
         WHERE sr.sale_id = s.id), 0
      ) as return_count
    FROM sales s
    LEFT JOIN customers c ON s.customer_id = c.id
    LEFT JOIN staff st ON s.staff_id = st.id
    WHERE (s.device_id = ${deviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
      AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
      AND (${dateFrom}::timestamp IS NULL OR s.sale_date >= ${dateFrom}::timestamp)
      AND (${endExclusive}::timestamp IS NULL OR s.sale_date < ${endExclusive}::timestamp)
      AND (
        ${searchPattern}::text IS NULL
        OR LOWER(COALESCE(s.customer_name_override, c.name, '')) LIKE ${searchPattern}
        OR LOWER(COALESCE(s.customer_phone_override, c.phone, '')) LIKE ${searchPattern}
        OR LOWER(COALESCE(c.email, '')) LIKE ${searchPattern}
        OR CAST(s.id AS TEXT) LIKE ${searchPattern}
        OR LOWER(COALESCE(s.status, '')) LIKE ${searchPattern}
        OR LOWER(COALESCE(s.payment_status, '')) LIKE ${searchPattern}
        OR LOWER(COALESCE(s.payment_method, '')) LIKE ${searchPattern}
        OR LOWER(COALESCE(s.delivery_status, '')) LIKE ${searchPattern}
        OR LOWER(COALESCE(s.external_order_id, '')) LIKE ${searchPattern}
        OR LOWER(COALESCE(s.tracking_id, '')) LIKE ${searchPattern}
        OR LOWER(COALESCE(s.shipping_notes, '')) LIKE ${searchPattern}
        OR LOWER(COALESCE(st.name, '')) LIKE ${searchPattern}
        OR CAST(s.total_amount AS TEXT) LIKE ${searchPattern}
        OR EXISTS (
          SELECT 1 FROM sale_items si
          LEFT JOIN products p ON si.product_id = p.id
          LEFT JOIN services sv ON si.product_id = sv.id
          LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
          WHERE si.sale_id = s.id
            AND (
              LOWER(COALESCE(p.name, '')) LIKE ${searchPattern}
              OR LOWER(COALESCE(sv.name, '')) LIKE ${searchPattern}
              OR LOWER(COALESCE(pv.name, '')) LIKE ${searchPattern}
              OR LOWER(COALESCE(si.notes, '')) LIKE ${searchPattern}
            )
        )
      )
    ORDER BY s.id DESC
    LIMIT ${limit ?? null}
  `
}

/**
 * Maintenance work that used to run inside getUserSales(): ecommerce order sync (eligible devices) and
 * return-request -> sale status reconciliation. Kept separate so list rendering never waits on it.
 * Returns whether any sale row may have changed so callers can refresh the visible page.
 */
export async function syncSalesReadSideEffects(deviceId: number) {
  if (!deviceId) return { success: false, changed: false }

  resetConnectionState()
  let changed = false

  if (isEcomAllowedDevice(deviceId)) {
    try {
      const { autoSyncPendingEcommerceOrders } = await import("./ecommerce-sync-actions")
      const syncResult = await autoSyncPendingEcommerceOrders()
      if (syncResult?.syncedCount) changed = true
    } catch (ecomErr) {
      console.error("Auto-sync pending ecommerce orders error:", ecomErr)
    }
  }

  try {
    const updated = await sql`
      WITH updated AS (
        UPDATE sales s
        SET delivery_status = 'Returned',
            status = 'Cancelled',
            updated_at = NOW()
        FROM return_requests rr
        WHERE (rr.sale_id = s.id OR (s.external_order_id IS NOT NULL AND (rr.order_number = s.external_order_id OR rr.order_id = s.id)))
          AND LOWER(rr.status) IN ('approved', 'completed', 'received', 'returned')
          AND (s.delivery_status IS NULL OR s.delivery_status != 'Returned' OR s.status != 'Cancelled')
        RETURNING s.id, s.tracking_id, s.shipping_city
      )
      INSERT INTO tracking_events (sale_id, tracking_id, status, location, description, event_at, created_at)
      SELECT id, tracking_id, 'Returned', COALESCE(shipping_city, 'Unknown Location'), 'Order Returned', NOW(), NOW()
      FROM updated
      RETURNING sale_id
    `
    if (Array.isArray(updated) && updated.length > 0) changed = true
  } catch (retSyncErr) {
    console.warn("Auto-sync return requests status to sales warning:", retSyncErr)
  }

  return { success: true, changed }
}

async function attachPaymentsToSales(sales: any[]) {
  if (!Array.isArray(sales) || sales.length === 0) return sales

  const saleIds = sales.map((s: any) => Number(s.id)).filter((id: number) => !isNaN(id) && id > 0)
  if (saleIds.length === 0) return sales

  try {
    const tpRows = await sql`
      SELECT id, sale_id, payment_method, amount, reference_number, notes
      FROM transaction_payments
      WHERE sale_id = ANY(${saleIds})
      ORDER BY id ASC
    `
    const tpMap = new Map<number, any[]>()
    for (const row of tpRows) {
      const list = tpMap.get(row.sale_id) || []
      list.push({
        id: row.id,
        paymentMethod: row.payment_method,
        amount: Number(row.amount) || 0,
        referenceNumber: row.reference_number || undefined,
        notes: row.notes || undefined,
      })
      tpMap.set(row.sale_id, list)
    }

    // Check financial_transactions fallback for sales that don't have multiple entries in transaction_payments
    const missingFtIds = saleIds.filter((id) => !tpMap.has(id) || tpMap.get(id)!.length <= 1)
    if (missingFtIds.length > 0) {
      try {
        const ftRows = await sql`
          SELECT id, reference_id as sale_id, payment_method, received_amount, amount, notes
          FROM financial_transactions
          WHERE reference_type = 'sale' 
            AND reference_id = ANY(${missingFtIds}) 
            AND transaction_type = 'sale'
          ORDER BY id ASC
        `
        const ftMap = new Map<number, any[]>()
        for (const row of ftRows) {
          const list = ftMap.get(row.sale_id) || []
          list.push({
            id: row.id,
            paymentMethod: row.payment_method || "UPI",
            amount: Number(row.received_amount || row.amount) || 0,
            notes: row.notes || undefined,
          })
          ftMap.set(row.sale_id, list)
        }
        for (const id of missingFtIds) {
          const ftList = ftMap.get(id)
          if (ftList && ftList.length > 1) {
            tpMap.set(id, ftList)
          }
        }
      } catch (ftErr) {
        console.warn("Could not query financial_transactions fallback for sales:", ftErr)
      }
    }

    for (const sale of sales) {
      const plist = tpMap.get(sale.id)
      if (plist && plist.length > 0) {
        sale.payments = plist
      } else {
        sale.payments = [
          {
            paymentMethod: sale.payment_method || "UPI",
            amount: Number(sale.received_amount) || 0,
          },
        ]
      }
    }
  } catch (e) {
    console.warn("Could not attach payments to sales:", e)
  }

  return sales
}

export async function getUserSales(deviceId: number, options: GetUserSalesOptions = {}) {
  if (!deviceId) {
    return { success: false, message: "Device ID is required", data: [] }
  }

  resetConnectionState()

  try {
    await syncSalesReadSideEffects(deviceId)

    const sales = await executeWithRetry(async () => queryDeviceSales(deviceId, options))

    if (Array.isArray(sales) && sales.length > 0) {
      await attachPaymentsToSales(sales)
    }

    return { success: true, data: await filterSalesForStaff(sales, deviceId) }
  } catch (error) {
    console.error("Get device sales error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: [],
    }
  }
}

export interface GetPaginatedSalesOptions {
  page?: number
  pageSize?: number
  dateFrom?: string
  dateTo?: string
  typeFilter?: "all" | "normal" | "job_card"
  typeOfSaleFilter?: "all" | "walk in" | "pre delivery" | "cash on delivery" | "pending_payments"
  cardFilter?: "all" | "today" | "pending" | "critical" | "direct"
  searchTerm?: string
  onlyPosUpdated?: boolean
  excludePendingAndPickup?: boolean
  isPurchaseManager?: boolean
  purchaseManagerShowAllOrders?: boolean
  isLogistics?: boolean
  logisticsShowAllOrders?: boolean
}

export async function getPaginatedUserSales(deviceId: number, options: GetPaginatedSalesOptions = {}) {
  if (!deviceId) {
    return { success: false, message: "Device ID is required", data: [], totalCount: 0, page: 1, totalPages: 0, allMatching: [], allIds: [] }
  }

  resetConnectionState()

  const page = Math.max(1, options.page || 1)
  const pageSize = Math.max(1, Math.min(1000, options.pageSize || 25))
  const offset = (page - 1) * pageSize

  const normalizedSearch = options.searchTerm?.trim() || null
  const searchPattern = normalizedSearch ? `%${normalizedSearch.toLowerCase()}%` : null
  const endExclusive = options.dateTo ? getExclusiveEndDate(options.dateTo) : null
  const allowEcom = isEcomAllowedDevice(deviceId)

  const dateFrom = options.dateFrom || null
  const typeFilter = options.typeFilter || "all"
  const typeOfSaleFilter = options.typeOfSaleFilter || "all"
  const cardFilter = options.cardFilter || "all"
  const onlyPosUpdated = options.onlyPosUpdated || false
  const isPurchaseManager = options.isPurchaseManager || false
  const purchaseManagerShowAllOrders = options.purchaseManagerShowAllOrders || false
  const isLogistics = options.isLogistics ?? options.excludePendingAndPickup ?? false
  const logisticsShowAllOrders = options.logisticsShowAllOrders || false

  try {
    const result = await executeWithRetry(async () => {
      // Auto-heal any returned sales that already have refunds in financial_transactions
      sql`
        UPDATE sales s
        SET payment_status = 'Returned', status = 'Returned'
        WHERE (s.delivery_status = 'Returned' OR s.status = 'Returned')
          AND (s.payment_status IS NULL OR s.payment_status != 'Returned')
          AND EXISTS (
            SELECT 1 FROM financial_transactions ft 
            WHERE ft.reference_type = 'sale' 
              AND ft.reference_id = s.id 
              AND ft.transaction_type = 'sale_return'
          )
      `.catch(() => {})

      const sales = await sql`
        SELECT 
          s.id,
          s.device_id,
          s.is_pos_updated,
          s.is_ready_to_ship,
          COALESCE(s.sale_date, s.created_at) as sale_date,
          s.created_at,
          s.status,
          CASE 
            WHEN s.payment_status = 'Returned' OR LOWER(COALESCE(s.payment_status, '')) = 'returned' THEN 'Returned'
            WHEN (s.delivery_status = 'Returned' OR s.status = 'Returned') AND EXISTS (
              SELECT 1 FROM financial_transactions ft 
              WHERE ft.reference_type = 'sale' 
                AND ft.reference_id = s.id 
                AND ft.transaction_type = 'sale_return'
            ) THEN 'Returned'
            ELSE s.payment_status
          END as payment_status,
          s.payment_method,
          s.fulfillment_type,
          s.delivery_status,
          s.tracking_id,
          s.courier_service_name,
          COALESCE(s.courier_partner_name, cp.name, md.name, '') as courier_partner_name,
          md.tracking_url_template as tracking_url_template,
          s.total_amount,
          s.received_amount,
          s.advance_amount,
          s.balance_amount,
          s.sale_type,
          s.type_of_sale,
          s.source,
          s.external_order_id,
          s.customer_id,
          s.customer_name_override,
          s.customer_phone_override,
          COALESCE(NULLIF(s.shipping_address, ''), c.address) as shipping_address,
          COALESCE(NULLIF(s.shipping_street, ''), c.street) as shipping_street,
          COALESCE(NULLIF(s.shipping_city, ''), c.city) as shipping_city,
          COALESCE(NULLIF(s.shipping_district, ''), c.district) as shipping_district,
          COALESCE(NULLIF(s.shipping_state, ''), c.state) as shipping_state,
          COALESCE(NULLIF(s.shipping_pincode, ''), c.pincode) as shipping_pincode,
          COALESCE(NULLIF(s.shipping_landmark, ''), c.landmark) as shipping_landmark,
          COALESCE(NULLIF(s.shipping_address_type, ''), c.address_type) as shipping_address_type,
          c.street as customer_street,
          c.city as customer_city,
          c.district as customer_district,
          c.state as customer_state,
          c.pincode as customer_pincode,
          c.landmark as customer_landmark,
          c.address as customer_address,
          s.shipping_notes,
          s.courier_paid_extra,
          s.expense_courier,
          s.expense_packing,
          s.courier_partner_id,
          s.courier_service_id,
          s.packaging_type_id,
          s.packaging_type_name,
          s.weight_kg,
          s.length_cm,
          s.width_cm,
          s.height_cm,
          s.shipping_date,
          s.shipped_at,
          s.delivered_at,
          COALESCE(NULLIF(s.customer_name_override, ''), c.name) as customer_name,
          COALESCE(NULLIF(s.customer_phone_override, ''), c.phone, '') as customer_phone,
          st.name as staff_name,
          (
            SELECT p.supplier
            FROM purchases p
            WHERE p.purchase_type = 'Dropship'
              AND p.notes LIKE '%Job Card #' || s.id || '%'
            ORDER BY p.id DESC
            LIMIT 1
          ) as dropship_supplier,
          COALESCE(
            (SELECT STRING_AGG(
               CONCAT(
                 COALESCE(p.name, sv.name, si.notes, 'Item'),
                 CASE WHEN pv.name IS NOT NULL AND pv.name != '' AND LOWER(TRIM(pv.name)) NOT IN ('default', 'default variant', 'default-variant') THEN CONCAT(' - ', pv.name) ELSE '' END,
                 ' × ',
                 si.quantity
               ),
               E'\n'
             )
             FROM sale_items si
             LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
             LEFT JOIN services sv ON si.product_id = sv.id
             LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
             WHERE si.sale_id = s.id), ''
          ) as products_text,
          COALESCE(
            (SELECT JSON_AGG(
               JSON_BUILD_OBJECT(
                 'id', si.id,
                 'product_id', si.product_id,
                 'product_variant_id', si.product_variant_id,
                 'product_name', COALESCE(p.name, sv.name, si.notes, 'Item'),
                 'variant_name', CASE WHEN pv.name IS NOT NULL AND pv.name != '' AND LOWER(TRIM(pv.name)) NOT IN ('default', 'default variant', 'default-variant') THEN pv.name ELSE '' END,
                 'quantity', si.quantity,
                 'price', si.price,
                 'cost', COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0)
               )
               ORDER BY si.id ASC
             )
             FROM sale_items si
             LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
             LEFT JOIN services sv ON si.product_id = sv.id
             LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
             WHERE si.sale_id = s.id), '[]'::json
          ) as items,
          COALESCE(
            (SELECT STRING_AGG(COALESCE(p.name, sv.name, si.notes, ''), ', ')
             FROM sale_items si
             LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
             LEFT JOIN services sv ON si.product_id = sv.id
             WHERE si.sale_id = s.id), ''
          ) as items_summary,
          COALESCE(
            (SELECT SUM(si.quantity * COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0))
             FROM sale_items si 
             LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
             LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
             WHERE si.sale_id = s.id), 0
          ) as total_cost
        FROM sales s
        LEFT JOIN customers c ON s.customer_id = c.id
        LEFT JOIN staff st ON s.staff_id = st.id
        LEFT JOIN staff cp ON cp.id = s.courier_partner_id
        LEFT JOIN master_data md ON s.courier_partner_id = md.id
        WHERE (s.device_id = ${deviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
          AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
          AND (
            ${cardFilter} = 'today'
            OR (
              (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
            )
          )
          AND (
            ${typeFilter} = 'all'
            OR (${typeFilter} = 'job_card' AND (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%'))
            OR (${typeFilter} = 'normal' AND (COALESCE(s.sale_type, '') != 'job_card' AND (s.tracking_id IS NULL OR s.tracking_id NOT LIKE 'JC-%')))
          )
          AND (
            ${typeOfSaleFilter} = 'all'
            OR (${typeOfSaleFilter} = 'walk in' AND LOWER(COALESCE(s.type_of_sale, 'walk in')) = 'walk in')
            OR (${typeOfSaleFilter} = 'pre delivery' AND LOWER(COALESCE(s.type_of_sale, '')) = 'pre delivery')
            OR (${typeOfSaleFilter} = 'cash on delivery' AND LOWER(COALESCE(s.type_of_sale, '')) = 'cash on delivery')
            OR (
              ${typeOfSaleFilter} = 'pending_payments'
              AND (
                LOWER(COALESCE(s.payment_status, '')) IN ('credit', 'cod', 'partial')
                OR LOWER(COALESCE(s.status, '')) IN ('credit', 'cod', 'partial')
              )
              AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
            )
          )
          AND (
            ${cardFilter} = 'all'
            OR (${cardFilter} = 'today' AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned') AND LOWER(COALESCE(s.payment_status, '')) != 'cancelled' AND LOWER(COALESCE(s.delivery_status, '')) NOT IN ('returned', 'failed') AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC'))::date = CURRENT_DATE)
            OR (
              ${cardFilter} = 'pending'
              AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed', 'pickup')
              AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
            )
            OR (
              ${cardFilter} = 'critical'
              AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND (
                LOWER(COALESCE(s.payment_status, '')) IN ('paid', 'completed', 'partial', 'credit', 'cod')
                OR LOWER(COALESCE(s.status, '')) IN ('credit', 'partial')
                OR (s.total_amount > 0 AND s.received_amount >= s.total_amount)
              )
              AND (
                LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) IN ('pending', 'paid', 'packed', 'sent')
                OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
              )
            )
            OR (
              ${cardFilter} = 'direct'
              AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) != 'cancelled'
              AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
            )
          )
          AND (${onlyPosUpdated} = false OR ${purchaseManagerShowAllOrders} = true OR ${logisticsShowAllOrders} = true OR s.is_pos_updated = true)
          AND (
            ${isLogistics} = false
            OR ${logisticsShowAllOrders} = true
            OR (
              COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND (
                -- 1. Direct Order
                (
                  LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                  AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                  AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                )
                -- 2. Only Job Card Courier Order
                OR (
                  (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%' OR s.tracking_id LIKE 'DOD%')
                  AND (
                    LOWER(COALESCE(s.type_of_sale, '')) IN ('pre delivery', 'cash on delivery')
                    OR LOWER(COALESCE(s.fulfillment_type, '')) = 'ship'
                    OR COALESCE(s.courier_paid_extra, 0) > 0
                  )
                  AND (
                    s.is_ready_to_ship = true
                    OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) IN ('packed', 'sent', 'direct', 'shipped', 'shipping', 'delivered')
                  )
                  AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed')
                )
              )
            )
          )
          AND (
            ${isPurchaseManager} = false
            OR ${purchaseManagerShowAllOrders} = true
            OR (
              (
                LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                AND s.is_ready_to_ship IS NOT TRUE
                AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
              )
              OR (
                LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                AND (
                  COALESCE(NULLIF(TRIM(s.courier_service_name), ''), '') = ''
                  OR NOT EXISTS (
                    SELECT 1 FROM purchases p
                    WHERE p.purchase_type = 'Dropship'
                      AND p.notes LIKE '%Job Card #' || s.id || '%'
                      AND p.supplier IS NOT NULL
                      AND TRIM(p.supplier) != ''
                  )
                )
              )
            )
          )
          AND (
            ${searchPattern}::text IS NULL
            OR LOWER(COALESCE(s.customer_name_override, c.name, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.customer_phone_override, c.phone, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(c.email, '')) LIKE ${searchPattern}
            OR CAST(s.id AS TEXT) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.status, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.payment_status, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.payment_method, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.delivery_status, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.external_order_id, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.tracking_id, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(st.name, '')) LIKE ${searchPattern}
            OR CAST(s.total_amount AS TEXT) LIKE ${searchPattern}
            OR EXISTS (
              SELECT 1 FROM sale_items si
              LEFT JOIN products p ON si.product_id = p.id
              LEFT JOIN services sv ON si.product_id = sv.id
              LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
              WHERE si.sale_id = s.id
                AND (
                  LOWER(COALESCE(p.name, '')) LIKE ${searchPattern}
                  OR LOWER(COALESCE(sv.name, '')) LIKE ${searchPattern}
                  OR LOWER(COALESCE(pv.name, '')) LIKE ${searchPattern}
                  OR LOWER(COALESCE(si.notes, '')) LIKE ${searchPattern}
                )
            )
          )
        ORDER BY 
          CASE 
            WHEN ${isPurchaseManager} = true AND ${purchaseManagerShowAllOrders} = false THEN
              CASE 
                WHEN LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct' THEN 2
                ELSE 1
              END
            WHEN ${isPurchaseManager} = true AND ${purchaseManagerShowAllOrders} = true THEN
              CASE
                WHEN LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid') THEN 1
                WHEN LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'shipped' THEN 2
                WHEN LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct' THEN 3
                WHEN LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'delivered' THEN 4
                ELSE 5
              END
            WHEN ${isLogistics} = true AND ${cardFilter} = 'all' AND ${logisticsShowAllOrders} = false THEN
              CASE 
                -- Direct orders: Tier 2 if missing courier or tracking (or starts with DOD/JC), else Tier 3
                WHEN LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) = 'direct' THEN
                  CASE
                    WHEN (
                      s.tracking_id IS NULL OR TRIM(s.tracking_id) = ''
                      OR UPPER(TRIM(s.tracking_id)) LIKE 'DOD%'
                      OR UPPER(TRIM(s.tracking_id)) LIKE 'JC-%'
                      OR (s.courier_service_name IS NULL AND s.courier_service_id IS NULL AND s.courier_partner_id IS NULL)
                    ) THEN 2
                    ELSE 3
                  END
                -- Tier 1: In-progress / new orders to deliver (Pending, Paid, Packed, Sent)
                WHEN LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('shipped', 'shipping', 'delivered') THEN 1
                -- Tier 2: Shipped but missing courier service or genuine tracking ID
                WHEN LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) IN ('shipped', 'shipping', 'delivered')
                  AND (
                    s.tracking_id IS NULL OR TRIM(s.tracking_id) = ''
                    OR UPPER(TRIM(s.tracking_id)) LIKE 'DOD%'
                    OR UPPER(TRIM(s.tracking_id)) LIKE 'JC-%'
                    OR (s.courier_service_name IS NULL AND s.courier_service_id IS NULL AND s.courier_partner_id IS NULL)
                  ) THEN 2
                -- Tier 3: Shipped and completely updated with courier and tracking
                ELSE 3
              END
            ELSE 1
          END ASC,
          COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) DESC, s.id DESC
        LIMIT ${pageSize} OFFSET ${offset}
      `

      const countResult = await sql`
        SELECT 
          COUNT(*)::int as total,
          COALESCE(
            JSON_AGG(
              JSON_BUILD_OBJECT('id', s.id, 'isJobCard', (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%'))
            ) FILTER (WHERE s.id IS NOT NULL),
            '[]'::json
          ) as all_matching
        FROM sales s
        LEFT JOIN customers c ON s.customer_id = c.id
        LEFT JOIN staff st ON s.staff_id = st.id
        WHERE (s.device_id = ${deviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
          AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
          AND (
            ${cardFilter} = 'today'
            OR (
              (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
            )
          )
          AND (
            ${typeFilter} = 'all'
            OR (${typeFilter} = 'job_card' AND (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%'))
            OR (${typeFilter} = 'normal' AND (COALESCE(s.sale_type, '') != 'job_card' AND (s.tracking_id IS NULL OR s.tracking_id NOT LIKE 'JC-%')))
          )
          AND (
            ${typeOfSaleFilter} = 'all'
            OR (${typeOfSaleFilter} = 'walk in' AND LOWER(COALESCE(s.type_of_sale, 'walk in')) = 'walk in')
            OR (${typeOfSaleFilter} = 'pre delivery' AND LOWER(COALESCE(s.type_of_sale, '')) = 'pre delivery')
            OR (${typeOfSaleFilter} = 'cash on delivery' AND LOWER(COALESCE(s.type_of_sale, '')) = 'cash on delivery')
            OR (
              ${typeOfSaleFilter} = 'pending_payments'
              AND (
                LOWER(COALESCE(s.payment_status, '')) IN ('credit', 'cod', 'partial')
                OR LOWER(COALESCE(s.status, '')) IN ('credit', 'cod', 'partial')
              )
              AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
            )
          )
          AND (
            ${cardFilter} = 'all'
            OR (${cardFilter} = 'today' AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned') AND LOWER(COALESCE(s.payment_status, '')) != 'cancelled' AND LOWER(COALESCE(s.delivery_status, '')) NOT IN ('returned', 'failed') AND COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC'))::date = CURRENT_DATE)
            OR (
              ${cardFilter} = 'pending'
              AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed', 'pickup')
              AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
            )
            OR (
              ${cardFilter} = 'critical'
              AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND (
                LOWER(COALESCE(s.payment_status, '')) IN ('paid', 'completed', 'partial', 'credit', 'cod')
                OR LOWER(COALESCE(s.status, '')) IN ('credit', 'partial')
                OR (s.total_amount > 0 AND s.received_amount >= s.total_amount)
              )
              AND (
                LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) IN ('pending', 'paid', 'packed', 'sent')
                OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
              )
            )
            OR (
              ${cardFilter} = 'direct'
              AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) != 'cancelled'
              AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
            )
          )
          AND (${onlyPosUpdated} = false OR ${purchaseManagerShowAllOrders} = true OR ${logisticsShowAllOrders} = true OR s.is_pos_updated = true)
          AND (
            ${isLogistics} = false
            OR ${logisticsShowAllOrders} = true
            OR (
              COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND (
                -- 1. Direct Order
                (
                  LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                  AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                  AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                )
                -- 2. Only Job Card Courier Order
                OR (
                  (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%' OR s.tracking_id LIKE 'DOD%')
                  AND (
                    LOWER(COALESCE(s.type_of_sale, '')) IN ('pre delivery', 'cash on delivery')
                    OR LOWER(COALESCE(s.fulfillment_type, '')) = 'ship'
                    OR COALESCE(s.courier_paid_extra, 0) > 0
                  )
                  AND (
                    s.is_ready_to_ship = true
                    OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) IN ('packed', 'sent', 'direct', 'shipped', 'shipping', 'delivered')
                  )
                  AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed')
                )
              )
            )
          )
          AND (
            ${isPurchaseManager} = false
            OR ${purchaseManagerShowAllOrders} = true
            OR (
              (
                LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                AND s.is_ready_to_ship IS NOT TRUE
                AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
              )
              OR (
                LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                AND (
                  COALESCE(NULLIF(TRIM(s.courier_service_name), ''), '') = ''
                  OR NOT EXISTS (
                    SELECT 1 FROM purchases p
                    WHERE p.purchase_type = 'Dropship'
                      AND p.notes LIKE '%Job Card #' || s.id || '%'
                      AND p.supplier IS NOT NULL
                      AND TRIM(p.supplier) != ''
                  )
                )
              )
            )
          )
          AND (
            ${searchPattern}::text IS NULL
            OR LOWER(COALESCE(s.customer_name_override, c.name, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.customer_phone_override, c.phone, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(c.email, '')) LIKE ${searchPattern}
            OR CAST(s.id AS TEXT) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.status, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.payment_status, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.payment_method, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.delivery_status, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.external_order_id, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.tracking_id, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(st.name, '')) LIKE ${searchPattern}
            OR CAST(s.total_amount AS TEXT) LIKE ${searchPattern}
            OR EXISTS (
              SELECT 1 FROM sale_items si
              LEFT JOIN products p ON si.product_id = p.id
              LEFT JOIN services sv ON si.product_id = sv.id
              LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
              WHERE si.sale_id = s.id
                AND (
                  LOWER(COALESCE(p.name, '')) LIKE ${searchPattern}
                  OR LOWER(COALESCE(sv.name, '')) LIKE ${searchPattern}
                  OR LOWER(COALESCE(pv.name, '')) LIKE ${searchPattern}
                  OR LOWER(COALESCE(si.notes, '')) LIKE ${searchPattern}
                )
            )
          )
      `

      const totalCount = Number(countResult[0]?.total || 0)
      const totalPages = Math.ceil(totalCount / pageSize)

      const rawMatching = countResult[0]?.all_matching
      let allMatching: { id: number; isJobCard: boolean }[] = []
      if (Array.isArray(rawMatching)) {
        allMatching = rawMatching
          .map((item: any) => ({
            id: Number(item?.id),
            isJobCard: Boolean(item?.isJobCard),
          }))
          .filter((item) => !isNaN(item.id))
      } else if (typeof rawMatching === "string") {
        try {
          const parsed = JSON.parse(rawMatching)
          if (Array.isArray(parsed)) {
            allMatching = parsed
              .map((item: any) => ({
                id: Number(item?.id),
                isJobCard: Boolean(item?.isJobCard),
              }))
              .filter((item) => !isNaN(item.id))
          }
        } catch {}
      }

      return {
        sales,
        totalCount,
        page,
        totalPages,
        allMatching,
        allIds: allMatching.map((m) => m.id),
      }
    })

    const filteredSales = await filterSalesForStaff(result.sales, deviceId)
    await attachPaymentsToSales(filteredSales)

    return {
      success: true,
      data: filteredSales,
      totalCount: result.totalCount,
      page: result.page,
      totalPages: result.totalPages,
      allMatching: result.allMatching,
      allIds: result.allIds,
    }
  } catch (error) {
    console.error("Get paginated user sales error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}.`,
      data: [],
      totalCount: 0,
      page: 1,
      totalPages: 0,
      allMatching: [],
      allIds: [],
    }
  }
}

export async function getSalesByIds(deviceId: number, saleIds: number[]) {
  if (!deviceId || !saleIds || saleIds.length === 0) {
    return { success: true, data: [] }
  }

  resetConnectionState()

  try {
    const uniqueIds = Array.from(new Set(saleIds.map(Number))).filter((id) => !isNaN(id))
    if (uniqueIds.length === 0) {
      return { success: true, data: [] }
    }

    const allowEcom = isEcomAllowedDevice(deviceId)

    const sales = await executeWithRetry(async () => {
      return await sql`
        SELECT 
          s.id,
          s.is_pos_updated,
          s.is_ready_to_ship,
          COALESCE(s.sale_date, s.created_at) as sale_date,
          s.created_at,
          s.status,
          s.payment_status,
          s.payment_method,
          s.fulfillment_type,
          s.delivery_status,
          s.tracking_id,
          s.courier_service_name,
          COALESCE(s.courier_partner_name, cp.name, md.name, '') as courier_partner_name,
          md.tracking_url_template as tracking_url_template,
          s.total_amount,
          s.received_amount,
          s.advance_amount,
          s.balance_amount,
          s.sale_type,
          s.type_of_sale,
          s.source,
          s.external_order_id,
          s.customer_id,
          s.customer_name_override,
          s.customer_phone_override,
          COALESCE(NULLIF(s.shipping_address, ''), c.address) as shipping_address,
          COALESCE(NULLIF(s.shipping_street, ''), c.street) as shipping_street,
          COALESCE(NULLIF(s.shipping_city, ''), c.city) as shipping_city,
          COALESCE(NULLIF(s.shipping_district, ''), c.district) as shipping_district,
          COALESCE(NULLIF(s.shipping_state, ''), c.state) as shipping_state,
          COALESCE(NULLIF(s.shipping_pincode, ''), c.pincode) as shipping_pincode,
          COALESCE(NULLIF(s.shipping_landmark, ''), c.landmark) as shipping_landmark,
          COALESCE(NULLIF(s.shipping_address_type, ''), c.address_type) as shipping_address_type,
          c.street as customer_street,
          c.city as customer_city,
          c.district as customer_district,
          c.state as customer_state,
          c.pincode as customer_pincode,
          c.landmark as customer_landmark,
          c.address as customer_address,
          s.shipping_notes,
          s.courier_paid_extra,
          s.expense_courier,
          s.expense_packing,
          s.courier_partner_id,
          s.courier_service_id,
          s.packaging_type_id,
          s.packaging_type_name,
          s.weight_kg,
          s.length_cm,
          s.width_cm,
          s.height_cm,
          s.shipping_date,
          s.shipped_at,
          s.delivered_at,
          COALESCE(NULLIF(s.customer_name_override, ''), c.name) as customer_name,
          COALESCE(NULLIF(s.customer_phone_override, ''), c.phone, '') as customer_phone,
          st.name as staff_name,
          (
            SELECT p.supplier
            FROM purchases p
            WHERE p.purchase_type = 'Dropship'
              AND p.notes LIKE '%Job Card #' || s.id || '%'
            ORDER BY p.id DESC
            LIMIT 1
          ) as dropship_supplier,
          COALESCE(
            (SELECT STRING_AGG(
               CONCAT(
                 COALESCE(p.name, sv.name, si.notes, 'Item'),
                 CASE WHEN pv.name IS NOT NULL AND pv.name != '' AND LOWER(TRIM(pv.name)) NOT IN ('default', 'default variant', 'default-variant') THEN CONCAT(' - ', pv.name) ELSE '' END,
                 ' × ',
                 si.quantity
               ),
               E'\n'
             )
             FROM sale_items si
             LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
             LEFT JOIN services sv ON si.product_id = sv.id
             LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
             WHERE si.sale_id = s.id), ''
          ) as products_text,
          COALESCE(
            (SELECT JSON_AGG(
               JSON_BUILD_OBJECT(
                 'id', si.id,
                 'product_id', si.product_id,
                 'product_variant_id', si.product_variant_id,
                 'product_name', COALESCE(p.name, sv.name, si.notes, 'Item'),
                 'variant_name', CASE WHEN pv.name IS NOT NULL AND pv.name != '' AND LOWER(TRIM(pv.name)) NOT IN ('default', 'default variant', 'default-variant') THEN pv.name ELSE '' END,
                 'quantity', si.quantity,
                 'price', si.price,
                 'cost', COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0)
               )
               ORDER BY si.id ASC
             )
             FROM sale_items si
             LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
             LEFT JOIN services sv ON si.product_id = sv.id
             LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
             WHERE si.sale_id = s.id), '[]'::json
          ) as items,
          COALESCE(
            (SELECT STRING_AGG(COALESCE(p.name, sv.name, si.notes, ''), ', ')
             FROM sale_items si
             LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
             LEFT JOIN services sv ON si.product_id = sv.id
             WHERE si.sale_id = s.id), ''
          ) as items_summary,
          COALESCE(
            (SELECT SUM(si.quantity * COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0))
             FROM sale_items si 
             LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s2 WHERE s2.id = si.product_id)
             LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
             WHERE si.sale_id = s.id), 0
          ) as total_cost,
          COALESCE(
            (SELECT SUM(sri.returned_quantity)
             FROM sale_return_items sri
             WHERE sri.sale_id = s.id), 0
          ) as total_returned_qty,
          COALESCE(
            (SELECT COUNT(sr.id)
             FROM sale_returns sr
             WHERE sr.sale_id = s.id), 0
          ) as return_count
        FROM sales s
        LEFT JOIN customers c ON s.customer_id = c.id
        LEFT JOIN staff st ON s.staff_id = st.id
        LEFT JOIN staff cp ON cp.id = s.courier_partner_id
        LEFT JOIN master_data md ON s.courier_partner_id = md.id
        WHERE s.id = ANY(${uniqueIds})
          AND (s.device_id = ${deviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
        ORDER BY COALESCE(s.sale_date, s.created_at) DESC, s.id DESC
      `
    })

    const filteredSales = await filterSalesForStaff(sales, deviceId)
    await attachPaymentsToSales(filteredSales)
    return { success: true, data: filteredSales }
  } catch (error) {
    console.error("Get sales by ids error:", error)
    return { success: false, message: "Failed to fetch sales by ids", data: [] }
  }
}

export async function getSalesSummaryCards(
  deviceId: number,
  options: {
    dateFrom?: string
    dateTo?: string
    typeFilter?: string
    typeOfSaleFilter?: "all" | "walk in" | "pre delivery" | "cash on delivery" | "pending_payments"
    searchTerm?: string
    onlyPosUpdated?: boolean
    excludePendingAndPickup?: boolean
    isPurchaseManager?: boolean
    purchaseManagerShowAllOrders?: boolean
    isLogistics?: boolean
  } = {}
) {
  if (!deviceId) {
    return { success: false, counts: { total: 0, today: 0, pending: 0, critical: 0, direct: 0, direct_amount: 0 } }
  }

  resetConnectionState()

  const normalizedSearch = options.searchTerm?.trim() || null
  const searchPattern = normalizedSearch ? `%${normalizedSearch.toLowerCase()}%` : null
  const endExclusive = options.dateTo ? getExclusiveEndDate(options.dateTo) : null
  const allowEcom = isEcomAllowedDevice(deviceId)
  const dateFrom = options.dateFrom || null
  const typeFilter = options.typeFilter || "all"
  const typeOfSaleFilter = options.typeOfSaleFilter || "all"
  const onlyPosUpdated = options.onlyPosUpdated || false
  const isPurchaseManager = options.isPurchaseManager || false
  const purchaseManagerShowAllOrders = options.purchaseManagerShowAllOrders || false
  const isLogistics = options.isLogistics ?? options.excludePendingAndPickup ?? false

  try {
    const cardCounts = await executeWithRetry(async () => {
      const rows = await sql`
        SELECT
          COUNT(*) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) NOT IN ('returned', 'failed')
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          )::int as total_count,
          COALESCE(SUM(COALESCE(s.received_amount, 0)) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) NOT IN ('returned', 'failed')
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          ), 0)::numeric as total_amount,
          COUNT(*) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) != 'cancelled'
              AND s.is_pos_updated = true
              AND (
                (
                  LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                  AND s.is_ready_to_ship IS NOT TRUE
                  AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
                )
                OR (
                  LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                  AND (
                    COALESCE(NULLIF(TRIM(s.courier_service_name), ''), '') = ''
                    OR NOT EXISTS (
                      SELECT 1 FROM purchases p
                      WHERE p.purchase_type = 'Dropship'
                        AND p.notes LIKE '%Job Card #' || s.id || '%'
                        AND p.supplier IS NOT NULL
                        AND TRIM(p.supplier) != ''
                    )
                  )
                )
              )
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          )::int as orders_to_check_count,
          COALESCE(SUM(s.total_amount) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) != 'cancelled'
              AND s.is_pos_updated = true
              AND (
                (
                  LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                  AND s.is_ready_to_ship IS NOT TRUE
                  AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
                )
                OR (
                  LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                  AND (
                    COALESCE(NULLIF(TRIM(s.courier_service_name), ''), '') = ''
                    OR NOT EXISTS (
                      SELECT 1 FROM purchases p
                      WHERE p.purchase_type = 'Dropship'
                        AND p.notes LIKE '%Job Card #' || s.id || '%'
                        AND p.supplier IS NOT NULL
                        AND TRIM(p.supplier) != ''
                    )
                  )
                )
              )
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          ), 0)::numeric as orders_to_check_amount,
          COUNT(*) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed')
              AND (${onlyPosUpdated} = false OR s.is_pos_updated = true)
              AND (
                ${isLogistics} = false
                OR (
                  -- 1. Direct Order
                  (
                    LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                    AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                    AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                  )
                  -- 2. Only Job Card Courier Order
                  OR (
                    (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%' OR s.tracking_id LIKE 'DOD%')
                    AND (
                      LOWER(COALESCE(s.type_of_sale, '')) IN ('pre delivery', 'cash on delivery')
                      OR LOWER(COALESCE(s.fulfillment_type, '')) = 'ship'
                      OR COALESCE(s.courier_paid_extra, 0) > 0
                    )
                    AND (
                      s.is_ready_to_ship = true
                      OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) IN ('packed', 'sent', 'direct', 'shipped', 'shipping', 'delivered')
                    )
                  )
                )
              )
              AND (
                ${isLogistics} = true
                OR (
                  s.is_ready_to_ship = true
                  OR (
                    LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                    AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                    AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                  )
                )
              )
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          )::int as ready_to_ship_count,
          COUNT(*) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(s.delivery_status, '')) NOT IN ('returned', 'failed')
              AND COALESCE(s.sale_date, s.created_at)::date = CURRENT_DATE
              AND (${onlyPosUpdated} = false OR s.is_pos_updated = true)
              AND (
                ${isLogistics} = false
                OR (
                  COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
                  AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
                  AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed')
                  AND (
                    s.is_ready_to_ship = true
                    OR (
                      LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                      AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                      AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                    )
                  )
                )
              )
              AND (
                ${isPurchaseManager} = false
                OR (
                  s.is_ready_to_ship IS NOT TRUE
                  AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
                  AND LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                )
              )
          )::int as today_count,
          COUNT(*) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed', 'pickup')
              AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
              AND (
                ${isLogistics} = false
                OR (
                  -- 1. Direct Order
                  (
                    LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                    AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                    AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                  )
                  -- 2. Only Job Card Courier Order
                  OR (
                    (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%' OR s.tracking_id LIKE 'DOD%')
                    AND (
                      LOWER(COALESCE(s.type_of_sale, '')) IN ('pre delivery', 'cash on delivery')
                      OR LOWER(COALESCE(s.fulfillment_type, '')) = 'ship'
                      OR COALESCE(s.courier_paid_extra, 0) > 0
                    )
                    AND (
                      s.is_ready_to_ship = true
                      OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) IN ('packed', 'sent', 'direct', 'shipped', 'shipping', 'delivered')
                    )
                  )
                )
              )
              AND (${onlyPosUpdated} = false OR s.is_pos_updated = true)
              AND (
                ${isPurchaseManager} = false
                OR (
                  s.is_ready_to_ship IS NOT TRUE
                  AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
                  AND LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                )
              )
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          )::int as pending_count,
          COALESCE(SUM(COALESCE(s.received_amount, 0)) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed', 'pickup')
              AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
              AND (
                ${isLogistics} = false
                OR (
                  -- 1. Direct Order
                  (
                    LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                    AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                    AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                  )
                  -- 2. Only Job Card Courier Order
                  OR (
                    (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%' OR s.tracking_id LIKE 'DOD%')
                    AND (
                      LOWER(COALESCE(s.type_of_sale, '')) IN ('pre delivery', 'cash on delivery')
                      OR LOWER(COALESCE(s.fulfillment_type, '')) = 'ship'
                      OR COALESCE(s.courier_paid_extra, 0) > 0
                    )
                    AND (
                      s.is_ready_to_ship = true
                      OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) IN ('packed', 'sent', 'direct', 'shipped', 'shipping', 'delivered')
                    )
                  )
                )
              )
              AND (${onlyPosUpdated} = false OR s.is_pos_updated = true)
              AND (
                ${isPurchaseManager} = false
                OR (
                  s.is_ready_to_ship IS NOT TRUE
                  AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
                  AND LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                )
              )
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          ), 0)::numeric as pending_amount,
          COUNT(*) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND (
                LOWER(COALESCE(s.payment_status, '')) IN ('paid', 'completed', 'partial', 'credit', 'cod')
                OR LOWER(COALESCE(s.status, '')) IN ('credit', 'partial')
                OR (s.total_amount > 0 AND s.received_amount >= s.total_amount)
              )
              AND (
                LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) IN ('pending', 'paid', 'packed', 'sent')
                OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
              )
              AND (${onlyPosUpdated} = false OR s.is_pos_updated = true)
              AND (
                ${isLogistics} = false
                OR (
                  COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
                  AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
                  AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed')
                  AND (
                    -- 1. Direct Order
                    (
                      LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                      AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                      AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                    )
                    -- 2. Only Job Card Courier Order
                    OR (
                      (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%' OR s.tracking_id LIKE 'DOD%')
                      AND (
                        LOWER(COALESCE(s.type_of_sale, '')) IN ('pre delivery', 'cash on delivery')
                        OR LOWER(COALESCE(s.fulfillment_type, '')) = 'ship'
                        OR COALESCE(s.courier_paid_extra, 0) > 0
                      )
                      AND (
                        s.is_ready_to_ship = true
                        OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) IN ('packed', 'sent', 'direct', 'shipped', 'shipping', 'delivered')
                      )
                    )
                  )
                )
              )
              AND (
                ${isPurchaseManager} = false
                OR (
                  s.is_ready_to_ship IS NOT TRUE
                  AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
                  AND LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                )
              )
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          )::int as critical_count,
          COALESCE(SUM(COALESCE(s.received_amount, 0)) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
              AND (
                LOWER(COALESCE(s.payment_status, '')) IN ('paid', 'completed', 'partial', 'credit', 'cod')
                OR LOWER(COALESCE(s.status, '')) IN ('credit', 'partial')
                OR (s.total_amount > 0 AND s.received_amount >= s.total_amount)
              )
              AND (
                LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) IN ('pending', 'paid', 'packed', 'sent')
                OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
              )
              AND (${onlyPosUpdated} = false OR s.is_pos_updated = true)
              AND (
                ${isLogistics} = false
                OR (
                  COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
                  AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
                  AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed')
                  AND (
                    -- 1. Direct Order
                    (
                      LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                      AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                      AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                    )
                    -- 2. Only Job Card Courier Order
                    OR (
                      (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%' OR s.tracking_id LIKE 'DOD%')
                      AND (
                        LOWER(COALESCE(s.type_of_sale, '')) IN ('pre delivery', 'cash on delivery')
                        OR LOWER(COALESCE(s.fulfillment_type, '')) = 'ship'
                        OR COALESCE(s.courier_paid_extra, 0) > 0
                      )
                      AND (
                        s.is_ready_to_ship = true
                        OR LOWER(TRIM(COALESCE(s.delivery_status, ''))) IN ('packed', 'sent', 'direct', 'shipped', 'shipping', 'delivered')
                      )
                    )
                  )
                )
              )
              AND (
                ${isPurchaseManager} = false
                OR (
                  s.is_ready_to_ship IS NOT TRUE
                  AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
                  AND LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                )
              )
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          ), 0)::numeric as critical_amount,
          COUNT(*) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) != 'cancelled'
              AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
              AND (${onlyPosUpdated} = false OR s.is_pos_updated = true)
              AND (
                ${isLogistics} = false
                OR (
                  COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
                  AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
                  AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed')
                  AND (
                    s.is_ready_to_ship = true
                    OR (
                      LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                      AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                      AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                    )
                  )
                )
              )
              AND (
                ${isPurchaseManager} = false
                OR (
                  s.is_ready_to_ship IS NOT TRUE
                  AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
                  AND LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                )
              )
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          )::int as direct_count,
          COALESCE(SUM(s.total_amount) FILTER (
            WHERE COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) != 'cancelled'
              AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
              AND (${onlyPosUpdated} = false OR s.is_pos_updated = true)
              AND (
                ${isLogistics} = false
                OR (
                  COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
                  AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
                  AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) NOT IN ('delivered', 'returned', 'failed')
                  AND (
                    s.is_ready_to_ship = true
                    OR (
                      LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'direct'
                      AND LOWER(COALESCE(s.fulfillment_type, '')) != 'pickup'
                      AND LOWER(TRIM(COALESCE(s.delivery_status, 'pending'))) != 'pickup'
                    )
                  )
                )
              )
              AND (
                ${isPurchaseManager} = false
                OR (
                  s.is_ready_to_ship IS NOT TRUE
                  AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) != 'direct'
                  AND LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
                )
              )
              AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
              AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
          ), 0)::numeric as direct_amount
        FROM sales s
        LEFT JOIN customers c ON s.customer_id = c.id
        LEFT JOIN staff st ON s.staff_id = st.id
        WHERE (s.device_id = ${deviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
          AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
          AND (
            (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) >= ${dateFrom}::timestamp)
            AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC')) < ${endExclusive}::timestamp)
            OR COALESCE(s.sale_date, (s.created_at AT TIME ZONE 'UTC'))::date = CURRENT_DATE
          )
          AND (
            ${typeFilter} = 'all'
            OR (${typeFilter} = 'job_card' AND (s.sale_type = 'job_card' OR s.tracking_id LIKE 'JC-%'))
            OR (${typeFilter} = 'normal' AND (COALESCE(s.sale_type, '') != 'job_card' AND (s.tracking_id IS NULL OR s.tracking_id NOT LIKE 'JC-%')))
          )
          AND (
            ${typeOfSaleFilter} = 'all'
            OR (${typeOfSaleFilter} = 'walk in' AND LOWER(COALESCE(s.type_of_sale, 'walk in')) = 'walk in')
            OR (${typeOfSaleFilter} = 'pre delivery' AND LOWER(COALESCE(s.type_of_sale, '')) = 'pre delivery')
            OR (${typeOfSaleFilter} = 'cash on delivery' AND LOWER(COALESCE(s.type_of_sale, '')) = 'cash on delivery')
            OR (
              ${typeOfSaleFilter} = 'pending_payments'
              AND (
                LOWER(COALESCE(s.payment_status, '')) IN ('credit', 'cod', 'partial')
                OR LOWER(COALESCE(s.status, '')) IN ('credit', 'cod', 'partial')
              )
              AND COALESCE(s.status, '') NOT IN ('Cancelled', 'Returned')
              AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
            )
          )
          AND (
            ${searchPattern}::text IS NULL
            OR LOWER(COALESCE(s.customer_name_override, c.name, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.customer_phone_override, c.phone, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(c.email, '')) LIKE ${searchPattern}
            OR CAST(s.id AS TEXT) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.status, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.payment_status, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.payment_method, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.delivery_status, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.external_order_id, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(s.tracking_id, '')) LIKE ${searchPattern}
            OR LOWER(COALESCE(st.name, '')) LIKE ${searchPattern}
            OR CAST(s.total_amount AS TEXT) LIKE ${searchPattern}
          )
      `
      return rows[0] || { total_count: 0, total_amount: 0, orders_to_check_count: 0, orders_to_check_amount: 0, ready_to_ship_count: 0, today_count: 0, pending_count: 0, pending_amount: 0, critical_count: 0, critical_amount: 0, direct_count: 0, direct_amount: 0 }
    })

    return {
      success: true,
      counts: {
        total: Number(cardCounts.total_count || 0),
        total_amount: Number(cardCounts.total_amount || 0),
        orders_to_check: Number(cardCounts.orders_to_check_count || 0),
        orders_to_check_amount: Number(cardCounts.orders_to_check_amount || 0),
        ready_to_ship: Number(cardCounts.ready_to_ship_count || 0),
        today: Number(cardCounts.today_count || 0),
        pending: Number(cardCounts.pending_count || 0),
        pending_amount: Number(cardCounts.pending_amount || 0),
        critical: Number(cardCounts.critical_count || 0),
        critical_amount: Number(cardCounts.critical_amount || 0),
        direct: Number(cardCounts.direct_count || 0),
        direct_amount: Number(cardCounts.direct_amount || 0),
      },
    }
  } catch (error) {
    console.error("Get sales summary cards error:", error)
    return {
      success: false,
      counts: { total: 0, total_amount: 0, orders_to_check: 0, orders_to_check_amount: 0, ready_to_ship: 0, today: 0, pending: 0, pending_amount: 0, critical: 0, critical_amount: 0, direct: 0, direct_amount: 0 },
    }
  }
}

export interface SalesBreakdownData {
  totalRecords: number
  validOrders: number
  validSalesRevenue: number
  cancelledOrders: number
  cancelledSalesRevenue: number
  ecommerceValidOrders: number
  ecommerceValidRevenue: number
  jobCardValidOrders: number
  jobCardValidRevenue: number
  normalValidOrders: number
  normalValidRevenue: number
  posValidRevenue: number
}

export async function getSalesBreakdown(
  deviceId: number,
  options: {
    dateFrom?: string
    dateTo?: string
    typeFilter?: string
    staffId?: number | "all"
    courierPartnerId?: number | "all"
    courierServiceName?: string | "all"
    paymentMethod?: string | "all"
    statusFilter?: string | "all"
  } = {}
) {
  resetConnectionState()

  const allowEcom = deviceId === 0 || isEcomAllowedDevice(deviceId)
  const endExclusive = options.dateTo ? getExclusiveEndDate(options.dateTo) : null
  const dateFrom = options.dateFrom || null
  const staffFilter = options.staffId && options.staffId !== "all" ? Number(options.staffId) : null
  const courierPartnerFilter =
    options.courierPartnerId && options.courierPartnerId !== "all" ? Number(options.courierPartnerId) : null
  const courierServiceFilter =
    options.courierServiceName && options.courierServiceName !== "all" ? options.courierServiceName.trim() : null
  const paymentMethodFilter =
    options.paymentMethod && options.paymentMethod !== "all" ? options.paymentMethod.trim() : null

  try {
    const res = await executeWithRetry(async () => {
      const rows = await sql`
        WITH raw_sales AS (
          SELECT 
            s.id,
            s.total_amount,
            s.sale_date,
            s.created_at,
            s.status,
            s.payment_status,
            s.delivery_status,
            s.sale_type,
            s.tracking_id,
            s.source
          FROM sales s
          WHERE s.total_amount != 'NaN'::numeric
            AND (${deviceId === 0} OR s.device_id = ${deviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
            AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
            AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, s.created_at) >= ${dateFrom}::timestamp)
            AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, s.created_at) < ${endExclusive}::timestamp)
            AND (${staffFilter === null} OR s.staff_id = ${staffFilter})
            AND (${courierPartnerFilter === null} OR s.courier_partner_id = ${courierPartnerFilter})
            AND (${courierServiceFilter === null} OR LOWER(TRIM(COALESCE(s.courier_service_name, ''))) = LOWER(${courierServiceFilter}))
            AND (${paymentMethodFilter === null} OR LOWER(TRIM(COALESCE(s.payment_method, ''))) = LOWER(${paymentMethodFilter}))
        )
        SELECT
          COUNT(*)::int AS total_records,
          
          -- Valid / Non-Cancelled Sales
          COUNT(*) FILTER (
            WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(COALESCE(payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'failed')
          )::int AS valid_orders,
          
          COALESCE(SUM(total_amount) FILTER (
            WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(COALESCE(payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'failed')
          ), 0)::numeric AS valid_sales_revenue,

          -- Cancelled Sales
          COUNT(*) FILTER (
            WHERE LOWER(COALESCE(status, '')) = 'cancelled'
               OR LOWER(COALESCE(payment_status, '')) = 'cancelled'
               OR LOWER(COALESCE(delivery_status, '')) IN ('returned', 'failed')
          )::int AS cancelled_orders,

          COALESCE(SUM(total_amount) FILTER (
            WHERE LOWER(COALESCE(status, '')) = 'cancelled'
               OR LOWER(COALESCE(payment_status, '')) = 'cancelled'
               OR LOWER(COALESCE(delivery_status, '')) IN ('returned', 'failed')
          ), 0)::numeric AS cancelled_sales_revenue,

          -- Category Breakdown (Valid Non-Cancelled Only)
          COUNT(*) FILTER (
            WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(COALESCE(payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'failed')
              AND (source = 'ECOMMERCE')
          )::int AS ecommerce_valid_orders,

          COALESCE(SUM(total_amount) FILTER (
            WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(COALESCE(payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'failed')
              AND (source = 'ECOMMERCE')
          ), 0)::numeric AS ecommerce_valid_revenue,

          COUNT(*) FILTER (
            WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(COALESCE(payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'failed')
              AND (sale_type = 'job_card' OR tracking_id LIKE 'JC-%')
              AND (source IS NULL OR source != 'ECOMMERCE')
          )::int AS job_card_valid_orders,

          COALESCE(SUM(total_amount) FILTER (
            WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(COALESCE(payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'failed')
              AND (sale_type = 'job_card' OR tracking_id LIKE 'JC-%')
              AND (source IS NULL OR source != 'ECOMMERCE')
          ), 0)::numeric AS job_card_valid_revenue,

          COUNT(*) FILTER (
            WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(COALESCE(payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'failed')
              AND (COALESCE(sale_type, '') != 'job_card' AND (tracking_id IS NULL OR tracking_id NOT LIKE 'JC-%'))
              AND (source IS NULL OR source != 'ECOMMERCE')
          )::int AS normal_valid_orders,

          COALESCE(SUM(total_amount) FILTER (
            WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(COALESCE(payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'failed')
              AND (COALESCE(sale_type, '') != 'job_card' AND (tracking_id IS NULL OR tracking_id NOT LIKE 'JC-%'))
              AND (source IS NULL OR source != 'ECOMMERCE')
          ), 0)::numeric AS normal_valid_revenue,

          -- Total POS Valid (Normal + Job Card)
          COALESCE(SUM(total_amount) FILTER (
            WHERE LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
              AND LOWER(COALESCE(payment_status, '')) != 'cancelled'
              AND LOWER(COALESCE(delivery_status, '')) NOT IN ('returned', 'failed')
              AND (source IS NULL OR source != 'ECOMMERCE')
          ), 0)::numeric AS pos_valid_revenue

        FROM raw_sales
      `
      return rows[0]
    })

    if (!res) {
      return { success: false, data: null, message: "No data found" }
    }

    return {
      success: true,
      data: {
        totalRecords: Number(res.total_records || 0),
        validOrders: Number(res.valid_orders || 0),
        validSalesRevenue: Number(res.valid_sales_revenue || 0),
        cancelledOrders: Number(res.cancelled_orders || 0),
        cancelledSalesRevenue: Number(res.cancelled_sales_revenue || 0),
        ecommerceValidOrders: Number(res.ecommerce_valid_orders || 0),
        ecommerceValidRevenue: Number(res.ecommerce_valid_revenue || 0),
        jobCardValidOrders: Number(res.job_card_valid_orders || 0),
        jobCardValidRevenue: Number(res.job_card_valid_revenue || 0),
        normalValidOrders: Number(res.normal_valid_orders || 0),
        normalValidRevenue: Number(res.normal_valid_revenue || 0),
        posValidRevenue: Number(res.pos_valid_revenue || 0),
      } as SalesBreakdownData,
    }
  } catch (error) {
    console.error("Error fetching sales breakdown:", error)
    return { success: false, data: null, error: String(error) }
  }
}

export type ProfitBreakdownData = AuthoritativeProfitSummary
export type ExpenseBreakdownData = AuthoritativeProfitSummary

export async function getProfitBreakdown(
  deviceId: number,
  options: {
    dateFrom?: string
    dateTo?: string
    staffId?: number | "all"
    courierPartnerId?: number | "all"
    courierServiceName?: string | "all"
    paymentMethod?: string | "all"
    statusFilter?: string | "all"
  } = {}
) {
  resetConnectionState()
  try {
    const summary = await getAuthoritativeProfitSummary(deviceId, options)
    return {
      success: true,
      data: summary as ProfitBreakdownData,
    }
  } catch (error) {
    console.error("getProfitBreakdown error:", error)
    return { success: false, data: null, message: "Failed to fetch profit breakdown" }
  }
}

export async function getExpenseBreakdown(
  deviceId: number,
  options: {
    dateFrom?: string
    dateTo?: string
    staffId?: number | "all"
    courierPartnerId?: number | "all"
    courierServiceName?: string | "all"
    paymentMethod?: string | "all"
    statusFilter?: string | "all"
  } = {}
) {
  resetConnectionState()
  try {
    const summary = await getAuthoritativeProfitSummary(deviceId, options)
    return {
      success: true,
      data: summary as ExpenseBreakdownData,
    }
  } catch (error) {
    console.error("getExpenseBreakdown error:", error)
    return { success: false, data: null, message: "Failed to fetch expense breakdown" }
  }
}

export async function getSaleDetails(saleId: number) {
  if (!saleId) {
    return { success: false, message: "Sale ID is required" }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    await ensureReturnTablesExist()

    const saleResult = await executeWithRetry(async () => {
      return await sql`
        SELECT 
          s.*,
          COALESCE(NULLIF(s.customer_name_override, ''), c.name) as customer_name,
          COALESCE(NULLIF(s.customer_phone_override, ''), c.phone) as customer_phone,
          c.email as customer_email,
          COALESCE(NULLIF(s.shipping_address, ''), c.address) as customer_address,
          c.street as customer_street,
          c.city as customer_city,
          c.district as customer_district,
          c.state as customer_state,
          c.pincode as customer_pincode,
          c.landmark as customer_landmark,
          st.name as staff_name,
          (
            SELECT p.supplier
            FROM purchases p
            WHERE p.purchase_type = 'Dropship'
              AND p.notes LIKE '%Job Card #' || s.id || '%'
            ORDER BY p.id DESC
            LIMIT 1
          ) as dropship_supplier,
          COALESCE(cp.name, md.name, '') as courier_partner_name,
          md.tracking_url_template as tracking_url_template
        FROM sales s
        LEFT JOIN customers c ON s.customer_id = c.id
        LEFT JOIN staff st ON s.staff_id = st.id
        LEFT JOIN staff cp ON cp.id = s.courier_partner_id
        LEFT JOIN master_data md ON md.id = s.courier_partner_id
        WHERE s.id = ${saleId}
      `
    })

    if (saleResult.length === 0) {
      return { success: false, message: "Sale not found" }
    }

    const stockDeviceId = Number(saleResult[0].device_id || saleResult[0].created_by || 0)
    const itemsResult = await executeWithRetry(async () => {
      return await sql`
        SELECT 
          si.*,
          COALESCE((
            SELECT SUM(sri.returned_quantity)
            FROM sale_return_items sri
            WHERE sri.sale_item_id = si.id
          ), 0) as returned_quantity,
          p.name as product_name,
          p.category as product_category,
          COALESCE((
            SELECT SUM(pbds.stock)
            FROM product_batch_device_stock pbds
            JOIN product_batches stock_batch ON stock_batch.id = pbds.batch_id
            WHERE stock_batch.product_id = p.id
              AND pbds.device_id = ${stockDeviceId}
          ), 0) as stock,
          pv.barcode,
          p.description as product_description,
          pv.wholesale_price as product_wholesale_price,
          COALESCE(NULLIF(pv.mrp, 0), NULLIF(p.mrp, 0), NULLIF(pv.price, 0), NULLIF(p.price, 0), si.price, 0) as mrp,
          COALESCE(si.cost, pv.wholesale_price, 0) as actual_cost,
          pv.name as variant_name,
          pb.batch_no as batch_number,
          s.name as service_name,
          s.category as service_category,
          s.description as service_description,
          s.duration_minutes,
          si.notes,
          CASE 
            WHEN s.id IS NOT NULL THEN 'service'
            WHEN p.id IS NOT NULL THEN 'product'
            ELSE 'unknown'
          END as item_type
        FROM sale_items si
        LEFT JOIN products p ON si.product_id = p.id AND NOT EXISTS (SELECT 1 FROM services s WHERE s.id = si.product_id)
        LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
        LEFT JOIN product_batches pb ON si.batch_id = pb.id
        LEFT JOIN services s ON si.product_id = s.id
        WHERE si.sale_id = ${saleId}
        ORDER BY si.id
      `
    })

    for (const item of itemsResult) {
      const soldQty = Number(item.quantity) || 0
      const retQty = Number(item.returned_quantity) || 0
      item.returned_quantity = retQty
      item.remaining_quantity = Math.max(0, soldQty - retQty)
    }

    const allocationsResult = await executeWithRetry(async () => {
      return await sql`
        SELECT 
          sba.*, pb.batch_no
        FROM sale_batch_allocations sba
        JOIN sale_items si ON sba.sale_item_id = si.id
        LEFT JOIN product_batches pb ON sba.batch_id = pb.id
        WHERE si.sale_id = ${saleId}
      `
    })

    for (const item of itemsResult) {
      item.allocations = allocationsResult
        .filter((a: any) => a.sale_item_id === item.id)
        .map((a: any) => ({
          batchId: a.batch_id,
          batchNumber: a.batch_no,
          quantity: a.quantity,
          costPrice: a.cost_price,
          sellingPrice: a.selling_price
        }))
    }

    const paymentsResult = await executeWithRetry(async () => {
      return await sql`
        SELECT id, payment_method, amount, reference_number, notes, payment_date
        FROM transaction_payments
        WHERE sale_id = ${saleId}
        ORDER BY id ASC
      `
    })

    const paymentsList = paymentsResult.map((p: any) => ({
      id: p.id,
      paymentMethod: p.payment_method,
      amount: Number(p.amount) || 0,
      referenceNumber: p.reference_number || undefined,
      notes: p.notes || undefined,
    }))

    // If transaction_payments was empty, fallback to check split rows in financial_transactions
    if (paymentsList.length === 0) {
      try {
        const ftPayments = await sql`
          SELECT id, payment_method, received_amount, amount, notes, transaction_date
          FROM financial_transactions
          WHERE reference_type = 'sale' AND reference_id = ${saleId} AND transaction_type = 'sale'
          ORDER BY id ASC
        `
        if (ftPayments.length > 1) {
          for (const ft of ftPayments) {
            paymentsList.push({
              id: ft.id,
              paymentMethod: ft.payment_method || "UPI",
              amount: Number(ft.received_amount || ft.amount) || 0,
              notes: ft.notes || undefined,
            })
          }
        }
      } catch (ftErr) {
        console.warn("Could not fallback to financial_transactions for payments:", ftErr)
      }
    }

    // Fetch Return History
    let returnsList: any[] = []
    try {
      const returnsRows = await sql`
        SELECT 
          sr.*,
          st.name as created_by_name
        FROM sale_returns sr
        LEFT JOIN staff st ON sr.created_by = st.id
        WHERE sr.sale_id = ${saleId}
        ORDER BY sr.created_at DESC
      `

      for (const ret of returnsRows) {
        const retItems = await sql`
          SELECT 
            sri.*,
            p.name as product_name,
            pv.name as variant_name
          FROM sale_return_items sri
          LEFT JOIN products p ON sri.product_id = p.id
          LEFT JOIN product_variants pv ON sri.product_variant_id = pv.id
          WHERE sri.sale_return_id = ${ret.id}
          ORDER BY sri.id ASC
        `

        returnsList.push({
          id: ret.id,
          returnNumber: ret.return_number,
          calculatedReturnValue: Number(ret.calculated_return_value) || 0,
          refundAmount: Number(ret.refund_amount) || 0,
          refundPaymentMethod: ret.refund_payment_method || "Cash",
          reason: ret.reason || "",
          status: ret.status || "Completed",
          createdByName: ret.created_by_name || "Staff",
          createdAt: ret.created_at,
          items: retItems.map((ri: any) => ({
            id: ri.id,
            saleItemId: ri.sale_item_id,
            productId: ri.product_id,
            productName: ri.product_name || `Product #${ri.product_id}`,
            variantName: ri.variant_name || undefined,
            returnedQuantity: Number(ri.returned_quantity) || 0,
            unitPrice: Number(ri.unit_price) || 0,
            calculatedValue: Number(ri.calculated_value) || 0,
          })),
        })
      }
    } catch (retErr) {
      console.warn("Could not fetch return history (table may not exist yet):", retErr)
    }

    // Fetch Replacement Shipments History
    let replacementsList: any[] = []
    try {
      const repRes = await getReplacementShipmentsForSale(saleId)
      if (repRes.success && repRes.data) {
        replacementsList = repRes.data
      }
    } catch (repErr) {
      console.warn("Could not fetch replacement history:", repErr)
    }

    // Calculate replaced quantity & eligible replacement quantity per sale item
    const replacedQtyMap: Record<number, number> = {}
    for (const rs of replacementsList) {
      if (rs.status === "Cancelled") continue
      for (const rsi of rs.items || []) {
        if (rsi.sale_item_id) {
          replacedQtyMap[rsi.sale_item_id] = (replacedQtyMap[rsi.sale_item_id] || 0) + (Number(rsi.quantity) || 0)
        }
      }
    }

    for (const item of itemsResult) {
      const soldQty = Number(item.quantity) || 0
      const retQty = Number(item.returned_quantity) || 0
      const replacedQty = replacedQtyMap[item.id] || 0
      item.replaced_quantity = replacedQty
      item.eligible_replacement_quantity = Math.max(0, soldQty - replacedQty)
    }

    const subtotal = itemsResult.reduce((sum: number, item: any) => sum + Number(item.quantity) * Number(item.price), 0)

    const discountValue =
      saleResult[0].discount !== null && saleResult[0].discount !== undefined
        ? Number(saleResult[0].discount)
        : Math.max(0, subtotal - Number(saleResult[0].total_amount))

    const totalAmount = Number(saleResult[0].total_amount)
    const receivedAmount = Number(saleResult[0].received_amount || 0)
    const outstandingAmount = totalAmount - receivedAmount
    const totalRefundPaid = returnsList.reduce((sum: number, r: any) => sum + (Number(r.refundAmount) || 0), 0)

    const saleData = {
      ...saleResult[0],
      discount: discountValue,
      subtotal: subtotal,
      outstanding_amount: outstandingAmount,
      total_refund_paid: totalRefundPaid,
      returns: returnsList,
      replacements: replacementsList,
      payments: paymentsList.length > 0 ? paymentsList : [
        {
          paymentMethod: saleResult[0].payment_method || "UPI",
          amount: receivedAmount,
        }
      ],
    }

    console.log("Sale details fetched successfully:", {
      saleId,
      customerName: saleData.customer_name,
      itemsCount: itemsResult.length,
      totalAmount: saleData.total_amount,
      receivedAmount: saleData.received_amount,
      outstandingAmount: saleData.outstanding_amount,
      discount: discountValue,
    })

    return {
      success: true,
      data: JSON.parse(JSON.stringify({
        sale: saleData,
        items: itemsResult,
      })),
    }
  } catch (error) {
    console.error("Get sale details error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

// FIXED addSale function with proper partial payment support for credit sales
export async function addSale(saleData: any) {
  let saleId: number | null = null

  try {
    console.log("Adding sale with data:", JSON.stringify(saleData, null, 2))

    // Calculate totals once
    const subtotal = saleData.items.reduce(
      (sum: number, item: any) => sum + Number.parseFloat(item.price) * Number.parseInt(item.quantity),
      0,
    )
    const discountAmount = Number(saleData.discount) || 0
    const shipping = await buildShippingFieldsForSave(saleData, saleData.deviceId)
    const { courierPaidExtra, expenseCourier, expensePacking } = getShippingAmounts(shipping)
    const productTotal = Math.max(0, subtotal - discountAmount)
    const total = productTotal + courierPaidExtra

    let newOrderStatus = saleData.status || "Completed"
    let newPaymentMethod = saleData.paymentMethod || "UPI"

    const isCod = (m?: string | null) => {
      const s = (m || "").toUpperCase().trim()
      return s === "COD" || s === "CASH ON DELIVERY"
    }

    const hasCodPayment =
      isCod(newPaymentMethod) ||
      (Array.isArray(saleData.payments) && saleData.payments.some((p: any) => isCod(p.paymentMethod)))

    let advanceAmount = 0
    let receivedAmount = 0

    const totalAllocated = Array.isArray(saleData.payments) && saleData.payments.length > 0
      ? saleData.payments.reduce((s: number, p: any) => s + (Number(p.amount) || 0), 0)
      : (Number(saleData.receivedAmount) || 0)

    if (Array.isArray(saleData.payments) && saleData.payments.length > 0) {
      receivedAmount = saleData.payments.reduce((s: number, p: any) => {
        // If COD payment amount fully covers or exceeds total (or totalAllocated >= total), it's uncollected COD
        if (isCod(p.paymentMethod) && total > 0 && totalAllocated >= total) {
          return s
        }
        // Otherwise (e.g. advance paid on COD like ₹656 out of ₹5,600), it's received money
        return s + (Number(p.amount) || 0)
      }, 0)
    } else if (isCod(newPaymentMethod)) {
      advanceAmount = Number(saleData.advanceAmount) || 0
      const recAmt = Number(saleData.receivedAmount) || 0
      receivedAmount = recAmt > 0 && recAmt < total ? recAmt : advanceAmount
    } else {
      receivedAmount = Number(saleData.receivedAmount) || 0
    }

    receivedAmount = Math.min(Math.max(0, receivedAmount), total)
    if (hasCodPayment) {
      advanceAmount = receivedAmount
    }
    let balanceAmount = Math.max(0, total - receivedAmount)

    // Resolve payment status directly from user selection, otherwise default to "Pending"
    const rawStatus = (saleData.paymentStatus || "").toString().trim()
    let newPaymentStatus = "Pending"
    if (/^paid$/i.test(rawStatus) || /^completed$/i.test(rawStatus)) {
      newPaymentStatus = "Paid"
    } else if (/^credit$/i.test(rawStatus)) {
      newPaymentStatus = "Credit"
    } else if (/^cod$/i.test(rawStatus)) {
      newPaymentStatus = "COD"
    } else if (/^partial$/i.test(rawStatus)) {
      newPaymentStatus = "Partial"
    } else if (/^pending$/i.test(rawStatus)) {
      newPaymentStatus = "Pending"
    } else if (rawStatus) {
      newPaymentStatus = rawStatus
    } else {
      newPaymentStatus = "Pending"
    }

    // 1. Ensure Payment Status and amounts are consistent based on selected status
    if (newOrderStatus.toLowerCase() !== "cancelled") {
      if (newPaymentStatus === "Paid") {
        receivedAmount = total
        balanceAmount = 0
      } else if (newPaymentStatus === "Credit" || newPaymentStatus === "COD" || newPaymentStatus === "Pending") {
        receivedAmount = 0
        balanceAmount = total
      } else if (newPaymentStatus === "Partial") {
        if (receivedAmount >= total && total > 0) {
          newPaymentStatus = "Paid"
          receivedAmount = total
          balanceAmount = 0
        } else {
          receivedAmount = Math.min(Math.max(0, receivedAmount), total)
          balanceAmount = Math.max(0, total - receivedAmount)
        }
      }
    }

    // Validate customer: customer is required for all sales orders
    const hasCustomer = Boolean(
      (saleData.customerId && Number(saleData.customerId) > 0) ||
      (typeof saleData.customerNameOverride === "string" && saleData.customerNameOverride.trim().length > 0) ||
      (typeof saleData.customerName === "string" && saleData.customerName.trim().length > 0)
    )
    if (!hasCustomer) {
      let errorMsg = "Please select a customer for the sale."
      if (newPaymentStatus.toLowerCase() === "credit") {
        errorMsg = "Please select a customer for a credit sale."
      } else if (newPaymentStatus.toLowerCase() === "partial") {
        errorMsg = "Please select a customer for a partial sale."
      } else if (newPaymentStatus.toLowerCase() === "pending") {
        errorMsg = "Please select a customer for a pending sale."
      } else if (newPaymentStatus.toLowerCase() === "cod") {
        errorMsg = "Please select a customer for a COD sale."
      } else if (newPaymentStatus.toLowerCase() === "paid" || newPaymentStatus.toLowerCase() === "completed") {
        errorMsg = "Please select a customer for a paid sale."
      }
      return { success: false, message: errorMsg }
    }

    // 2. Automatically derive Sales Status from actual payment state
    if (newOrderStatus.toLowerCase() !== "cancelled") {
      if (newPaymentStatus.toLowerCase() === "paid") {
        newOrderStatus = "Completed"
      } else if (newPaymentStatus.toLowerCase() === "credit") {
        newOrderStatus = "Credit"
      } else if (newPaymentStatus.toLowerCase() === "partial") {
        newOrderStatus = "Partial"
      } else {
        newOrderStatus = "Pending"
      }
    }

    // Whenever creating an order the Delivery status will be in Pending by default
    if (!shipping.delivery_status || shipping.delivery_status === "Paid" || shipping.delivery_status === "Pickup") {
      shipping.delivery_status = "Pending";
    }

    const saleResult = await sql`
      INSERT INTO sales (
        customer_id, customer_name_override, customer_phone_override, created_by, total_amount, status, payment_status, sale_date,
        device_id, payment_method, discount, received_amount, staff_id, sale_type,
        fulfillment_type, delivery_status, courier_partner_id, courier_service_id, courier_service_name,
        packaging_type_id, packaging_type_name,
        tracking_id, shipping_address, shipping_city, shipping_district, shipping_state, shipping_street, shipping_landmark, shipping_address_type, shipping_pincode, weight_kg, length_cm, width_cm, height_cm,
        courier_paid_extra, expense_courier, expense_packing, shipped_at, delivered_at, shipping_notes,
        advance_amount, balance_amount, is_pos_updated, type_of_sale, is_ready_to_ship, ready_to_ship_at
      )
      VALUES (
        ${saleData.customerId || null},
        ${saleData.customerName || saleData.customerNameOverride || null},
        ${saleData.customerPhone || saleData.customerPhoneOverride || null},
        ${saleData.userId},
        ${total},
        ${newOrderStatus},
        ${newPaymentStatus},
        ${saleData.saleDate || new Date()},
        ${saleData.deviceId},
        ${saleData.paymentMethod || "UPI"},
        ${discountAmount},
        ${receivedAmount},
        ${saleData.staffId || null},
        ${saleData.saleType || (shipping.fulfillment_type === "ship" || shipping.tracking_id ? "job_card" : "product")},
        ${shipping.fulfillment_type},
        ${shipping.delivery_status},
        ${shipping.courier_partner_id},
        ${shipping.courier_service_id},
        ${shipping.courier_service_name},
        ${shipping.packaging_type_id},
        ${shipping.packaging_type_name},
        ${shipping.tracking_id},
        ${shipping.shipping_address},
        ${shipping.shipping_city},
        ${shipping.shipping_district},
        ${shipping.shipping_state},
        ${shipping.shipping_street},
        ${shipping.shipping_landmark},
        ${shipping.shipping_address_type},
        ${shipping.shipping_pincode},
        ${shipping.weight_kg},
        ${shipping.length_cm},
        ${shipping.width_cm},
        ${shipping.height_cm},
        ${shipping.courier_paid_extra},
        ${shipping.expense_courier},
        ${shipping.expense_packing},
        ${shipping.shipped_at},
        ${shipping.delivered_at},
        ${shipping.shipping_notes},
        ${advanceAmount},
        ${balanceAmount},
        false,
        ${saleData.typeOfSale || 'walk in'},
        ${["packed", "sent", "direct", "shipped", "shipping", "delivered"].includes((shipping.delivery_status || "").trim().toLowerCase())},
        ${["packed", "sent", "direct", "shipped", "shipping", "delivered"].includes((shipping.delivery_status || "").trim().toLowerCase()) ? new Date() : null}
      )
      RETURNING id
    `

    const sale = saleResult[0]
    saleId = sale.id

    if (shipping.delivery_status) {
      try {
        await sql`
          INSERT INTO tracking_events (
            sale_id, tracking_id, status, location, description, event_at, created_at
          ) VALUES (
            ${saleId}, ${shipping.tracking_id || null}, ${shipping.delivery_status}, ${shipping.shipping_city || "Unknown Location"}, ${"Order " + shipping.delivery_status}, NOW(), NOW()
          )
        `
      } catch (eventErr) {
        console.warn("Could not insert tracking event on createSale:", eventErr)
      }
    }
    if (saleData.customerId && shipping) {
      try {
        await syncCustomerShippingAddress(saleData.customerId, shipping)
      } catch (addrSyncErr) {
        console.warn("Could not sync customer shipping address on addSale:", addrSyncErr)
      }
    }

    // Save payment records into transaction_payments (only when money was actually received)
    try {
      if (newPaymentStatus !== "Pending" && newPaymentStatus !== "Credit") {
        if (Array.isArray(saleData.payments) && saleData.payments.length > 0) {
          for (const p of saleData.payments) {
            const amt = Number(p.amount) || 0
            if (amt > 0) {
              await sql`
                INSERT INTO transaction_payments (
                  sale_id, payment_method, amount, reference_number, notes, payment_date
                ) VALUES (
                  ${saleId}, ${p.paymentMethod || "UPI"}, ${amt}, ${p.referenceNumber || null}, ${p.notes || null}, ${saleData.saleDate || new Date()}
                )
              `
            }
          }
        } else {
          const amt = hasCodPayment ? total : (receivedAmount > 0 ? receivedAmount : total)
          if (amt > 0) {
            await sql`
              INSERT INTO transaction_payments (
                sale_id, payment_method, amount, payment_date
              ) VALUES (
                ${saleId}, ${newPaymentMethod}, ${amt}, ${saleData.saleDate || new Date()}
              )
            `
          }
        }
      }
    } catch (tpErr) {
      console.warn("Could not insert transaction_payments for sale:", tpErr)
    }

    // Insert sale items individually and update stock with improved validation
    const saleItems = []
    for (const item of saleData.items) {
      // Validate that the product/service exists before inserting
      let itemExists = false
      let isService = false
      let itemName = "Unknown Item"

      try {
        // Check if it's a product first
        const productCheck = await sql`SELECT id, name FROM products WHERE id = ${item.productId}`
        if (productCheck.length > 0) {
          itemExists = true
          isService = false
          itemName = productCheck[0].name
        } else {
          // Check if it's a service
          const serviceCheck = await sql`SELECT id, name FROM services WHERE id = ${item.productId}`
          if (serviceCheck.length > 0) {
            itemExists = true
            isService = true
            itemName = serviceCheck[0].name
          }
        }
      } catch (checkError) {
        console.error("Error checking product/service existence:", checkError)
      }

      if (!itemExists) {
        await sql`DELETE FROM sale_items WHERE sale_id = ${saleId}`
        await sql`DELETE FROM sales WHERE id = ${saleId}`
        return {
          success: false,
          message: `Item with ID ${item.productId} not found in products or services`,
        }
      }

      let variantId = item.variantId || item.productVariantId || item.product_variant_id || null
      const requestedBatchId = item.batchId || item.batch_id || null

      if (!variantId && !isService) {
        const defaultVariant = await sql`
          SELECT id FROM product_variants WHERE product_id = ${item.productId} ORDER BY id ASC LIMIT 1
        `
        if (defaultVariant.length > 0) {
          variantId = defaultVariant[0].id
        }
      }

      // Check if product is batch managed
      let isBatchManaged = false
      if (!isService) {
        const prodData = await sql`SELECT is_batch_managed FROM products WHERE id = ${item.productId}`
        if (prodData.length > 0) {
          isBatchManaged = prodData[0].is_batch_managed
        }
      }

      let allocations: {batchId: number | null, quantity: number, costPrice?: number, sellingPrice?: number}[] = Array.isArray(item.allocations) && item.allocations.length > 0 ? item.allocations : []
      let remainingQty = Number(item.quantity)

      if (allocations.length === 0) {
        if (isService || !isBatchManaged) {
           allocations.push({ batchId: requestedBatchId, quantity: remainingQty })
        } else {
           if (requestedBatchId) {
              allocations.push({ batchId: requestedBatchId, quantity: remainingQty })
              remainingQty = 0
           } else {
              const availableBatches = await sql`
                SELECT pb.id, pbds.stock, pb.cost_price, pb.selling_price
                FROM product_batch_device_stock pbds
                JOIN product_batches pb ON pb.id = pbds.batch_id
                WHERE pb.product_variant_id = ${variantId} 
                  AND pbds.device_id = ${saleData.deviceId}
                  AND pbds.stock > 0
                ORDER BY pb.manufacture_date ASC NULLS LAST, pb.created_at ASC
              `
              
              for (const batch of availableBatches) {
                 if (remainingQty <= 0) break
                 const stockAvailable = Number(batch.stock)
                 const qtyFromBatch = Math.min(remainingQty, stockAvailable)
                 allocations.push({ batchId: batch.id, quantity: qtyFromBatch, costPrice: Number(batch.cost_price) || 0, sellingPrice: Number(batch.selling_price) || 0 })
                 remainingQty -= qtyFromBatch
              }
              
              if (remainingQty > 0) {
                 allocations.push({ batchId: null, quantity: remainingQty })
              }
           }
        }
      }

      // Allocation input may come from an older client or a crafted request.
      // Enforce the Product -> Variant -> Batch boundary on the server too.
      if (!isService && isBatchManaged) {
        for (const allocation of allocations) {
          if (!allocation.batchId || allocation.quantity <= 0) continue
          const batch = await sql`
            SELECT pb.id FROM product_batches pb
            JOIN product_variants pv ON pv.id = pb.product_variant_id
            WHERE pb.id = ${allocation.batchId}
              AND pv.product_id = ${item.productId}
              AND pb.product_variant_id = ${variantId}
          `
          if (batch.length === 0) {
            throw new Error("Selected batch does not belong to the selected product variant")
          }
        }
      }

      const hasCostColumn = true
      const hasNotesColumn = true

      // Compute weighted average unit cost from FIFO batch allocations for batch-managed products
      let resolvedItemCost = Number(item.cost || 0)
      if (!isService && isBatchManaged && allocations.length > 0 && Number(item.quantity) > 0) {
        const totalAllocatedCost = allocations.reduce(
          (sum, alloc) => sum + Number(alloc.quantity || 0) * Number(alloc.costPrice ?? item.cost ?? 0),
          0
        )
        if (totalAllocatedCost > 0) {
          resolvedItemCost = Number((totalAllocatedCost / Number(item.quantity)).toFixed(4))
        }
      }

      try {
        let itemResult
        if (hasCostColumn && hasNotesColumn) {
          itemResult = await sql`
            INSERT INTO sale_items (sale_id, product_id, product_variant_id, batch_id, quantity, price, cost, notes)
            VALUES (${saleId}, ${item.productId}, ${variantId || null}, ${requestedBatchId || null}, ${item.quantity}, ${item.price}, ${resolvedItemCost}, ${item.notes || ""})
            RETURNING *
          `
        } else if (hasCostColumn) {
          itemResult = await sql`
            INSERT INTO sale_items (sale_id, product_id, product_variant_id, batch_id, quantity, price, cost)
            VALUES (${saleId}, ${item.productId}, ${variantId || null}, ${requestedBatchId || null}, ${item.quantity}, ${item.price}, ${resolvedItemCost})
            RETURNING *
          `
        } else {
          itemResult = await sql`
            INSERT INTO sale_items (sale_id, product_id, product_variant_id, batch_id, quantity, price)
            VALUES (${saleId}, ${item.productId}, ${variantId || null}, ${requestedBatchId || null}, ${item.quantity}, ${item.price})
            RETURNING *
          `
        }

        const insertedItemId = itemResult[0].id
        itemResult[0].product_name = itemName
        itemResult[0].item_type = isService ? "service" : "product"
        saleItems.push(itemResult[0])

        for (const alloc of allocations) {
          if (alloc.quantity <= 0) continue;
          
          if (!isService && isBatchManaged) {
            await sql`
              INSERT INTO sale_batch_allocations (sale_item_id, batch_id, quantity, cost_price, selling_price)
              VALUES (${insertedItemId}, ${alloc.batchId}, ${alloc.quantity}, ${alloc.costPrice || item.cost || 0}, ${alloc.sellingPrice || item.price})
            `
          }

          const isNowDeducted = await isSaleStockDeducted(saleData.status || newOrderStatus, shipping.delivery_status, shipping.fulfillment_type)

          if (saleData.status !== "Cancelled" && !isService && isNowDeducted) {
            const stockResult = await updateProductStock(item.productId, variantId, alloc.batchId, alloc.quantity, "subtract", saleData.deviceId)
            if (stockResult.success) {
              await createStockHistoryEntry(
                item.productId,
                variantId,
                alloc.batchId,
                "sale_deducted",
                -alloc.quantity,
                saleId,
                "sale",
                saleData.deviceId,
                `Sale #${saleId} created - stock deducted`
              )
            } else {
              console.warn(`Stock update warning for product ${itemName}:`, stockResult.message)
            }
          }
        }
        console.log(`Successfully added ${isService ? "service" : "product"}: ${itemName} (ID: ${item.productId})`)
      } catch (insertError) {
        console.error("Error inserting sale item:", insertError)
        await sql`DELETE FROM sale_items WHERE sale_id = ${saleId}`
        await sql`DELETE FROM sales WHERE id = ${saleId}`
        return {
          success: false,
          message: `Failed to add item to sale: ${insertError instanceof Error ? insertError.message : "Unknown error"}`,
        }
      }
    }

    // Determine sale type - check if any items are services
    let saleType = "product"
    try {
      const serviceCheck = await sql`
        SELECT COUNT(*) as service_count
        FROM sale_items si
        WHERE si.sale_id = ${saleId}
        AND EXISTS (SELECT 1 FROM services s WHERE s.id = si.product_id)
      `

      if (serviceCheck[0]?.service_count > 0) {
        saleType = "service"
      }

      await sql`
        UPDATE sales 
        SET sale_type = ${saleType}
        WHERE id = ${saleId}
      `
    } catch (err) {
      console.log("Error determining sale type, defaulting to product type")
    }

    // Calculate COGS using the actual wholesale prices from the sale items
    const cogsAmount = await calculateCOGS(saleData.items)

    // Record simplified accounting transaction with new logic
    try {
      console.log("Recording accounting transaction for sale:", saleId, "with status:", newPaymentStatus)

      const accountingResult = await recordSaleTransaction({
        saleId: sale.id,
        totalAmount: total,
        cogsAmount,
        receivedAmount,
        outstandingAmount: balanceAmount,
        status: newPaymentStatus,
        paymentMethod: saleData.paymentMethod || "UPI",
        deviceId: saleData.deviceId,
        userId: saleData.userId,
        customerId: saleData.customerId,
        saleDate: new Date(saleData.saleDate || new Date()),
        productCreditAmount: productTotal,
        payments: saleData.payments,
      })

      console.log("Accounting transaction result:", accountingResult)

      if (!accountingResult.success) {
        console.error("Failed to record accounting transaction:", accountingResult.error)
      }

      const shippingAccountingResult = await syncSaleShippingTransactions({
        saleId: sale.id,
        deviceId: saleData.deviceId,
        userId: saleData.userId,
        saleDate: new Date(saleData.saleDate || new Date()),
        paymentMethod: saleData.paymentMethod || "UPI",
        status: newPaymentStatus,
        fulfillmentType: shipping.fulfillment_type,
        courierPaidExtra,
        expenseCourier,
        expensePacking,
        receivedAmount,
        totalAmount: total,
        productCreditAmount: productTotal,
      })

      if (!shippingAccountingResult.success) {
        console.error("Failed to record shipping accounting:", shippingAccountingResult.error)
      }
    } catch (accountingError) {
      console.error("Error recording accounting transaction:", accountingError)
      // Don't fail the sale if accounting fails, but log the detailed error
      if (accountingError instanceof Error) {
        console.error("Accounting error details:", {
          message: accountingError.message,
          stack: accountingError.stack,
          saleData: {
            saleId,
            deviceId: saleData.deviceId,
            userId: saleData.userId,
            totalAmount: total,
          },
        })
      }
    }

    try {
      revalidatePath("/dashboard")
    } catch (_) {}

    console.log(`Sale ${saleId} created successfully with ${saleItems.length} items (${saleType} sale)`)
    console.log(`Sale financial summary: Total=${total}, Received=${receivedAmount}, Outstanding=${balanceAmount}, Status=${saleData.paymentStatus}`)

    return {
      success: true,
      message: "Sale added successfully",
      data: {
        sale: {
          ...sale,
          is_pos_updated: false,
          discount: discountAmount,
          received_amount: receivedAmount,
          outstanding_amount: balanceAmount,
        },
        items: saleItems,
      },
    }
  } catch (error) {
    if (saleId) {
      try {
        await sql`DELETE FROM sale_items WHERE sale_id = ${saleId}`
        await sql`DELETE FROM sales WHERE id = ${saleId}`
      } catch (cleanupError) {
        console.error("Failed to clean up partial sale:", cleanupError)
      }
    }

    console.error("Database query error:", error)
    return {
      success: false,
      message: `Database error: ${error instanceof Error ? error.message : "Unknown error"}. Please try again later.`,
    }
  }
}

// CORRECTED Helper function to calculate all changes in one place
function calculateSaleChanges(
  original: any,
  newData: any,
  originalItems: any[],
  newItems: any[],
  shipping?: ReturnType<typeof normalizeSaleShippingInput>,
) {
  const subtotal = newData.items.reduce(
    (sum: number, item: any) => sum + Number.parseFloat(item.price) * Number.parseInt(item.quantity),
    0,
  )
  const newDiscountAmount = Number(newData.discount) || 0
  const courierPaidExtra = Number(shipping?.courier_paid_extra) || 0
  const productTotal = Math.max(0, subtotal - newDiscountAmount)
  const newTotal = productTotal + courierPaidExtra

  // Use explicit paymentStatus if provided, otherwise fallback to "Paid"
  let newOrderStatus = newData.status || original.status || "Completed"
  let newPaymentMethod = newData.paymentMethod || original.payment_method || "UPI"
  let newPaymentStatus = newData.paymentStatus || original.payment_status || "Paid"
  
  const isCodMethod = (m?: string | null) => {
    const s = (m || "").toUpperCase().trim()
    return s === "COD" || s === "CASH ON DELIVERY"
  }

  const hasCodPayment =
    isCodMethod(newPaymentMethod) ||
    (Array.isArray(newData.payments) && newData.payments.some((p: any) => isCodMethod(p.paymentMethod)))

  const isMarkedPaid =
    String(newPaymentStatus || "").toLowerCase() === "paid" ||
    String(newPaymentStatus || "").toLowerCase() === "completed"

  let advanceAmount = 0
  let newReceivedAmount = 0
  let balanceAmount = 0

  const totalAllocated = Array.isArray(newData.payments) && newData.payments.length > 0
    ? newData.payments.reduce((s: number, p: any) => s + (Number(p.amount) || 0), 0)
    : (Number(newData.receivedAmount) || 0)

  if (Array.isArray(newData.payments) && newData.payments.length > 0) {
    newReceivedAmount = newData.payments.reduce((s: number, p: any) => {
      // If COD payment is uncollected (full amount selected as COD method but paymentStatus is not Paid)
      if (isCodMethod(p.paymentMethod) && newTotal > 0 && totalAllocated >= newTotal && !isMarkedPaid) {
        return s
      }
      return s + (Number(p.amount) || 0)
    }, 0)
    if (isCodMethod(newPaymentMethod)) {
      advanceAmount = newReceivedAmount
    }
  } else if (isCodMethod(newPaymentMethod) && !isMarkedPaid) {
    const recAmt = Number(newData.receivedAmount) || 0
    const advAmt = Number(newData.advanceAmount) || 0
    if (newData.receivedAmount !== undefined) {
      newReceivedAmount = recAmt
      advanceAmount = recAmt
    } else {
      newReceivedAmount = advAmt
      advanceAmount = advAmt
    }
  } else {
    newReceivedAmount = Number(newData.receivedAmount) || 0
  }

  if (newReceivedAmount < 0) {
    throw new Error("Received amount cannot be negative")
  }

  newReceivedAmount = Math.min(newReceivedAmount, newTotal)
  balanceAmount = Math.max(0, newTotal - newReceivedAmount)

  if (newOrderStatus.toLowerCase() !== "cancelled") {
    if (newPaymentStatus.toLowerCase() === "paid" || newPaymentStatus.toLowerCase() === "completed" || isMarkedPaid) {
      newPaymentStatus = "Paid"
      newOrderStatus = "Completed"
      newReceivedAmount = newTotal
      balanceAmount = 0
    } else if (newPaymentStatus.toLowerCase() === "pending") {
      newPaymentStatus = "Pending"
      newOrderStatus = "Pending"
      newReceivedAmount = 0
      balanceAmount = newTotal
    } else if (newPaymentStatus.toLowerCase() === "credit") {
      newPaymentStatus = "Credit"
      newOrderStatus = "Credit"
      newReceivedAmount = 0
      balanceAmount = newTotal
    } else if (newPaymentStatus.toLowerCase() === "cod") {
      newPaymentStatus = "COD"
      newOrderStatus = "Pending"
      newReceivedAmount = 0
      balanceAmount = newTotal
    } else if (newPaymentStatus.toLowerCase() === "partial") {
      newPaymentStatus = "Partial"
      newOrderStatus = "Partial"
      balanceAmount = Math.max(0, newTotal - newReceivedAmount)
    } else if (newReceivedAmount > 0 && newReceivedAmount < newTotal) {
      newPaymentStatus = "Partial"
      newOrderStatus = "Partial"
    } else {
      newPaymentStatus = "Pending"
      newOrderStatus = "Pending"
      newReceivedAmount = 0
      balanceAmount = newTotal
    }
  }

  // Preserve tracking ID if not provided in update but exists in DB
  if (shipping && !shipping.tracking_id && original.tracking_id) {
    shipping.tracking_id = original.tracking_id
  }

  const originalSubtotal = originalItems.reduce(
    (sum: number, item: any) => sum + Number(item.price) * Number(item.quantity),
    0,
  )
  const originalCourierExtra =
    original.fulfillment_type === "ship" ? Number(original.courier_paid_extra) || 0 : 0
  const originalProductTotal = Number(original.total_amount) - originalCourierExtra
  const originalDiscountAmount = Math.max(0, originalSubtotal - originalProductTotal)

  let outstandingAmount = balanceAmount

  // 1. Ensure Payment Status and amounts are consistent
  if (
    newPaymentStatus.toLowerCase() === "paid" ||
    newPaymentStatus.toLowerCase() === "completed" ||
    (newTotal > 0 && newReceivedAmount >= newTotal && !hasCodPayment)
  ) {
    if (newOrderStatus.toLowerCase() !== "cancelled") {
      newPaymentStatus = "Paid"
      newReceivedAmount = newTotal
      outstandingAmount = 0
      balanceAmount = 0
    }
  } else if (newPaymentStatus.toLowerCase() === "pending") {
    newPaymentStatus = "Pending"
    newReceivedAmount = 0
    outstandingAmount = newTotal
    balanceAmount = newTotal
  } else if (newPaymentStatus.toLowerCase() === "credit") {
    newPaymentStatus = "Credit"
    newReceivedAmount = 0
    outstandingAmount = newTotal
    balanceAmount = newTotal
  } else if (newPaymentStatus.toLowerCase() === "partial") {
    newPaymentStatus = "Partial"
    if (newReceivedAmount >= newTotal && newTotal > 0) {
      newPaymentStatus = "Paid"
      newReceivedAmount = newTotal
      outstandingAmount = 0
      balanceAmount = 0
    } else if (newReceivedAmount <= 0) {
      newPaymentStatus = "Pending"
      newReceivedAmount = 0
      outstandingAmount = newTotal
      balanceAmount = newTotal
    } else {
      outstandingAmount = Math.max(0, newTotal - newReceivedAmount)
      balanceAmount = Math.max(0, newTotal - newReceivedAmount)
    }
  }

  // 2. Automatically derive Sales Status from actual payment state
  if (newOrderStatus.toLowerCase() !== "cancelled") {
    if (newPaymentStatus.toLowerCase() === "paid") {
      newOrderStatus = "Completed"
    } else if (newPaymentStatus.toLowerCase() === "credit") {
      newOrderStatus = "Credit"
    } else if (newPaymentStatus.toLowerCase() === "partial") {
      newOrderStatus = "Partial"
    } else {
      newOrderStatus = "Pending"
    }
  }

  if (shipping) {
    if (!shipping.delivery_status) {
      shipping.delivery_status = original.delivery_status || "Pending";
    }
  }

  const origDateObj = new Date(original.sale_date)
  const incomingDateObj = newData.saleDate ? new Date(newData.saleDate) : null
  const isSameCalendarDay = incomingDateObj
    ? origDateObj.toISOString().slice(0, 10) === incomingDateObj.toISOString().slice(0, 10)
    : true
  const resolvedNewDate = incomingDateObj && !isSameCalendarDay ? incomingDateObj : origDateObj

  return {
    dateChanged: origDateObj.getTime() !== resolvedNewDate.getTime(),
    statusChanged: original.status !== newOrderStatus || original.payment_status !== newPaymentStatus,
    totalChanged: Number(original.total_amount) !== newTotal,
    discountChanged: originalDiscountAmount !== newDiscountAmount,
    receivedChanged: Number(original.received_amount || 0) !== newReceivedAmount,
    itemsChanged: JSON.stringify(originalItems) !== JSON.stringify(newItems),

    originalDate: origDateObj,
    newDate: resolvedNewDate,
    originalStatus: original.status,
    newStatus: newOrderStatus,
    originalPaymentStatus: original.payment_status,
    newPaymentStatus: newPaymentStatus,
    originalTotal: Number(original.total_amount),
    newTotal: newTotal,
    originalDiscount: originalDiscountAmount,
    newDiscount: newDiscountAmount,
    originalReceived: Number(original.received_amount || 0),
    newReceived: newReceivedAmount,

    // Product revenue (excludes courier charge collected)
    productTotal,

    // Differences
    totalDiff: newTotal - Number(original.total_amount),
    discountDiff: newDiscountAmount - originalDiscountAmount,
    receivedDiff: newReceivedAmount - Number(original.received_amount || 0),
    outstandingAmount: outstandingAmount,
    advanceAmount,
    balanceAmount,
  }
}

// Helper function to generate comprehensive description
function generateSaleUpdateDescription(saleId: number, changes: any): string {
  const today = new Date().toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  })

  let description = `Sale #${saleId} - Updated on ${today}\n`

  // Add specific changes
  if (changes.dateChanged) {
    description += `Date: ${changes.originalDate.toLocaleDateString("en-GB")} → ${changes.newDate.toLocaleDateString("en-GB")}\n`
  }

  if (changes.statusChanged) {
    description += `Status: ${changes.originalStatus} → ${changes.newStatus}\n`
  }

  if (changes.totalChanged) {
    description += `Total: ${changes.originalTotal} → ${changes.newTotal}\n`
  }

  if (changes.discountChanged) {
    description += `Discount: ${changes.originalDiscount} → ${changes.newDiscount}\n`
  }

  if (changes.receivedChanged) {
    description += `Received: ${changes.originalReceived} → ${changes.newReceived}\n`
  }

  description += `Outstanding: ${changes.outstandingAmount}`

  return description
}

// Helper function to calculate net accounting impact
function calculateNetAccountingImpact(changes: any): { debitAmount: number; creditAmount: number } {
  let debitAmount = 0
  let creditAmount = 0

  // Primary logic: base on received amount difference
  if (changes.receivedDiff > 0) {
    // More money received: CREDIT
    creditAmount = changes.receivedDiff
  } else if (changes.receivedDiff < 0) {
    // Money refunded: DEBIT
    debitAmount = Math.abs(changes.receivedDiff)
  }

  // Special case: if status changed to cancelled, ensure proper refund recording
  if (changes.statusChanged && changes.newStatus.toLowerCase() === "cancelled") {
    // Override with full refund if status changed to cancelled
    debitAmount = changes.originalReceived
    creditAmount = 0
  }

  return { debitAmount, creditAmount }
}

// FIXED updateSale function with proper partial payment support for credit sales
export async function updateSale(saleData: any) {
  try {
    console.log("Updating sale with consolidated approach:", JSON.stringify(saleData, null, 2))

    // 1. Get the original sale
    let originalSale
    if (saleData.deviceId) {
      originalSale = await sql`
        SELECT * FROM sales WHERE id = ${saleData.id} AND device_id = ${saleData.deviceId}
      `
    } else {
      originalSale = await sql`
        SELECT * FROM sales WHERE id = ${saleData.id}
      `
    }

    if (originalSale.length === 0) {
      return { success: false, message: "Sale not found" }
    }

    const original = originalSale[0]
    const shipping = await buildShippingFieldsForSave(saleData, saleData.deviceId || original.device_id, original)

    // Get original sale items for comparison
    const originalItems = await sql`
      SELECT id, product_id, quantity, price FROM sale_items WHERE sale_id = ${saleData.id}
    `

    // Calculate original and new COGS using the sale ID to get actual wholesale prices
    const originalCogs = await calculateCOGS([], saleData.id)
    const newCogs = await calculateCOGS(saleData.items)

    // 2. Calculate all changes in one place
    const changes = calculateSaleChanges(original, saleData, originalItems, saleData.items, shipping)

    // 3. Check if there are any actual changes
    const hasActualChanges =
      changes.dateChanged ||
      changes.statusChanged ||
      changes.totalChanged ||
      changes.discountChanged ||
      changes.receivedChanged ||
      changes.itemsChanged ||
      shippingFieldsChanged(original, shipping)

    if (!hasActualChanges) {
      return {
        success: true,
        message: "No changes detected",
        data: {
          discount: changes.newDiscount,
          received_amount: changes.newReceived,
          outstanding_amount: changes.outstandingAmount,
          tracking_id: original.tracking_id,
          sale_type: original.sale_type,
          original_delivery_status: original.delivery_status,
        },
      }
    }

    // 4. CORRECTED: Validate received amount for credit/partial sales with proper logic
    const isCreditOrPartial = changes.newPaymentStatus.toLowerCase() === "credit" || changes.newPaymentStatus.toLowerCase() === "partial"

    if (isCreditOrPartial && changes.newReceived > changes.newTotal) {
      return {
        success: false,
        message: `Received amount (${changes.newReceived}) cannot be greater than total amount (${changes.newTotal})`,
      }
    }
    
    const isJobCard = original.sale_type === "job_card" || String(original.tracking_id || "").startsWith("JC-") || String(original.tracking_id || "").startsWith("DOD")
    const hasUpdateCustomer = Boolean(
      (saleData.customerId && Number(saleData.customerId) > 0) ||
      (typeof saleData.customerNameOverride === "string" && saleData.customerNameOverride.trim().length > 0) ||
      (typeof saleData.customerName === "string" && saleData.customerName.trim().length > 0) ||
      (typeof original.customer_name_override === "string" && original.customer_name_override.trim().length > 0)
    )
    if (!hasUpdateCustomer) {
      let errorMsg = "Please select a customer before updating the sale."
      if (isJobCard) {
        errorMsg = "Please select a customer for the job card."
      } else if (changes.newPaymentStatus.toLowerCase() === "credit") {
        errorMsg = "Please select a customer before updating a credit sale."
      } else if (changes.newPaymentStatus.toLowerCase() === "partial") {
        errorMsg = "Please select a customer before updating a partial sale."
      } else if (changes.newPaymentStatus.toLowerCase() === "pending") {
        errorMsg = "Please select a customer before updating a pending sale."
      } else if (changes.newPaymentStatus.toLowerCase() === "paid" || changes.newPaymentStatus.toLowerCase() === "completed") {
        errorMsg = "Please select a customer before updating a paid sale."
      }
      return {
        success: false,
        message: errorMsg,
      }
    }


    const origDelivery = (original.delivery_status || "").trim().toLowerCase()
    const newDelivery = (shipping.delivery_status || "").trim().toLowerCase()
    const isNewShip = newDelivery === "shipping" || newDelivery === "shipped"
    const isAutoReadyToShip = ["packed", "sent", "direct", "shipped", "shipping", "delivered"].includes(newDelivery)
    const wasShip = origDelivery === "shipping" || origDelivery === "shipped"
    let targetShippingDate = original.shipping_date || null
    if (!wasShip && isNewShip) {
      targetShippingDate = targetShippingDate || new Date()
    }

    const updateSaleRecord = async (tx: any, whereDeviceScoped: boolean) => {
        if (whereDeviceScoped) {
          await tx`
            UPDATE sales 
            SET customer_id = ${saleData.customerId || null},
                customer_name_override = ${saleData.customerName || saleData.customerNameOverride || original.customer_name_override || null},
                customer_phone_override = ${saleData.customerPhone || saleData.customerPhoneOverride || original.customer_phone_override || null},
                total_amount = ${changes.newTotal},
                status = ${changes.newStatus},
                payment_status = ${changes.newPaymentStatus},
                sale_date = ${changes.newDate},
                updated_at = ${new Date()},
                is_pos_updated = true,
                payment_method = ${saleData.paymentMethod || "UPI"},
                discount = ${changes.newDiscount},
                received_amount = ${changes.newReceived},
                staff_id = ${saleData.staffId || null},
                fulfillment_type = ${shipping.fulfillment_type},
                delivery_status = ${shipping.delivery_status},
                logistics_staff_id = CASE WHEN LOWER(TRIM(COALESCE(${shipping.delivery_status}, ''))) IN ('shipped', 'shipping', 'delivered', 'returned') THEN COALESCE(${(await getStaffSession())?.staffId ?? null}, logistics_staff_id) ELSE logistics_staff_id END,
                is_ready_to_ship = CASE WHEN ${isAutoReadyToShip} THEN true ELSE is_ready_to_ship END,
                ready_to_ship_at = CASE WHEN ${isAutoReadyToShip} THEN COALESCE(ready_to_ship_at, NOW()) ELSE ready_to_ship_at END,
                shipping_date = CASE WHEN ${isNewShip} THEN COALESCE(shipping_date, NOW()) ELSE shipping_date END,
                courier_partner_id = ${shipping.courier_partner_id},
                courier_service_id = ${shipping.courier_service_id},
                courier_service_name = ${shipping.courier_service_name},
                packaging_type_id = ${shipping.packaging_type_id},
                packaging_type_name = ${shipping.packaging_type_name},
                tracking_id = ${shipping.tracking_id},
                shipping_address = ${shipping.shipping_address},
                shipping_city = ${shipping.shipping_city},
                shipping_district = ${shipping.shipping_district},
                shipping_state = ${shipping.shipping_state},
                shipping_street = ${shipping.shipping_street},
                shipping_landmark = ${shipping.shipping_landmark},
                shipping_address_type = ${shipping.shipping_address_type},
                shipping_pincode = ${shipping.shipping_pincode},
                weight_kg = ${shipping.weight_kg},
                length_cm = ${shipping.length_cm},
                width_cm = ${shipping.width_cm},
                height_cm = ${shipping.height_cm},
                courier_paid_extra = ${shipping.courier_paid_extra},
                expense_courier = ${shipping.expense_courier},
                expense_packing = ${shipping.expense_packing},
                shipped_at = ${shipping.shipped_at},
                delivered_at = ${shipping.delivered_at},
                shipping_notes = ${shipping.shipping_notes},
                advance_amount = ${changes.advanceAmount},
                balance_amount = ${changes.balanceAmount},
                type_of_sale = COALESCE(${saleData.typeOfSale || null}, type_of_sale)
            WHERE id = ${saleData.id} AND device_id = ${saleData.deviceId}
          `
        } else {
          await tx`
            UPDATE sales 
            SET customer_id = ${saleData.customerId || null},
                customer_name_override = ${saleData.customerName || saleData.customerNameOverride || original.customer_name_override || null},
                customer_phone_override = ${saleData.customerPhone || saleData.customerPhoneOverride || original.customer_phone_override || null},
                total_amount = ${changes.newTotal},
                status = ${changes.newStatus},
                payment_status = ${changes.newPaymentStatus},
                sale_date = ${changes.newDate},
                updated_at = ${new Date()},
                is_pos_updated = true,
                payment_method = ${saleData.paymentMethod || "UPI"},
                discount = ${changes.newDiscount},
                received_amount = ${changes.newReceived},
                staff_id = ${saleData.staffId || null},
                fulfillment_type = ${shipping.fulfillment_type},
                delivery_status = ${shipping.delivery_status},
                logistics_staff_id = CASE WHEN LOWER(TRIM(COALESCE(${shipping.delivery_status}, ''))) IN ('shipped', 'shipping', 'delivered', 'returned') THEN COALESCE(${(await getStaffSession())?.staffId ?? null}, logistics_staff_id) ELSE logistics_staff_id END,
                is_ready_to_ship = CASE WHEN ${isAutoReadyToShip} THEN true ELSE is_ready_to_ship END,
                ready_to_ship_at = CASE WHEN ${isAutoReadyToShip} THEN COALESCE(ready_to_ship_at, NOW()) ELSE ready_to_ship_at END,
                shipping_date = CASE WHEN ${isNewShip} THEN COALESCE(shipping_date, NOW()) ELSE shipping_date END,
                courier_partner_id = ${shipping.courier_partner_id},
                courier_service_id = ${shipping.courier_service_id},
                courier_service_name = ${shipping.courier_service_name},
                packaging_type_id = ${shipping.packaging_type_id},
                packaging_type_name = ${shipping.packaging_type_name},
                tracking_id = ${shipping.tracking_id},
                shipping_address = ${shipping.shipping_address},
                shipping_city = ${shipping.shipping_city},
                shipping_district = ${shipping.shipping_district},
                shipping_state = ${shipping.shipping_state},
                shipping_street = ${shipping.shipping_street},
                shipping_landmark = ${shipping.shipping_landmark},
                shipping_address_type = ${shipping.shipping_address_type},
                shipping_pincode = ${shipping.shipping_pincode},
                weight_kg = ${shipping.weight_kg},
                length_cm = ${shipping.length_cm},
                width_cm = ${shipping.width_cm},
                height_cm = ${shipping.height_cm},
                courier_paid_extra = ${shipping.courier_paid_extra},
                expense_courier = ${shipping.expense_courier},
                expense_packing = ${shipping.expense_packing},
                shipped_at = ${shipping.shipped_at},
                delivered_at = ${shipping.delivered_at},
                shipping_notes = ${shipping.shipping_notes},
                advance_amount = ${changes.advanceAmount},
                balance_amount = ${changes.balanceAmount},
                type_of_sale = COALESCE(${saleData.typeOfSale || null}, type_of_sale)
            WHERE id = ${saleData.id}
          `
        }
      }

    await sql.begin(async (tx: any) => {
      await updateSaleRecord(tx, Boolean(saleData.deviceId))

      if (origDelivery !== newDelivery && shipping.delivery_status) {
        try {
          await tx`
            INSERT INTO tracking_events (
              sale_id, tracking_id, status, location, description, event_at, created_at
            ) VALUES (
              ${saleData.id}, ${shipping.tracking_id || null}, ${shipping.delivery_status}, ${shipping.shipping_city || "Unknown Location"}, ${"Status updated to " + shipping.delivery_status}, NOW(), NOW()
            )
          `
        } catch (eventErr) {
          console.warn("Could not insert tracking event on updateSale:", eventErr)
        }
      }

      // Sync transaction_payments if payments provided
      try {
        await tx`DELETE FROM transaction_payments WHERE sale_id = ${saleData.id}`
        if (changes.newPaymentStatus !== "Pending" && changes.newPaymentStatus !== "Credit") {
          if (Array.isArray(saleData.payments) && saleData.payments.length > 0) {
            for (const p of saleData.payments) {
              const pAmt = Number(p.amount) || 0
              if (pAmt > 0) {
                await tx`
                  INSERT INTO transaction_payments (
                    sale_id, payment_method, amount, reference_number, notes, payment_date
                  ) VALUES (
                    ${saleData.id}, ${p.paymentMethod || "UPI"}, ${pAmt}, ${p.referenceNumber || null}, ${p.notes || null}, ${changes.newDate || new Date()}
                  )
                `
              }
            }
          } else {
            // Reconcile single payment if no payments array is provided (like in POS edit sale)
            const pm = (saleData.paymentMethod || original.payment_method || "").toUpperCase().trim()
            const isCod = pm === "COD" || pm === "CASH ON DELIVERY"
            const tpAmount = isCod ? changes.newTotal : (changes.newReceived > 0 ? changes.newReceived : changes.newTotal)
            if (tpAmount > 0) {
              await tx`
                INSERT INTO transaction_payments (
                  sale_id, payment_method, amount, payment_date
                ) VALUES (
                  ${saleData.id}, ${saleData.paymentMethod || "UPI"}, ${tpAmount}, ${changes.newDate || new Date()}
                )
              `
            }
          }
        }
      } catch (tpUpdateErr) {
        console.warn("Could not sync transaction_payments on updateSale:", tpUpdateErr)
      }

      // 7. Handle sale items updates with MULTI-BATCH logic
      console.log("Updating sale items with multi-batch stock tracking...")

      const wasCancelled = changes.originalStatus.toLowerCase() === "cancelled"
      const isNowCancelled = changes.newStatus.toLowerCase() === "cancelled"
      const wasDeducted = await isSaleStockDeducted(original.status, original.delivery_status, original.fulfillment_type)
      const isNowDeducted = await isSaleStockDeducted(changes.newStatus, shipping.delivery_status, shipping.fulfillment_type)

      console.log("Status change analysis:", {
        wasDeducted,
        wasCancelled,
        isNowDeducted,
        isNowCancelled,
        statusChanged: changes.statusChanged,
      })

      // Fetch all existing sale items and their allocations
      const existingItems = await tx`
        SELECT id, product_id, product_variant_id FROM sale_items WHERE sale_id = ${saleData.id}
      `
      
      const existingAllocations = await tx`
        SELECT sba.*, si.product_id, si.product_variant_id 
        FROM sale_batch_allocations sba 
        JOIN sale_items si ON sba.sale_item_id = si.id 
        WHERE si.sale_id = ${saleData.id}
      `

      // Lines with no allocation rows (job cards, non-batch lines) are not covered by the allocation logic
      // below. Snapshot them now so the stock difference can be applied after the lines are rewritten.
      const unallocatedBefore = wasDeducted && !wasCancelled
        ? await getSaleStockLines(saleData.id, tx, true)
        : new Map()

      const stockDeviceId = Number(original.device_id || saleData.deviceId || 0)

      const stockHistoryDeltas = new Map<
        string,
        { productId: number; variantId: number | null; batchId: number | null; delta: number }
      >()
      const addStockHistoryDelta = (
        productId: number,
        variantId: number | null,
        batchId: number | null,
        delta: number
      ) => {
        const key = `${productId}:${variantId ?? ""}:${batchId ?? ""}`
        const existing = stockHistoryDeltas.get(key)
        if (existing) {
          existing.delta += delta
        } else {
          stockHistoryDeltas.set(key, { productId, variantId, batchId, delta })
        }
      }

      // RESTORE STOCK: If the sale WAS deducted, we restore all allocated stock back to inventory
      if (wasDeducted) {
        console.log("Restoring stock from previous allocations...")
        for (const alloc of existingAllocations) {
          const stockResult = await updateProductStock(
            alloc.product_id, 
            alloc.product_variant_id, 
            alloc.batch_id, 
            alloc.quantity, 
            "add", 
            stockDeviceId,
            tx
          )
          if (stockResult.success) {
            addStockHistoryDelta(
              alloc.product_id,
              alloc.product_variant_id ?? null,
              alloc.batch_id ?? null,
              Number(alloc.quantity)
            )
          }
        }
      }

      // DELETE old allocations (we will recreate them)
      if (existingItems.length > 0) {
        await tx`DELETE FROM sale_batch_allocations WHERE sale_item_id IN (SELECT id FROM sale_items WHERE sale_id = ${saleData.id})`
      }

      const processedItemIds = new Set()

      // Process items (UPDATE existing, INSERT new)
      for (const item of saleData.items) {
        const variantId = item.variantId || item.productVariantId || item.product_variant_id || null
        let resolvedVariantId = variantId
        
        if (!resolvedVariantId) {
          const defaultVariant = await tx`
            SELECT id FROM product_variants WHERE product_id = ${item.productId} ORDER BY id ASC LIMIT 1
          `
          if (defaultVariant.length > 0) {
            resolvedVariantId = defaultVariant[0].id
          }
        }

        let insertedItemId = item.id;
        
        if (item.id) {
          // Update existing item
          await tx`
            UPDATE sale_items SET
              product_id = ${item.productId},
              product_variant_id = ${resolvedVariantId || null},
              batch_id = null,
              quantity = ${item.quantity},
              price = ${item.price},
              cost = ${item.cost || 0},
              notes = ${item.notes || ""}
            WHERE id = ${item.id}
          `
          processedItemIds.add(item.id)
        } else {
          // Insert new item
          const itemResult = await tx`
            INSERT INTO sale_items (
              sale_id, product_id, product_variant_id, batch_id, quantity, price, cost, notes
            ) VALUES (
              ${saleData.id}, ${item.productId}, ${resolvedVariantId || null}, null, ${item.quantity}, ${item.price}, ${item.cost || 0}, ${item.notes || ""}
            ) RETURNING id
          `
          insertedItemId = itemResult[0].id;
        }

        // Check if item is batch-managed
        let isBatchManaged = false
        if (item.productId) {
          const prodData = await tx`SELECT is_batch_managed FROM products WHERE id = ${item.productId}`
          if (prodData.length > 0) {
            isBatchManaged = prodData[0].is_batch_managed
          }
        }

        // RE-ALLOCATE: Always create new allocations. Deduct stock if it is currently DEDUCTED (Shipped/Delivered).
        if (!isNowCancelled) {
          const targetQty = Number(item.quantity) || 0;
          let allocations = Array.isArray(item.allocations) ? [...item.allocations] : [];
          const allocSum = allocations.reduce((s: number, a: any) => s + (Number(a.quantity) || 0), 0);

          // If allocations don't match item quantity, reconcile them!
          if (targetQty > 0) {
            if (allocations.length > 0) {
              if (allocSum < targetQty) {
                // Add the difference to the last allocation so full quantity is accounted for
                allocations[allocations.length - 1].quantity = Number(allocations[allocations.length - 1].quantity) + (targetQty - allocSum);
              } else if (allocSum > targetQty) {
                // Trim excess allocations from the end
                let toRemove = allocSum - targetQty;
                for (let i = allocations.length - 1; i >= 0 && toRemove > 0; i--) {
                  const deduct = Math.min(Number(allocations[i].quantity), toRemove);
                  allocations[i].quantity -= deduct;
                  toRemove -= deduct;
                }
                allocations = allocations.filter((a: any) => Number(a.quantity) > 0);
              }
            } else {
              // No allocations provided by client: check if item had a previous batch allocation or if item has batchId
              const prevAlloc = existingAllocations.find((ea: any) => Number(ea.sale_item_id) === Number(item.id));
              const batchToUse = item.batchId || (prevAlloc ? prevAlloc.batch_id : null);
              if (batchToUse) {
                allocations = [{
                  batchId: Number(batchToUse),
                  quantity: targetQty,
                  costPrice: prevAlloc?.cost_price || item.cost || 0,
                  sellingPrice: prevAlloc?.selling_price || item.price || 0,
                }];
              } else if (isBatchManaged) {
                // Auto-allocate from available batches FIFO (same as addSale)
                const availableBatches = await tx`
                  SELECT pb.id, pbds.stock, pb.cost_price, pb.selling_price
                  FROM product_batch_device_stock pbds
                  JOIN product_batches pb ON pb.id = pbds.batch_id
                  WHERE pb.product_variant_id = ${resolvedVariantId} 
                    AND pbds.device_id = ${stockDeviceId}
                    AND pbds.stock > 0
                  ORDER BY pb.manufacture_date ASC NULLS LAST, pb.created_at ASC
                `
                let remainingQty = targetQty
                for (const batch of availableBatches) {
                  if (remainingQty <= 0) break
                  const stockAvailable = Number(batch.stock)
                  const qtyFromBatch = Math.min(remainingQty, stockAvailable)
                  allocations.push({
                    batchId: batch.id,
                    quantity: qtyFromBatch,
                    costPrice: Number(batch.cost_price) || 0,
                    sellingPrice: Number(batch.selling_price) || 0,
                  })
                  remainingQty -= qtyFromBatch
                }
                if (remainingQty > 0) {
                  allocations.push({ batchId: null, quantity: remainingQty })
                }
              }
            }
          }
          
          if (targetQty > 0 && isBatchManaged && allocations.length > 0) {
            const totalAllocatedCost = allocations.reduce(
              (sum: number, alloc: any) => sum + Number(alloc.quantity || 0) * Number(alloc.costPrice ?? item.cost ?? 0),
              0
            )
            if (totalAllocatedCost > 0) {
              const resolvedItemCost = Number((totalAllocatedCost / targetQty).toFixed(4))
              await tx`UPDATE sale_items SET cost = ${resolvedItemCost} WHERE id = ${insertedItemId}`
            }
          }

          for (const alloc of allocations) {
            if (alloc.quantity <= 0 || !alloc.batchId) continue;
            const batch = await tx`
              SELECT pb.id FROM product_batches pb
              JOIN product_variants pv ON pv.id = pb.product_variant_id
              WHERE pb.id = ${alloc.batchId}
                AND pv.product_id = ${item.productId}
                AND pb.product_variant_id = ${resolvedVariantId}
            `
            if (batch.length === 0) {
              console.warn(`Batch ${alloc.batchId} does not belong to variant ${resolvedVariantId}, skipping allocation row`)
              continue;
            }
            
            // Insert allocation
            await tx`
              INSERT INTO sale_batch_allocations (sale_item_id, batch_id, quantity, cost_price, selling_price)
              VALUES (${insertedItemId}, ${alloc.batchId}, ${alloc.quantity}, ${alloc.costPrice || item.cost || 0}, ${alloc.sellingPrice || item.price})
            `
            
            // Deduct stock if applicable
            if (isNowDeducted) {
              const stockResult = await updateProductStock(
                item.productId, 
                resolvedVariantId, 
                alloc.batchId, 
                alloc.quantity, 
                "subtract", 
                stockDeviceId,
                tx
              )
              
              if (stockResult.success) {
                addStockHistoryDelta(
                  item.productId,
                  resolvedVariantId ?? null,
                  alloc.batchId ?? null,
                  -Number(alloc.quantity)
                )
              }
            }
          }
        }
      }

      // Handle deleted items
      for (const item of existingItems) {
        if (!processedItemIds.has(item.id)) {
          await tx`DELETE FROM sale_items WHERE id = ${item.id}`
        }
      }

      // Record net stock history only for items whose quantity actually changed
      for (const entry of stockHistoryDeltas.values()) {
        if (entry.delta === 0) continue
        const type = entry.delta > 0 ? "sale_edited_restored" : "sale_edited_deducted"
        const note =
          entry.delta > 0
            ? `Sale #${saleData.id} edited - stock restored (+${entry.delta})`
            : `Sale #${saleData.id} edited - stock deducted (${entry.delta})`
        await createStockHistoryEntry(
          entry.productId,
          entry.variantId,
          entry.batchId,
          type,
          entry.delta,
          saleData.id,
          "sale",
          stockDeviceId,
          note,
          tx
        )
      }

      // Apply the stock change for allocation-less lines: deducted -> deducted moves only the quantity
      // difference, pending -> deducted deducts the lines once, deducted -> pending/cancelled restores them.
      {
        const unallocatedAfter = isNowDeducted && !isNowCancelled
          ? await getSaleStockLines(saleData.id, tx, true)
          : new Map()
        await applyStockDelta(
          saleData.id,
          stockDeviceId,
          unallocatedBefore,
          unallocatedAfter,
          `Sale #${saleData.id} updated`,
          tx,
        )
      }

      console.log("Sale items and batch allocations updated successfully")

      // 7.5. Update sale type based on current items
      try {
        if (original.sale_type !== 'job_card') {
          const serviceCheck = await tx`
            SELECT COUNT(*) as service_count
            FROM sale_items si
            WHERE si.sale_id = ${saleData.id}
            AND EXISTS (SELECT 1 FROM services s WHERE s.id = si.product_id)
          `

          const newSaleType = serviceCheck[0]?.service_count > 0 ? "service" : "product"

          await tx`
            UPDATE sales 
            SET sale_type = ${newSaleType}
            WHERE id = ${saleData.id}
          `

          console.log(`Sale type updated to: ${newSaleType} (has ${serviceCheck[0]?.service_count || 0} services)`)
        } else {
          console.log(`Sale type kept as job_card for sale ${saleData.id}`)
        }
      } catch (err) {
        console.log("Error updating sale type:", err)
      }
    })

    if (saleData.customerId && shipping) {
      try {
        await syncCustomerShippingAddress(saleData.customerId, shipping)
      } catch (addrSyncErr) {
        console.warn("Could not sync customer shipping address on updateSale:", addrSyncErr)
      }
    }

      // 8. FIXED: Create accounting entry only if there are actual financial changes
      try {
        // Generate appropriate description for returns
        let adjustmentDescription = `Sale #${saleData.id} updated with changes`

        if (
          changes.statusChanged &&
          changes.originalStatus.toLowerCase() === "completed" &&
          changes.newStatus.toLowerCase() === "cancelled"
        ) {
          adjustmentDescription = `Sale #${saleData.id} RETURNED - Status changed from ${changes.originalStatus} to ${changes.newStatus} - Stock restored`
        } else if (changes.statusChanged) {
          adjustmentDescription = `Sale #${saleData.id} status changed from ${changes.originalStatus} to ${changes.newStatus}`
        }

        // When edited, directly re-sync the existing transaction entries without creating extra adjustment rows
        const hasAccountingChange =
          changes.receivedDiff !== 0 ||
          changes.discountChanged ||
          changes.totalChanged ||
          changes.itemsChanged ||
          changes.statusChanged

        if (hasAccountingChange) {
          const isCancelling = changes.newStatus.toLowerCase() === "cancelled"
          if (isCancelling) {
            // Only create a refund (Money Out) entry if not explicitly declined and none exists yet
            if (saleData.createRefund !== false) {
              const existingRefund = await sql`
                SELECT id FROM financial_transactions
                WHERE reference_type = 'sale' AND reference_id = ${saleData.id} AND debit_amount > 0
                LIMIT 1
              `
              const refundAmt = changes.originalReceived > 0 ? changes.originalReceived : changes.newReceived
              if (existingRefund.length === 0 && refundAmt > 0) {
                const accountingResult = await recordSaleTransaction({
                  saleId: saleData.id,
                  totalAmount: changes.newTotal,
                  cogsAmount: newCogs,
                  receivedAmount: refundAmt,
                  outstandingAmount: changes.outstandingAmount,
                  status: changes.newStatus,
                  paymentMethod: saleData.refundPaymentMethod || saleData.paymentMethod || "UPI",
                  deviceId: saleData.deviceId,
                  userId: saleData.userId,
                  customerId: saleData.customerId,
                  saleDate: changes.newDate,
                  productCreditAmount: changes.productTotal,
                  payments: saleData.payments,
                })

                if (accountingResult.success && accountingResult.transactionId) {
                  console.log("Refund accounting entry recorded for cancelled sale:", saleData.id)
                }
              }
            }
          } else if (changes.newReceived > 0) {
            const accountingResult = await recordSaleTransaction({
              saleId: saleData.id,
              totalAmount: changes.newTotal,
              cogsAmount: newCogs,
              receivedAmount: changes.newReceived,
              outstandingAmount: changes.outstandingAmount,
              status: changes.newStatus,
              paymentMethod: saleData.paymentMethod || "UPI",
              deviceId: saleData.deviceId,
              userId: saleData.userId,
              customerId: saleData.customerId,
              saleDate: changes.newDate,
              productCreditAmount: changes.productTotal,
              payments: saleData.payments,
            })

            if (accountingResult.success && accountingResult.transactionId) {
              console.log("Accounting entry updated for sale:", saleData.id)
            }
          } else {
            // If received amount was updated to 0, clean any previous transaction entry
            await deleteSaleTransaction(saleData.id, saleData.deviceId)
            console.log("Cleared transactions for sale #", saleData.id, "as received amount is 0")
          }
        } else {
          console.log("No accounting changes detected, skipping accounting sync")
        }

        const { courierPaidExtra, expenseCourier, expensePacking } = getShippingAmounts(shipping)
        const shippingAccountingResult = await syncSaleShippingTransactions({
          saleId: saleData.id,
          deviceId: saleData.deviceId,
          userId: saleData.userId,
          saleDate: changes.newDate,
          paymentMethod: saleData.paymentMethod || "UPI",
          status: changes.newStatus,
          paymentStatus: changes.newStatus,
          fulfillmentType: shipping.fulfillment_type,
          courierPaidExtra,
          expenseCourier,
          expensePacking,
          receivedAmount: changes.newReceived,
          totalAmount: changes.newTotal,
          productCreditAmount: changes.productTotal,
        })

        if (!shippingAccountingResult.success) {
          console.error("Failed to sync shipping accounting:", shippingAccountingResult.error)
        }
      } catch (accountingError) {
        console.error("Error creating accounting entry:", accountingError)
        // Don't fail the sale update if accounting fails
      }

    // 9. Revalidate the dashboard page to show the updated sale
    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")

    console.log(`Sale ${saleData.id} updated successfully:`, {
      status: changes.newStatus,
      total: changes.newTotal,
      received: changes.newReceived,
      outstanding: changes.outstandingAmount,
    })

    return {
      success: true,
      message: "Sale updated successfully",
      data: {
        discount: changes.newDiscount,
        received_amount: changes.newReceived,
        outstanding_amount: changes.outstandingAmount,
        tracking_id: original.tracking_id,
        sale_type: original.sale_type,
        original_delivery_status: original.delivery_status,
      },
    }
  } catch (error) {
    console.error("Database query error:", error)
    return {
      success: false,
      message: `Database error: ${error instanceof Error ? error.message : "Unknown error"}. Please try again later.`,
    }
  }
}

export async function updateSaleDeliveryStatus(
  saleId: number,
  deviceId: number,
  deliveryStatus: string,
  trackingId?: string
) {
  if (!saleId) {
    return { success: false as const, message: "Sale ID is required" }
  }

  try {
    const staffSession = await getStaffSession()
    const userRole = (staffSession?.role || "").toLowerCase()
    const isPrivileged = !staffSession || userRole === "admin" || userRole === "logistics" || userRole === "purchase_manager"

    const rows = await sql`
      SELECT delivery_status, status, fulfillment_type, shipped_at, delivered_at, payment_status, tracking_id, sale_type, source, external_order_id, staff_id, device_id, shipping_date
      FROM sales
      WHERE id = ${saleId}
      LIMIT 1
    `

    if (rows.length === 0) {
      return { success: false as const, message: "Sale not found" }
    }

    if (!isPrivileged && rows[0].staff_id !== staffSession.staffId) {
      return { success: false as const, message: "Unauthorized. You can only update your own sales." }
    }

    const shippedAt =
      rows[0].shipped_at ||
      (["Shipped", "Shipping", "Courier", "In transit", "Delivered"].includes(deliveryStatus) ? new Date() : null)
    const deliveredAt =
      rows[0].delivered_at || (deliveryStatus === "Delivered" ? new Date() : null)

    const originalDeliveryStatus = rows[0].delivery_status || "Pending"
    const originalStatus = rows[0].status || "Completed"
    const paymentStatus = rows[0].payment_status || "Pending"
    const isJobCard = rows[0].sale_type === 'job_card'
    const isEcommerce = rows[0].source === 'ECOMMERCE' || rows[0].external_order_id != null

    const statusMap: Record<string, string> = {
      pending: "Pending",
      paid: "Paid",
      packed: "Packed",
      sent: "Sent",
      direct: "Direct",
      courier: "Courier",
      shipped: "Shipped",
      shipping: "Shipping",
      delivered: "Delivered",
      returned: "Returned",
      failed: "Failed",
      pickup: "Pickup",
    }
    const cleanDeliveryStatus = statusMap[(deliveryStatus || "").trim().toLowerCase()] || (deliveryStatus || "").trim()

    const allowedStatuses = ["Pending", "Paid", "Packed", "Sent", "Direct", "Courier", "Shipped", "Shipping", "Delivered", "Returned", "Failed", "Pickup"]

    if (!allowedStatuses.includes(cleanDeliveryStatus)) {
      return { success: false as const, message: `Invalid delivery status: ${deliveryStatus}` }
    }

    const wasCancelled = originalStatus.toLowerCase() === "cancelled"
    const originalFulfillmentType = rows[0].fulfillment_type
    
    // Determine if stock was previously deducted
    const wasStockDeducted = await isSaleStockDeducted(originalStatus, originalDeliveryStatus, originalFulfillmentType)
    // Determine if stock should be deducted after this transition
    const shouldDeductStock = await isSaleStockDeducted(originalStatus, deliveryStatus, originalFulfillmentType)

    const isReturned = deliveryStatus.toLowerCase() === "returned"

    // ===== PROFESSIONAL RETURN HANDLING =====
    if (isReturned) {
      // Fetch ALL sale items with their batch allocations for precise rollback
      const saleItemsWithAllocations = await sql`
        SELECT 
          si.id as sale_item_id,
          si.product_id,
          si.product_variant_id,
          si.quantity,
          si.price,
          si.cost,
          sba.batch_id,
          sba.quantity as allocated_qty
        FROM sale_items si
        LEFT JOIN sale_batch_allocations sba ON sba.sale_item_id = si.id
        WHERE si.sale_id = ${saleId}
      `

      // Group by sale_item_id to handle items with/without batch allocations
      const itemMap = new Map<number, any>()
      for (const row of saleItemsWithAllocations) {
        if (!itemMap.has(row.sale_item_id)) {
          itemMap.set(row.sale_item_id, { ...row, allocations: [] })
        }
        if (row.batch_id) {
          itemMap.get(row.sale_item_id).allocations.push({
            batch_id: row.batch_id,
            quantity: row.allocated_qty,
          })
        }
      }

      for (const item of itemMap.values()) {
        // Only restore stock for actual products (not services)
        if (!item.product_id) continue

        if (item.allocations.length > 0) {
          // Restore stock batch-by-batch using exact allocation records
          for (const alloc of item.allocations) {
            const stockResult = await updateProductStock(
              item.product_id,
              item.product_variant_id,
              alloc.batch_id,
              alloc.quantity,
              "add",
              deviceId
            )
            if (stockResult.success) {
              await createStockHistoryEntry(
                item.product_id,
                item.product_variant_id,
                alloc.batch_id,
                "return_restocked",
                alloc.quantity,
                saleId,
                "sale",
                deviceId,
                `Sale #${saleId} marked as Returned - stock restored to original batch`
              )
            } else {
              console.warn(`Stock restore warning for product ${item.product_id}:`, stockResult.message)
            }
          }
        } else if (wasStockDeducted) {
          // No batch allocations - restore using generic add (creates a new adjustment batch)
          const stockResult = await updateProductStock(
            item.product_id,
            item.product_variant_id,
            null,
            item.quantity,
            "add",
            deviceId
          )
          if (stockResult.success) {
            await createStockHistoryEntry(
              item.product_id,
              item.product_variant_id,
              null,
              "return_restocked",
              item.quantity,
              saleId,
              "sale",
              deviceId,
              `Sale #${saleId} marked as Returned - stock restored (no batch record found)`
            )
          }
        }
      }

      const returnStaffSession = await getStaffSession()
      const returnStaffId = returnStaffSession?.staffId ?? null

      // Mark sale as Returned and update payment_status to Pending (awaiting refund) without immediate cash flow
      await sql`
        UPDATE sales
        SET delivery_status = 'Returned',
            status = 'Returned',
            payment_status = 'Pending',
            logistics_staff_id = COALESCE(${returnStaffId}, logistics_staff_id),
            updated_at = NOW()
        WHERE id = ${saleId}
      `

      revalidatePath("/dashboard")
      revalidatePath("/staff/dashboard")
      return { success: true as const, message: "Order marked as Returned. Stock has been fully restored and payment status set to Pending.", trackingId: rows[0].tracking_id }
    }

    // ===== NORMAL DELIVERY STATUS TRANSITIONS =====
    // If there is a transition in deduction state, move the stock (atomic, per sale line / allocation).
    // Uses the sale's own device so a client-supplied device id can never move another device's stock.
    if (wasStockDeducted !== shouldDeductStock) {
      const stockDeviceId = Number(rows[0].device_id) || deviceId
      await sql.begin(async (tx: any) => {
        await applyStockTransition(
          saleId,
          stockDeviceId,
          shouldDeductStock,
          shouldDeductStock ? "sale_delivery_deducted" : "sale_delivery_restored",
          `Sale #${saleId} delivery status changed to ${deliveryStatus} - stock ${shouldDeductStock ? "deducted" : "restored"}`,
          tx,
        )
      })
    }

    // Now update the sales table
    // If the caller explicitly supplied a tracking ID, use it (or null if empty string)
    // If trackingId was omitted (undefined), preserve existing tracking ID
    const existingTrackingId = rows[0].tracking_id;
    let targetTrackingId: string | null = existingTrackingId || null;

    if (trackingId !== undefined) {
      const clean = trackingId?.trim();
      targetTrackingId = clean ? clean : null;
    }

    const newDeliveryStatus = (deliveryStatus || "").trim().toLowerCase()
    const isNewShipping = newDeliveryStatus === "shipping" || newDeliveryStatus === "shipped"
    const isAutoReadyToShip = ["packed", "sent", "direct", "shipped", "shipping", "delivered"].includes(newDeliveryStatus)
    const isLogisticsTrackedStatus = ["shipped", "delivered", "returned"].includes(newDeliveryStatus)
    const logisticsStaffSession = isLogisticsTrackedStatus ? await getStaffSession() : null
    const logisticsStaffId = logisticsStaffSession?.staffId ?? null

    const updated = await sql`
      UPDATE sales
      SET delivery_status = ${cleanDeliveryStatus},
          shipped_at = ${shippedAt},
          delivered_at = ${deliveredAt},
          tracking_id = ${targetTrackingId},
          logistics_staff_id = CASE WHEN ${isLogisticsTrackedStatus} AND ${logisticsStaffId !== null} THEN ${logisticsStaffId} ELSE logistics_staff_id END,
          shipping_date = CASE WHEN ${isNewShipping} THEN COALESCE(shipping_date, NOW()) ELSE shipping_date END,
          is_ready_to_ship = CASE WHEN ${isAutoReadyToShip} THEN true ELSE is_ready_to_ship END,
          ready_to_ship_at = CASE WHEN ${isAutoReadyToShip} THEN COALESCE(ready_to_ship_at, NOW()) ELSE ready_to_ship_at END,
          updated_at = NOW()
      WHERE id = ${saleId}
      RETURNING shipping_date
    `

    const finalShippingDate = updated[0]?.shipping_date || null

    try {
      await sql`
        UPDATE orders
        SET status = ${cleanDeliveryStatus.toLowerCase()},
            updated_at = NOW()
        WHERE synced_sale_id = ${saleId}
      `
    } catch (syncErr) {
      console.error("Error syncing status back to orders table:", syncErr)
    }

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")
    revalidatePath("/logistics/dashboard")
    revalidatePath("/purchase-manager/dashboard")
    return { 
      success: true as const, 
      message: "Delivery status updated", 
      trackingId: targetTrackingId,
      shippingDate: finalShippingDate ? (finalShippingDate instanceof Date ? finalShippingDate.toISOString() : finalShippingDate) : null
    }
  } catch (error) {
    console.error("updateSaleDeliveryStatus error:", error)
    return {
      success: false as const,
      message: `Database error: ${error instanceof Error ? error.message : "Unknown error"}`,
    }
  }
}

export async function markSaleReadyToShip(saleId: number, deviceId?: number) {
  if (!saleId) {
    return { success: false as const, message: "Sale ID is required" }
  }

  try {
    const updated = await sql`
      UPDATE sales
      SET is_ready_to_ship = true,
          ready_to_ship_at = NOW(),
          updated_at = NOW()
      WHERE id = ${saleId}
      RETURNING id, delivery_status, is_ready_to_ship
    `

    if (updated.length === 0) {
      return { success: false as const, message: "Sale not found" }
    }

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")
    revalidatePath("/logistics/dashboard")
    revalidatePath("/purchase-manager/dashboard")

    return {
      success: true as const,
      message: "Order marked ready to ship",
      sale: updated[0],
    }
  } catch (error) {
    console.error("markSaleReadyToShip error:", error)
    return {
      success: false as const,
      message: `Database error: ${error instanceof Error ? error.message : "Unknown error"}`,
    }
  }
}

export async function updateSaleTracking(
  saleId: number,
  deviceId: number,
  trackingId: string,
  courierServiceName?: string
) {
  if (!saleId) {
    return { success: false as const, message: "Sale ID is required" }
  }

  try {
    const rows = await sql`
      SELECT id, device_id FROM sales
      WHERE id = ${saleId} AND (${deviceId} = 0 OR device_id = ${deviceId} OR source = 'ECOMMERCE')
      LIMIT 1
    `

    if (rows.length === 0) {
      return { success: false as const, message: "Sale not found" }
    }

    const cleanTrackingId = trackingId?.trim() || null
    const cleanCourierService = courierServiceName?.trim() || null

    if (cleanCourierService) {
      await sql`
        UPDATE sales
        SET tracking_id = ${cleanTrackingId},
            courier_service_name = ${cleanCourierService},
            updated_at = NOW()
        WHERE id = ${saleId}
      `
    } else {
      await sql`
        UPDATE sales
        SET tracking_id = ${cleanTrackingId},
            updated_at = NOW()
        WHERE id = ${saleId}
      `
    }

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")

    return { success: true as const, message: "Tracking information updated" }
  } catch (error) {
    console.error("updateSaleTracking error:", error)
    return {
      success: false as const,
      message: `Database error: ${error instanceof Error ? error.message : "Unknown error"}`,
    }
  }
}

/**
 * High-performance, lightweight query specifically for shipping fulfillment metadata.
 * Strictly fetches active partners, couriers, and packaging for the specified device.
 * Strips out heavy staff sales/performance subqueries for maximum speed.
 */
export async function getShippingFulfillmentMeta(deviceId: number) {
  if (!deviceId) {
    return { success: false, data: { partners: [], services: [], packaging: [] } }
  }

  const effectiveDeviceId = Number(deviceId) || 0

  try {
    const [partnersRes, couriersRes, servicesRes, packagingRes] = await Promise.all([
      // 1. Partners: strictly active partners on this device only
      sql`
        SELECT id, name, linked_partner_id
        FROM staff
        WHERE device_id = ${effectiveDeviceId}
          AND role = 'partner'
          AND is_active = true
        ORDER BY name ASC
      `,
      // 2. Couriers from master_data on this device only
      sql`
        SELECT id, name
        FROM master_data
        WHERE device_id = ${effectiveDeviceId}
          AND category = 'courier'
          AND is_active = true
        ORDER BY sort_order ASC, name ASC
      `,
      // 3. Services on this device only
      sql`
        SELECT id, name
        FROM services
        WHERE device_id = ${effectiveDeviceId}
          AND is_active = true
        ORDER BY name ASC
      `,
      // 4. Packaging types (device packaging with global fallback)
      sql`
        SELECT id, name, metadata, device_id
        FROM master_data
        WHERE category = 'packaging'
          AND is_active = true
          AND (device_id = ${effectiveDeviceId} OR device_id IS NULL OR device_id = 0)
        ORDER BY sort_order ASC, name ASC
      `,
    ])

    // Map partners for this device
    const partners = partnersRes
      .filter((p: any) => p.name?.trim())
      .map((p: any) => ({
        id: Number(p.id),
        name: p.name.trim() as string,
        linked_partner_id: p.linked_partner_id ? Number(p.linked_partner_id) : null,
      }))
      .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name))

    // Map courier services for this device
    const servicesMap = new Map<number, { id: number; name: string }>()
    couriersRes.forEach((c: any) => {
      if (c.name?.trim()) {
        servicesMap.set(Number(c.id), { id: Number(c.id), name: c.name.trim() })
      }
    })
    const existingNames = new Set(Array.from(servicesMap.values()).map((s) => s.name.toLowerCase().trim()))
    servicesRes.forEach((s: any) => {
      if (s.name?.trim()) {
        const norm = s.name.toLowerCase().trim()
        if (!servicesMap.has(Number(s.id)) && !existingNames.has(norm)) {
          servicesMap.set(Number(s.id), { id: Number(s.id), name: s.name.trim() })
          existingNames.add(norm)
        }
      }
    })
    const services = Array.from(servicesMap.values()).sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name))

    // Packaging: use device-specific packaging if available, else global
    const devicePackaging = packagingRes.filter((p: any) => p.device_id === effectiveDeviceId)
    const packagingSource = devicePackaging.length > 0 ? devicePackaging : packagingRes
    const packaging = packagingSource.map((p: any) => ({
      id: Number(p.id),
      name: p.name,
      metadata: p.metadata,
      category: "packaging",
      is_active: true,
    }))

    return {
      success: true,
      data: {
        partners,
        services,
        packaging,
      },
    }
  } catch (error) {
    console.error("Error in getShippingFulfillmentMeta:", error)
    return { success: false, data: { partners: [], services: [], packaging: [] } }
  }
}

export async function updateSaleFulfillmentDetails(saleId: number, shippingData: any) {
  if (!saleId) {
    return { success: false, message: "Sale ID is required" }
  }

  try {
    const staffSession = await getStaffSession()
    const userRole = (staffSession?.role || "").toLowerCase()
    const isPrivileged = !staffSession || userRole === "admin" || userRole === "logistics" || userRole === "purchase_manager"
    if (!isPrivileged) {
      const rows = await sql`SELECT staff_id FROM sales WHERE id = ${saleId} LIMIT 1`
      if (rows.length === 0 || rows[0].staff_id !== staffSession.staffId) {
        return { success: false, message: "Unauthorized. You can only update your own sales." }
      }
    }

    const currentSale = await sql`SELECT status, delivery_status, fulfillment_type, device_id FROM sales WHERE id = ${saleId} LIMIT 1`
    if (currentSale.length === 0) {
      return { success: false, message: "Sale not found" }
    }

    const origStatus = currentSale[0].status || "Completed"
    const origDelivery = currentSale[0].delivery_status || "Pending"
    const origFulfillment = currentSale[0].fulfillment_type || "ship"
    const newDelivery = shippingData.deliveryStatus || origDelivery
    const newFulfillment = shippingData.fulfillmentType || origFulfillment

    const wasDeducted = await isSaleStockDeducted(origStatus, origDelivery, origFulfillment)
    const shouldDeduct = await isSaleStockDeducted(origStatus, newDelivery, newFulfillment)

    if (wasDeducted !== shouldDeduct) {
      const stockDeviceId = Number(currentSale[0].device_id)
      await sql.begin(async (tx: any) => {
        await applyStockTransition(
          saleId,
          stockDeviceId,
          shouldDeduct,
          shouldDeduct ? "sale_delivery_deducted" : "sale_delivery_restored",
          `Sale #${saleId} delivery status changed to ${newDelivery} - stock ${shouldDeduct ? "deducted" : "restored"}`,
          tx,
        )
      })
    }

    const shippedAt = (["Shipped", "Shipping", "Courier", "In transit", "Delivered"].includes(String(shippingData.deliveryStatus)) ? new Date() : null)
    const deliveredAt = (shippingData.deliveryStatus === "Delivered" ? new Date() : null)
    const targetDeliveryStatus = (shippingData.deliveryStatus || "").trim().toLowerCase()
    const isAutoReadyToShip = ["packed", "sent", "direct", "shipped", "shipping", "delivered"].includes(targetDeliveryStatus)

    await sql`
      UPDATE sales
      SET 
        courier_partner_id = ${shippingData.courierPartnerId || null},
        courier_partner_name = COALESCE(${shippingData.courierPartnerName || null}, (SELECT name FROM staff WHERE id = ${shippingData.courierPartnerId || null} LIMIT 1), (SELECT name FROM master_data WHERE id = ${shippingData.courierPartnerId || null} LIMIT 1), courier_partner_name),
        courier_service_id = ${shippingData.courierServiceId || null},
        courier_service_name = ${shippingData.courierServiceName || null},
        tracking_id = ${shippingData.trackingId || null},
        packaging_type_id = ${shippingData.packagingTypeId || null},
        packaging_type_name = ${shippingData.packagingTypeName || null},
        weight_kg = ${shippingData.weightKg || null},
        length_cm = ${shippingData.lengthCm || null},
        width_cm = ${shippingData.widthCm || null},
        height_cm = ${shippingData.heightCm || null},
        courier_paid_extra = ${shippingData.courierPaidExtra || 0},
        expense_courier = ${shippingData.expenseCourier || 0},
        expense_packing = ${shippingData.expensePacking || 0},
        shipping_notes = ${shippingData.shippingNotes || null},
        shipping_address = ${shippingData.shippingAddress || null},
        shipping_city = ${shippingData.shippingCity || null},
        shipping_district = ${shippingData.shippingDistrict || null},
        shipping_state = ${shippingData.shippingState || null},
        shipping_street = ${shippingData.shippingStreet || null},
        shipping_landmark = ${shippingData.shippingLandmark || null},
        shipping_address_type = ${shippingData.shippingAddressType || null},
        shipping_pincode = ${shippingData.shippingPincode || null},
        fulfillment_type = ${shippingData.fulfillmentType || 'ship'},
        delivery_status = COALESCE(${shippingData.deliveryStatus}, delivery_status),
        logistics_staff_id = CASE WHEN LOWER(TRIM(COALESCE(${shippingData.deliveryStatus}, ''))) IN ('shipped', 'shipping', 'delivered', 'returned') THEN COALESCE(${(await getStaffSession())?.staffId ?? null}, logistics_staff_id) ELSE logistics_staff_id END,
        is_ready_to_ship = CASE WHEN ${isAutoReadyToShip} THEN true ELSE is_ready_to_ship END,
        ready_to_ship_at = CASE WHEN ${isAutoReadyToShip} THEN COALESCE(ready_to_ship_at, NOW()) ELSE ready_to_ship_at END,
        shipped_at = COALESCE(shipped_at, ${shippedAt}),
        delivered_at = COALESCE(delivered_at, ${deliveredAt}),
        shipping_date = COALESCE(shipping_date, ${shippingData.shippingDate ? new Date(shippingData.shippingDate) : null}),
        updated_at = NOW()
      WHERE id = ${saleId}
    `

    try {
      if (shippingData.deliveryStatus) {
        await sql`
          UPDATE orders
          SET status = ${shippingData.deliveryStatus.toLowerCase()},
              updated_at = NOW()
          WHERE synced_sale_id = ${saleId}
        `
      }
    } catch (syncErr) {
      console.error("Error syncing status back to orders table:", syncErr)
    }

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")
    revalidatePath("/logistics/dashboard")
    revalidatePath("/purchase-manager/dashboard")
    return { success: true, message: "Fulfillment details saved successfully" }
  } catch (err) {
    console.error("updateSaleFulfillmentDetails error:", err)
    return { success: false, message: `Failed to save fulfillment details: ${err instanceof Error ? err.message : "Unknown error"}` }
  }
}

// Update the deleteSale function to handle stock adjustments based on status
export async function deleteSale(saleId: number, deviceId?: number) {
  if (!saleId) {
    return { success: false, message: "Sale ID is required" }
  }

  resetConnectionState()

  try {
    return await executeWithRetry(async () => {
      const saleRows = await sql`
        SELECT id, device_id, status, delivery_status, fulfillment_type, sale_type
        FROM sales
        WHERE id = ${saleId}
        LIMIT 1
      `

      if (saleRows.length === 0) {
        return { success: true, message: "Sale deleted successfully" }
      }

      const sale = saleRows[0]
      const saleDeviceId = Number(sale.device_id || deviceId || 0)

      const status = String(sale.status || "")
      const statusLower = status.toLowerCase()
      const isCancelled = statusLower === "cancelled"
      const shouldRestoreStock = await isSaleStockDeducted(sale.status, sale.delivery_status, sale.fulfillment_type)

      const saleItems = await sql`
        SELECT product_id, product_variant_id, batch_id, quantity
        FROM sale_items
        WHERE sale_id = ${saleId}
      `

      if (shouldRestoreStock && saleDeviceId > 0) {
        for (const item of saleItems) {
          try {
            await updateProductStock(item.product_id, item.product_variant_id, item.batch_id, item.quantity, "add", saleDeviceId)
          } catch (stockErr) {
            console.error("Error restoring stock on delete sale:", stockErr)
          }
        }
      }

      try {
        await deleteSaleTransaction(saleId, saleDeviceId)
      } catch (accountingError) {
        console.error("Error deleting accounting records:", accountingError)
      }

      try {
        await sql`
          DELETE FROM financial_transactions
          WHERE (reference_type = 'sale' OR reference_type = 'sale_shipping')
            AND reference_id = ${saleId}
        `
      } catch (accountingError) {
        console.error("Error deleting remaining accounting records:", accountingError)
      }

      try {
        const { cleanupCustomerPaymentsForSale } = await import("./simplified-accounting")
        await cleanupCustomerPaymentsForSale(saleId)
      } catch (cpErr) {
        console.error("Error cleaning up linked customer payments on deleteSale:", cpErr)
      }

      try {
        await sql`DELETE FROM transaction_payments WHERE sale_id = ${saleId}`
      } catch (tpErr) {
        console.error("Error deleting transaction_payments on deleteSale:", tpErr)
      }

      // Delete batch allocations first to avoid foreign key constraint issues
      try {
        await sql`
          DELETE FROM sale_batch_allocations
          WHERE sale_item_id IN (SELECT id FROM sale_items WHERE sale_id = ${saleId})
        `
      } catch (batchErr) {
        console.error("Error deleting batch allocations:", batchErr)
      }

      // Delete linked job_cards entry if exists
      try {
        await sql`
          DELETE FROM job_cards
          WHERE sale_id = ${saleId}
        `
      } catch (jobCardErr) {
        console.error("Error deleting job cards:", jobCardErr)
      }

      // Delete any linked dropship purchase created for this sale/job card
      try {
        const linkedDropshipPurchases = await sql`
          SELECT id, device_id 
          FROM purchases 
          WHERE LOWER(purchase_type) = 'dropship'
            AND (
              notes LIKE ${`%Job Card #${saleId}%`}
              OR notes LIKE ${`%Order #${saleId}%`}
              OR notes LIKE ${`%Sale #${saleId}%`}
            )
        `
        if (linkedDropshipPurchases.length > 0) {
          const { deletePurchase } = await import("./purchase-actions")
          for (const dp of linkedDropshipPurchases) {
            console.log(`Deleting linked dropship purchase #${dp.id} for sale #${saleId}`)
            await deletePurchase(dp.id, dp.device_id || saleDeviceId)
          }
        }
      } catch (dropshipErr) {
        console.error("Error deleting linked dropship purchase on deleteSale:", dropshipErr)
      }

      // Delete product stock history entries for this sale
      try {
        await sql`
          DELETE FROM product_stock_history
          WHERE reference_type = 'sale' AND reference_id = ${saleId}
        `
      } catch (historyErr) {
        console.error("Error deleting stock history:", historyErr)
      }

      try {
        await sql`DELETE FROM sale_items WHERE sale_id = ${saleId}`
      } catch (itemErr) {
        console.error("Error deleting sale_items:", itemErr)
      }

      try {
        await sql`DELETE FROM sales WHERE id = ${saleId}`
      } catch (deleteErr) {
        console.error("Direct delete sales failed, updating status to Cancelled:", deleteErr)
        await sql`UPDATE sales SET status = 'Cancelled', delivery_status = 'Cancelled' WHERE id = ${saleId}`
      }

      try {
        revalidatePath("/dashboard")
      } catch (revalErr) {
        console.error("Revalidate path error:", revalErr)
      }

      return { success: true, message: "Sale deleted successfully" }
    })
  } catch (error) {
    console.error("Delete sale error:", error)
    return {
      success: false,
      message: `Database error: ${error instanceof Error ? error.message : getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

export async function reassignSaleOwnership(saleId: number, deviceId: number, newStaffId: number | null) {
  noStore()
  try {
    if (!saleId || !deviceId) {
      return { success: false, message: "Sale ID and Device ID are required" }
    }

    await sql`
      UPDATE sales
      SET staff_id = ${newStaffId || null}
      WHERE id = ${saleId} AND device_id = ${deviceId}
    `

    try {
      await sql`
        UPDATE job_cards
        SET staff_id = ${newStaffId || null}
        WHERE sale_id = ${saleId} AND device_id = ${deviceId}
      `
    } catch (err) {
      // Ignored if linked job_card not present
    }

    try {
      revalidatePath("/dashboard")
    } catch (e) {}

    return { success: true, message: "Ownership reassigned successfully" }
  } catch (error: any) {
    console.error("reassignSaleOwnership error:", error)
    return { success: false, message: error.message || "Failed to reassign ownership" }
  }
}

export async function getOrCreateTrackingToken(saleId: number) {
  noStore()
  try {
    if (!saleId) {
      return { success: false, message: "Sale ID is required", trackingToken: null }
    }

    const rows = await sql`
      SELECT id, tracking_token FROM sales WHERE id = ${saleId} LIMIT 1
    `
    if (rows.length === 0) {
      return { success: false, message: "Sale not found", trackingToken: null }
    }

    if (rows[0].tracking_token) {
      return { success: true, trackingToken: String(rows[0].tracking_token) }
    }

    const token = "tr_" + Math.random().toString(36).substring(2, 10) + Date.now().toString(36)
    await sql`
      UPDATE sales SET tracking_token = ${token} WHERE id = ${saleId}
    `
    return { success: true, trackingToken: token }
  } catch (error: any) {
    console.error("getOrCreateTrackingToken error:", error)
    return { success: false, message: error.message || "Failed to generate tracking token", trackingToken: null }
  }
}

async function ensureProductPurchaseActionTable() {
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS product_purchase_actions (
        id SERIAL PRIMARY KEY,
        device_id INTEGER NOT NULL,
        row_key VARCHAR(100) NOT NULL,
        action VARCHAR(50) NOT NULL,
        action_order INTEGER DEFAULT 0,
        note TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(device_id, row_key)
      )
    `
  } catch (e) {
    console.warn("ensureProductPurchaseActionTable warning:", e)
  }
}

export async function getProductsToPurchase(deviceId: number, options: { dateFrom?: string, dateTo?: string } = {}) {
  try {
    resetConnectionState()
    await ensureProductPurchaseActionTable()
    const endExclusive = options.dateTo ? getExclusiveEndDate(options.dateTo) : null;
    const dateFrom = options.dateFrom || null;

    const data = await sql`
      WITH RequiredItems AS (
        SELECT 
          si.product_id,
          si.product_variant_id,
          SUM(si.quantity) as required_quantity
        FROM sale_items si
        JOIN sales s ON si.sale_id = s.id
        WHERE s.device_id = ${deviceId}
          AND s.is_pos_updated = true
          AND s.status NOT IN ('Cancelled', 'Returned')
          AND LOWER(TRIM(COALESCE(NULLIF(s.delivery_status, ''), 'pending'))) IN ('pending', 'paid')
          AND (${dateFrom}::timestamp IS NULL OR COALESCE(s.sale_date, s.created_at) >= ${dateFrom}::timestamp)
          AND (${endExclusive}::timestamp IS NULL OR COALESCE(s.sale_date, s.created_at) < ${endExclusive}::timestamp)
          AND si.product_id IS NOT NULL
        GROUP BY si.product_id, si.product_variant_id
      )
      SELECT 
        r.product_id,
        r.product_variant_id,
        p.name as product_name,
        p.image_url,
        p.price as product_price,
        p.wholesale_price as product_wholesale_price,
        p.msp as product_msp,
        p.mrp as product_mrp,
        p.barcode as product_barcode,
        p.shelf as product_shelf,
        pv.name as variant_name,
        pv.sku as variant_sku,
        pv.cost_price as variant_cost_price,
        pv.wholesale_price as variant_wholesale_price,
        pv.price as variant_price,
        pv.msp as variant_msp,
        pv.mrp as variant_mrp,
        pv.barcode as variant_barcode,
        pv.shelf as variant_shelf,
        r.required_quantity,
        COALESCE(
          NULLIF(pv.cost_price, 0),
          (
            SELECT pb.cost_price
            FROM product_batches pb
            WHERE pb.product_variant_id = r.product_variant_id AND pb.cost_price > 0
            ORDER BY pb.id DESC
            LIMIT 1
          ),
          (
            SELECT pi.price
            FROM purchase_items pi
            WHERE pi.product_id = r.product_id
              AND (r.product_variant_id IS NULL OR pi.product_variant_id = r.product_variant_id)
              AND pi.price > 0
            ORDER BY pi.id DESC
            LIMIT 1
          ),
          NULLIF(pv.wholesale_price, 0),
          NULLIF(p.wholesale_price, 0),
          NULLIF(pv.price, 0),
          p.price,
          0
        ) as unit_price,
        COALESCE(
          (
            SELECT pi.tax_percentage
            FROM purchase_items pi
            WHERE pi.product_id = r.product_id
              AND (r.product_variant_id IS NULL OR pi.product_variant_id = r.product_variant_id)
            ORDER BY pi.id DESC
            LIMIT 1
          ),
          0
        ) as tax_percentage,
        CASE 
          WHEN r.product_variant_id IS NOT NULL THEN
            COALESCE((
              SELECT SUM(pbds.stock)
              FROM product_batch_device_stock pbds
              JOIN product_batches pb ON pb.id = pbds.batch_id
              WHERE pb.product_variant_id = r.product_variant_id AND pbds.device_id = ${deviceId}
            ), 0)
          ELSE
            COALESCE((
              SELECT SUM(pds.stock)
              FROM product_device_stock pds
              WHERE pds.product_id = r.product_id AND pds.device_id = ${deviceId}
            ), 0)
        END as current_stock,
        ppa.action as saved_action,
        ppa.action_order as saved_action_order,
        ppa.note as saved_note
      FROM RequiredItems r
      JOIN products p ON r.product_id = p.id
      LEFT JOIN product_variants pv ON r.product_variant_id = pv.id
      LEFT JOIN product_purchase_actions ppa
        ON ppa.device_id = ${deviceId}
        AND ppa.row_key = (r.product_id::text || '-' || COALESCE(r.product_variant_id::text, 'base'))
      ORDER BY p.name ASC, pv.name ASC
    `
    return { success: true, data: data as any[] }
  } catch (error: any) {
    console.error("Failed to get products to purchase:", error)
    return { success: false, message: error.message }
  }
}

export async function saveProductPurchaseAction(
  deviceId: number,
  rowKey: string,
  action: string | null,
  actionOrder: number = 0,
  note: string | null = null,
) {
  try {
    resetConnectionState()
    await ensureProductPurchaseActionTable()
    if (!action) {
      await sql`
        DELETE FROM product_purchase_actions
        WHERE device_id = ${deviceId} AND row_key = ${rowKey}
      `
    } else {
      await sql`
        INSERT INTO product_purchase_actions (device_id, row_key, action, action_order, note, updated_at)
        VALUES (${deviceId}, ${rowKey}, ${action}, ${actionOrder}, ${note}, NOW())
        ON CONFLICT (device_id, row_key)
        DO UPDATE SET action = ${action}, action_order = ${actionOrder}, note = ${note}, updated_at = NOW()
      `
    }
    return { success: true }
  } catch (error: any) {
    console.error("Failed to save product purchase action:", error)
    return { success: false, message: error.message }
  }
}

export async function saveProductPurchaseActionsBulk(
  deviceId: number,
  items: Array<{ rowKey: string; action: string; actionOrder?: number; note?: string | null }>,
) {
  try {
    resetConnectionState()
    await ensureProductPurchaseActionTable()
    for (const item of items) {
      await sql`
        INSERT INTO product_purchase_actions (device_id, row_key, action, action_order, note, updated_at)
        VALUES (${deviceId}, ${item.rowKey}, ${item.action}, ${item.actionOrder ?? 0}, ${item.note ?? null}, NOW())
        ON CONFLICT (device_id, row_key)
        DO UPDATE SET action = ${item.action}, action_order = ${item.actionOrder ?? 0}, note = ${item.note ?? null}, updated_at = NOW()
      `
    }
    return { success: true }
  } catch (error: any) {
    console.error("Failed to save bulk product purchase actions:", error)
    return { success: false, message: error.message }
  }
}

export interface MoveSaleToDirectPurchaseInput {
  saleId: number
  deviceId: number
  userId: number
  supplier: string
  courierServiceName?: string | null
  courierServiceId?: number | null
  trackingId?: string | null
  courierCharge?: number
  courierChargePercentage?: number
  discount?: number
  paymentStatus?: string
  purchaseStatus?: string
  paidAmount?: number
  notes?: string | null
  items: Array<{
    product_id: number
    variant_id?: number | null
    quantity: number
    unit_cost: number
    tax_percentage?: number
    tax_amount?: number
    line_total?: number
  }>
}

export async function moveSaleToDirectPurchase(input: MoveSaleToDirectPurchaseInput) {
  if (!input.saleId || !input.deviceId || !input.userId) {
    return { success: false, message: "Sale ID, Device ID, and User ID are required" }
  }

  const supplier = input.supplier?.trim()
  if (!supplier) {
    return { success: false, message: "Supplier is required to move order to Direct" }
  }

  if (!input.items || !input.items.length) {
    return { success: false, message: "Order must contain at least one product" }
  }

  resetConnectionState()

  try {
    const outcome = await sql.begin(async (tx: any) => {
      // 1. Fetch and lock the sale
      const sales = await tx`
        SELECT id, device_id, customer_id, total_amount, received_amount, delivery_status,
               tracking_id, sale_date, payment_method, payment_status, fulfillment_type,
               courier_paid_extra, expense_packing
        FROM sales
        WHERE id = ${input.saleId}
        FOR UPDATE
      `
      if (!sales.length) {
        throw new Error("Sale order not found")
      }
      const sale = sales[0]

      // 2. Calculate purchase subtotal, tax, discount, and purchase total (payable to supplier for products)
      let subtotal = 0
      let totalTax = 0
      for (const it of input.items) {
        const qty = Number(it.quantity) || 0
        const cost = Number(it.unit_cost) || 0
        const taxPct = Number(it.tax_percentage) || 0
        const taxAmt = it.tax_amount != null ? Number(it.tax_amount) : Math.round(qty * cost * (taxPct / 100) * 100) / 100
        subtotal += qty * cost
        totalTax += taxAmt
      }
      const discount = Math.max(0, Number(input.discount) || 0)
      const courierCharge = Math.max(0, Number(input.courierCharge) || 0)
      const courierPct = Math.max(0, Number(input.courierChargePercentage) || 0)
      const purchaseTotal = Math.max(0, Math.round((subtotal + totalTax + courierCharge - discount) * 100) / 100)

      let status = (input.paymentStatus || "").toLowerCase() === "paid" ? "Paid" : "Credit"
      const purchaseStatus = (input.purchaseStatus || "").toLowerCase() === "delivered" ? "Delivered" : "Ordered"
      const finalPaidAmount = status === "Paid" ? purchaseTotal : Math.min(purchaseTotal, Math.max(0, Number(input.paidAmount) || 0))
      if (finalPaidAmount >= purchaseTotal && purchaseTotal > 0) {
        status = "Paid"
      }
      const internalNotes = input.notes?.trim() || `Direct dropship fulfillment for Job Card #${input.saleId}`

      // Calculate cost allocations across items (in dropship, courier is NOT distributed to individual items)
      const itemsForAlloc = input.items.map((it) => ({
        price: Number(it.unit_cost) || 0,
        quantity: Number(it.quantity) || 0,
      }))
      const costAllocations = allocatePurchaseCosts(itemsForAlloc, 0, discount)

      // 3. Create or update the Dropship Purchase (store courier charge so view/edit displays it properly)
      const existingPurchases = await tx`
        SELECT id FROM purchases
        WHERE purchase_type = 'Dropship'
          AND notes LIKE ${`%Job Card #${input.saleId}%`}
        ORDER BY id DESC LIMIT 1
      `

      let purchaseId: number
      if (existingPurchases.length > 0) {
        purchaseId = existingPurchases[0].id
        await tx`
          UPDATE purchases
          SET supplier = ${supplier},
              total_amount = ${purchaseTotal},
              status = ${status},
              purchase_status = ${purchaseStatus},
              received_amount = ${finalPaidAmount},
              courier_charge = ${courierCharge},
              courier_charge_percentage = ${courierPct},
              discount = ${discount},
              notes = ${internalNotes}
          WHERE id = ${purchaseId}
        `
        await tx`DELETE FROM purchase_items WHERE purchase_id = ${purchaseId}`
      } else {
        const dropshipStaffSession = await getStaffSession()
        const dropshipStaffId = dropshipStaffSession?.staffId ?? null
        const purchaseRows = await tx`
          INSERT INTO purchases (
            supplier, total_amount, status, payment_method, purchase_status, purchase_type,
            created_by, device_id, purchase_date, received_amount,
            courier_charge, courier_charge_percentage, discount, notes, staff_id
          )
          VALUES (
            ${supplier}, ${purchaseTotal}, ${status}, 'Cash', ${purchaseStatus}, 'Dropship',
            ${input.userId}, ${input.deviceId}, NOW(), ${finalPaidAmount},
            ${courierCharge}, ${courierPct}, ${discount}, ${internalNotes}, ${dropshipStaffId}
          )
          RETURNING id
        `
        purchaseId = purchaseRows[0].id
      }

      // 4. Insert items into purchase_items (with courier charge and unit cost allocated)
      let itemIndex = 0
      for (const it of input.items) {
        const qty = Number(it.quantity) || 0
        const price = Number(it.unit_cost) || 0
        const taxPct = Number(it.tax_percentage) || 0
        const taxAmt = it.tax_amount != null ? Number(it.tax_amount) : Math.round(qty * price * (taxPct / 100) * 100) / 100
        const lineTotal = it.line_total != null ? Number(it.line_total) : Math.round((qty * price + taxAmt) * 100) / 100

        const alloc = costAllocations[itemIndex]
        const unitAcquisitionCost = alloc ? alloc.unitAcquisitionCost : price
        const itemCourierCharge = alloc ? alloc.courierCharge : 0
        const itemDiscountAmount = alloc ? alloc.discountAmount : 0
        itemIndex++

        await tx`
          INSERT INTO purchase_items (
            purchase_id, product_id, product_variant_id, batch_id, quantity, price,
            tax_percentage, tax_amount, line_total, courier_charge, discount, unit_cost
          )
          VALUES (
            ${purchaseId}, ${it.product_id}, ${it.variant_id || null}, null,
            ${qty}, ${price}, ${taxPct}, ${taxAmt},
            ${lineTotal}, ${itemCourierCharge}, ${itemDiscountAmount}, ${unitAcquisitionCost}
          )
        `
      }

      // Record purchase in simplified accounting system (courier charge for dropship is recorded on the sales order, not purchase)
      try {
        await recordPurchaseTransaction({
          purchaseId,
          totalAmount: purchaseTotal,
          receivedAmount: finalPaidAmount,
          outstandingAmount: Math.max(0, purchaseTotal - finalPaidAmount),
          status,
          paymentMethod: "Cash",
          supplierName: supplier,
          deviceId: input.deviceId,
          userId: input.userId,
          purchaseDate: new Date(),
          courierCharge: 0,
          purchaseType: "Dropship",
        }, tx)
      } catch (recErr) {
        console.warn("recordPurchaseTransaction error in moveSaleToDirectPurchase:", recErr)
      }

      // 5. Restore stock on warehouse inventory since supplier ships directly (only on initial creation)
      if (existingPurchases.length === 0) {
        try {
          await applyStockTransition(
            input.saleId,
            input.deviceId,
            false,
            "direct_transfer",
            `Restored stock - Job Card #${input.saleId} moved to Direct Dropship (Purchase #${purchaseId})`,
            tx
          )
        } catch (stockErr) {
          console.warn("Stock transition warning in moveSaleToDirectPurchase:", stockErr)
        }
      }

      // 6. Update sales order: delivery_status = 'Direct', courier details, and expense_courier
      const resolvedCourierName = input.courierServiceName?.trim() || null
      const trackingId = input.trackingId?.trim() || null

      await tx`
        UPDATE sales
        SET delivery_status = 'Direct',
            courier_service_name = COALESCE(${resolvedCourierName}, courier_service_name),
            courier_service_id = COALESCE(${input.courierServiceId || null}, courier_service_id),
            tracking_id = COALESCE(${trackingId}, tracking_id),
            expense_courier = ${courierCharge},
            is_ready_to_ship = true,
            ready_to_ship_at = COALESCE(ready_to_ship_at, NOW()),
            updated_at = NOW()
        WHERE id = ${input.saleId}
      `

      // 7. Sync sale shipping transactions
      try {
        const effectiveSaleDate = new Date(sale.sale_date || sale.created_at || new Date())
        await syncSaleShippingTransactions({
          saleId: input.saleId,
          deviceId: sale.device_id || input.deviceId,
          userId: input.userId,
          saleDate: effectiveSaleDate,
          transactionDate: effectiveSaleDate,
          paymentMethod: sale.payment_method || "Cash",
          status: sale.payment_status || "Pending",
          fulfillmentType: "direct",
          courierPaidExtra: Number(sale.courier_paid_extra) || 0,
          expenseCourier: 0,
          expensePacking: Number(sale.expense_packing) || 0,
          receivedAmount: Number(sale.received_amount) || 0,
          totalAmount: Number(sale.total_amount) || 0,
        })
      } catch (syncErr) {
        console.warn("Sync shipping transaction warning:", syncErr)
      }

      return {
        success: true,
        purchaseId,
        message: `Order #${input.saleId} moved to Direct. Dropship Purchase #${purchaseId} created.`,
      }
    })

    try {
      revalidatePath("/dashboard")
    } catch (e) {
      // safe ignore in non-browser context
    }

    return outcome
  } catch (err: any) {
    console.error("moveSaleToDirectPurchase error:", err)
    return {
      success: false,
      message: err instanceof Error ? err.message : "Failed to move order to Direct",
    }
  }
}

export async function processSaleReturnRefund(input: {
  saleId: number
  refundAmount: number
  paymentMethod: string
  deviceId?: number
  userId?: number
  notes?: string
}) {
  try {
    const saleId = Number(input.saleId)
    const refundAmount = Math.max(0, Number(input.refundAmount) || 0)

    if (!saleId) {
      return { success: false, message: "Sale ID is required" }
    }

    const saleRows = await sql`
      SELECT s.*, c.name as customer_name, c.phone as customer_phone
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      WHERE s.id = ${saleId}
      LIMIT 1
    `

    if (saleRows.length === 0) {
      return { success: false, message: `Sale #${saleId} not found` }
    }

    const sale = saleRows[0]

    // 1. Restriction: If sale is already marked as Returned, block further returns
    if (sale.payment_status === "Returned" || sale.payment_status?.toLowerCase() === "returned") {
      return {
        success: false,
        message: `Sale #${saleId} has already been returned. Multiple return refunds are not allowed.`,
      }
    }

    // 2. Restriction: Check if a sale_return financial transaction already exists for this order
    const existingRefund = await sql`
      SELECT id, amount, transaction_date 
      FROM financial_transactions 
      WHERE reference_type = 'sale' 
        AND reference_id = ${saleId} 
        AND transaction_type = 'sale_return'
      LIMIT 1
    `

    if (existingRefund.length > 0) {
      // Ensure sales payment_status and status are updated to 'Returned'
      await sql`
        UPDATE sales
        SET payment_status = 'Returned',
            status = 'Returned',
            updated_at = NOW()
        WHERE id = ${saleId}
      `
      return {
        success: false,
        message: `A return refund has already been processed for Sale #${saleId}. Multiple returns are restricted.`,
      }
    }

    const actualDeviceId = Number(sale.device_id || input.deviceId || 1)
    const companyId = await getDeviceCompanyId(actualDeviceId)
    const customerName = sale.customer_name || sale.customer_name_override || "Customer"
    const paymentMethod = input.paymentMethod || sale.payment_method || "Cash"

    // If refund amount > 0, record Money Out in financial_transactions
    if (refundAmount > 0) {
      const description = `Sale #${saleId} - Return Refund - ${customerName} - ${paymentMethod}`
      await sql`
        INSERT INTO financial_transactions (
          transaction_name, transaction_type, reference_type, reference_id,
          amount, received_amount, cost_amount, debit_amount, credit_amount,
          status, payment_method, description, notes, device_id, company_id, created_by, transaction_date
        ) VALUES (
          'Sale Return Refund', 'sale_return', 'sale', ${saleId},
          ${refundAmount}, ${refundAmount}, 0, ${refundAmount}, 0,
          'Completed', ${paymentMethod}, ${description}, ${input.notes || null},
          ${actualDeviceId}, ${companyId}, ${input.userId || sale.created_by || 1}, NOW()
        )
      `
    }

    // Update payment_status to 'Returned' and ensure status is 'Returned'
    await sql`
      UPDATE sales
      SET payment_status = 'Returned',
          status = 'Returned',
          updated_at = NOW()
      WHERE id = ${saleId}
    `

    try {
      revalidatePath("/dashboard")
      revalidatePath("/staff/dashboard")
      revalidatePath("/sales")
      revalidatePath("/sales/list")
      revalidatePath("/accounts")
      revalidatePath("/transactions")
    } catch (_) {}

    return {
      success: true,
      message: `Return refund of ${refundAmount.toFixed(2)} processed for Sale #${saleId}. Payment status updated to Returned.`,
    }
  } catch (err: any) {
    console.error("processSaleReturnRefund error:", err)
    return {
      success: false,
      message: err instanceof Error ? err.message : "Failed to process return refund",
    }
  }
}

export async function cancelSale(input: {
  saleId: number
  deviceId?: number
  createRefund?: boolean
  refundPaymentMethod?: string
}) {
  try {
    const { saleId, deviceId, createRefund = true, refundPaymentMethod } = input
    const rows = deviceId
      ? await sql`SELECT * FROM sales WHERE id = ${saleId} AND device_id = ${deviceId}`
      : await sql`SELECT * FROM sales WHERE id = ${saleId}`

    if (rows.length === 0) {
      return { success: false, message: "Sale not found" }
    }

    const sale = rows[0]
    const currentStatus = String(sale.status || "").toLowerCase()
    if (currentStatus === "cancelled") {
      return { success: false, message: `Sale #${saleId} is already cancelled` }
    }
    if (currentStatus === "returned") {
      return { success: false, message: `Sale #${saleId} is already returned` }
    }

    const actualDeviceId = Number(sale.device_id || deviceId || 1)
    const receivedAmount = Math.max(0, Number(sale.received_amount) || 0)

    // Restore stock for non-service sale items (services have product_id = NULL)
    const items = await sql`
      SELECT product_id, product_variant_id, quantity
      FROM sale_items
      WHERE sale_id = ${saleId}
    `
    for (const item of items) {
      if (!item.product_id || Number(item.quantity) <= 0) continue
      const stockResult = await updateProductStock(
        item.product_id,
        item.product_variant_id,
        null,
        Number(item.quantity),
        "add",
        actualDeviceId
      )
      if (stockResult.success) {
        await createStockHistoryEntry(
          item.product_id,
          item.product_variant_id,
          null,
          "return_restocked",
          Number(item.quantity),
          saleId,
          "sale",
          actualDeviceId,
          `Sale #${saleId} cancelled - stock restored`
        )
      }
    }

    await sql`
      UPDATE sales
      SET status = 'Cancelled',
          delivery_status = 'Cancelled',
          updated_at = NOW()
      WHERE id = ${saleId}
    `

    let refundRecorded = false
    if (createRefund && receivedAmount > 0) {
      const existingRefund = await sql`
        SELECT id FROM financial_transactions
        WHERE reference_type = 'sale' AND reference_id = ${saleId} AND debit_amount > 0
        LIMIT 1
      `
      if (existingRefund.length === 0) {
        const paymentMethod = refundPaymentMethod || sale.payment_method || "UPI"
        const companyId = sale.company_id || 1
        const description = `Sale #${saleId} - Cancelled Refund - ${paymentMethod}`
        await sql`
          INSERT INTO financial_transactions (
            transaction_type, reference_type, reference_id,
            amount, received_amount, cost_amount, debit_amount, credit_amount,
            status, payment_method, description, device_id, company_id, created_by, transaction_date
          ) VALUES (
            'Sale Cancellation Refund', 'sale', ${saleId},
            ${receivedAmount}, ${receivedAmount}, 0, ${receivedAmount}, 0,
            'Completed', ${paymentMethod}, ${description},
            ${actualDeviceId}, ${companyId}, ${sale.created_by || 1}, NOW()
          )
        `
        refundRecorded = true
      }
    }

    try {
      revalidatePath("/dashboard")
      revalidatePath("/staff/dashboard")
      revalidatePath("/sales")
      revalidatePath("/accounts")
      revalidatePath("/transactions")
    } catch (_) {}

    return {
      success: true,
      refundRecorded,
      message: refundRecorded
        ? `Sale #${saleId} cancelled and refund of ${receivedAmount.toFixed(2)} recorded in ledger.`
        : `Sale #${saleId} cancelled and stock restored.`,
    }
  } catch (err: any) {
    console.error("cancelSale error:", err)
    return {
      success: false,
      message: err instanceof Error ? err.message : "Failed to cancel sale",
    }
  }
}
