"use server"

import { sql } from "@/lib/db"
import { getStaffSession } from "@/lib/staff-session"
import { createComboApprovalNotification } from "@/app/actions/notification-actions"
import {
  ComboFormInput,
  ComboOrderItemInput,
  ComboOrderPricingResult,
  ComboProductOption,
  ProductCombo,
  ProductComboItem,
  calculateComboTotals,
  calculateCustomerComboPricing,
  calculateOfferPrice,
  isComboLive,
} from "@/lib/combo-utils"

export async function getComboProductOptions(search = ""): Promise<{
  success: boolean
  products?: ComboProductOption[]
  error?: string
}> {
  try {
    const session = await getStaffSession()
    const deviceId = session?.deviceId
    const query = search.trim()

    const rows = deviceId
      ? query
        ? await sql`
            SELECT
              p.id,
              p.name,
              COALESCE(p.price, 0)::numeric AS price,
              COALESCE(NULLIF(p.mrp, 0), p.price, 0)::numeric AS mrp,
              COALESCE(p.msp, 0)::numeric AS msp
            FROM products p
            WHERE p.name ILIKE ${"%" + query + "%"}
              AND p.created_by IN (
                SELECT d2.id
                FROM devices d1
                JOIN devices d2 ON d2.company_id = d1.company_id
                WHERE d1.id = ${deviceId}
              )
            ORDER BY p.name ASC
            LIMIT 50
          `
        : await sql`
            SELECT
              p.id,
              p.name,
              COALESCE(p.price, 0)::numeric AS price,
              COALESCE(NULLIF(p.mrp, 0), p.price, 0)::numeric AS mrp,
              COALESCE(p.msp, 0)::numeric AS msp
            FROM products p
            WHERE p.created_by IN (
              SELECT d2.id
              FROM devices d1
              JOIN devices d2 ON d2.company_id = d1.company_id
              WHERE d1.id = ${deviceId}
            )
            ORDER BY p.name ASC
            LIMIT 50
          `
      : query
        ? await sql`
            SELECT
              id,
              name,
              COALESCE(price, 0)::numeric AS price,
              COALESCE(NULLIF(mrp, 0), price, 0)::numeric AS mrp,
              COALESCE(msp, 0)::numeric AS msp
            FROM products
            WHERE name ILIKE ${"%" + query + "%"}
            ORDER BY name ASC
            LIMIT 50
          `
        : await sql`
            SELECT
              id,
              name,
              COALESCE(price, 0)::numeric AS price,
              COALESCE(NULLIF(mrp, 0), price, 0)::numeric AS mrp,
              COALESCE(msp, 0)::numeric AS msp
            FROM products
            ORDER BY name ASC
            LIMIT 50
          `

    const productIds = rows.map((r: any) => r.id)
    let variantRows: any[] = []
    if (productIds.length > 0) {
      variantRows = await sql`
        SELECT
          id,
          product_id,
          name AS variant_name,
          COALESCE(price, 0)::numeric AS price,
          COALESCE(NULLIF(mrp, 0), price, 0)::numeric AS mrp,
          COALESCE(msp, 0)::numeric AS msp
        FROM product_variants
        WHERE product_id = ANY(${productIds})
        ORDER BY id ASC
      `
    }

    const variantsByProduct = new Map<number, any[]>()
    for (const v of variantRows) {
      const list = variantsByProduct.get(v.product_id) || []
      list.push({
        id: Number(v.id),
        variant_name: v.variant_name,
        price: Number(v.price),
        mrp: Number(v.mrp),
        msp: Number(v.msp),
      })
      variantsByProduct.set(v.product_id, list)
    }

    const products: ComboProductOption[] = rows.map((r: any) => ({
      id: Number(r.id),
      name: r.name,
      price: Number(r.price),
      mrp: Number(r.mrp),
      msp: Number(r.msp),
      variants: variantsByProduct.get(Number(r.id)) || [],
    }))

    return { success: true, products }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to load products" }
  }
}

export async function getProductCombos(): Promise<{
  success: boolean
  combos?: ProductCombo[]
  error?: string
}> {
  try {
    const session = await getStaffSession()
    const deviceId = session?.deviceId

    const combosRows = deviceId
      ? await sql`
          SELECT
            id,
            name,
            description,
            image_url,
            original_total::numeric AS original_total,
            calculated_total::numeric AS calculated_total,
            combo_price::numeric AS combo_price,
            is_active,
            start_date::text AS start_date,
            end_date::text AS end_date,
            approval_status,
            reviewed_by,
            reviewed_at::text AS reviewed_at,
            rejection_reason,
            created_by,
            created_at::text AS created_at,
            updated_at::text AS updated_at
          FROM product_combos
          WHERE device_id = ${deviceId}
          ORDER BY created_at DESC
        `
      : await sql`
          SELECT
            id,
            name,
            description,
            image_url,
            original_total::numeric AS original_total,
            calculated_total::numeric AS calculated_total,
            combo_price::numeric AS combo_price,
            is_active,
            start_date::text AS start_date,
            end_date::text AS end_date,
            approval_status,
            reviewed_by,
            reviewed_at::text AS reviewed_at,
            rejection_reason,
            created_by,
            created_at::text AS created_at,
            updated_at::text AS updated_at
          FROM product_combos
          ORDER BY created_at DESC
        `

    const comboIds = combosRows.map((c: any) => c.id)
    let itemRows: any[] = []
    if (comboIds.length > 0) {
      itemRows = await sql`
        SELECT
          pci.id,
          pci.combo_id,
          pci.product_id,
          pci.variant_id,
          pci.quantity,
          pci.discount_percentage::numeric AS discount_percentage,
          pci.original_price::numeric AS original_price,
          pci.offer_price::numeric AS offer_price,
          p.name AS product_name,
          pv.name AS variant_name
        FROM product_combo_items pci
        JOIN products p ON p.id = pci.product_id
        LEFT JOIN product_variants pv ON pv.id = pci.variant_id
        WHERE pci.combo_id = ANY(${comboIds})
        ORDER BY pci.id ASC
      `
    }

    const itemsByCombo = new Map<number, ProductComboItem[]>()
    for (const row of itemRows) {
      const list = itemsByCombo.get(row.combo_id) || []
      list.push({
        id: Number(row.id),
        combo_id: Number(row.combo_id),
        product_id: Number(row.product_id),
        variant_id: row.variant_id ? Number(row.variant_id) : null,
        quantity: Number(row.quantity),
        discount_percentage: Number(row.discount_percentage),
        original_price: Number(row.original_price),
        offer_price: Number(row.offer_price),
        product_name: row.product_name,
        variant_name: row.variant_name,
        cost_price: Number(row.cost_price) || 0,
      })
      itemsByCombo.set(row.combo_id, list)
    }

    const combos: ProductCombo[] = combosRows.map((c: any) => ({
      id: Number(c.id),
      name: c.name,
      description: c.description,
      image_url: c.image_url,
      original_total: Number(c.original_total),
      calculated_total: Number(c.calculated_total),
      combo_price: Number(c.combo_price),
      is_active: Boolean(c.is_active),
      start_date: c.start_date,
      end_date: c.end_date,
      approval_status: c.approval_status || "pending",
      reviewed_by: c.reviewed_by ? Number(c.reviewed_by) : null,
      reviewed_at: c.reviewed_at,
      rejection_reason: c.rejection_reason,
      created_by: c.created_by ? Number(c.created_by) : null,
      created_at: c.created_at,
      updated_at: c.updated_at,
      items: itemsByCombo.get(Number(c.id)) || [],
    }))

    return { success: true, combos }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to load product combos" }
  }
}

export async function createProductCombo(input: ComboFormInput): Promise<{
  success: boolean
  id?: number
  error?: string
}> {
  try {
    if (!input.name?.trim()) {
      return { success: false, error: "Combo name is required" }
    }
    if (!input.items || input.items.length === 0) {
      return { success: false, error: "Select at least one product for the combo" }
    }
    if (!input.start_date || !input.end_date) {
      return { success: false, error: "Start date and end date are required" }
    }
    if (input.end_date <= input.start_date) {
      return { success: false, error: "End date must be after start date" }
    }

    const session = await getStaffSession()
    const deviceId = session?.deviceId || null
    let companyId: number | null = null
    if (deviceId) {
      const [dev] = await sql`SELECT company_id FROM devices WHERE id = ${deviceId} LIMIT 1`
      companyId = dev?.company_id ? Number(dev.company_id) : null
    }
    const totals = calculateComboTotals(input.items)

    const result = await sql.begin(async (tx: any) => {
      const [combo] = await tx`
        INSERT INTO product_combos (
          name,
          description,
          image_url,
          original_total,
          calculated_total,
          combo_price,
          is_active,
          start_date,
          end_date,
          device_id,
          company_id,
          approval_status,
          created_by
        ) VALUES (
          ${input.name.trim()},
          ${input.description?.trim() || null},
          ${input.image_url || null},
          ${totals.originalTotal},
          ${totals.calculatedTotal},
          ${totals.comboPrice},
          false,
          ${input.start_date || null},
          ${input.end_date || null},
          ${deviceId},
          ${companyId},
          'draft',
          ${session?.staffId || null}
        )
        RETURNING id
      `

      for (const item of input.items) {
        const offerPrice = calculateOfferPrice(item.original_price, item.discount_percentage)
        await tx`
          INSERT INTO product_combo_items (
            combo_id,
            product_id,
            variant_id,
            quantity,
            discount_percentage,
            original_price,
            offer_price
          ) VALUES (
            ${combo.id},
            ${item.product_id},
            ${item.variant_id || null},
            ${Math.max(1, Number(item.quantity) || 1)},
            ${Math.min(100, Math.max(0, Number(item.discount_percentage) || 0))},
            ${Number(item.original_price) || 0},
            ${offerPrice}
          )
        `
      }

      return combo.id
    })

    return { success: true, id: Number(result) }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to create product combo" }
  }
}

export async function updateProductCombo(id: number, input: ComboFormInput): Promise<{
  success: boolean
  error?: string
}> {
  try {
    if (!input.name?.trim()) {
      return { success: false, error: "Combo name is required" }
    }
    if (!input.items || input.items.length === 0) {
      return { success: false, error: "Select at least one product for the combo" }
    }
    if (!input.start_date || !input.end_date) {
      return { success: false, error: "Start date and end date are required" }
    }
    if (input.end_date <= input.start_date) {
      return { success: false, error: "End date must be after start date" }
    }

    const totals = calculateComboTotals(input.items)

    await sql.begin(async (tx: any) => {
      await tx`
        UPDATE product_combos
        SET
          name = ${input.name.trim()},
          description = ${input.description?.trim() || null},
          image_url = ${input.image_url || null},
          original_total = ${totals.originalTotal},
          calculated_total = ${totals.calculatedTotal},
          combo_price = ${totals.comboPrice},
          is_active = false,
          start_date = ${input.start_date || null},
          end_date = ${input.end_date || null},
          approval_status = 'draft',
          reviewed_by = NULL,
          reviewed_at = NULL,
          rejection_reason = NULL,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ${id}
      `

      await tx`DELETE FROM product_combo_items WHERE combo_id = ${id}`

      for (const item of input.items) {
        const offerPrice = calculateOfferPrice(item.original_price, item.discount_percentage)
        await tx`
          INSERT INTO product_combo_items (
            combo_id,
            product_id,
            variant_id,
            quantity,
            discount_percentage,
            original_price,
            offer_price
          ) VALUES (
            ${id},
            ${item.product_id},
            ${item.variant_id || null},
            ${Math.max(1, Number(item.quantity) || 1)},
            ${Math.min(100, Math.max(0, Number(item.discount_percentage) || 0))},
            ${Number(item.original_price) || 0},
            ${offerPrice}
          )
        `
      }
    })

    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to update product combo" }
  }
}

export async function toggleComboStatus(id: number, isActive: boolean): Promise<{
  success: boolean
  error?: string
}> {
  try {
    const [existing] = await sql`SELECT approval_status FROM product_combos WHERE id = ${id} LIMIT 1`
    if (!existing || existing.approval_status !== "approved") {
      return { success: false, error: "Only approved combos can be activated or deactivated" }
    }
    await sql`
      UPDATE product_combos
      SET is_active = ${isActive}, updated_at = CURRENT_TIMESTAMP
      WHERE id = ${id}
    `
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to update combo status" }
  }
}

export async function deleteProductCombo(id: number): Promise<{
  success: boolean
  error?: string
}> {
  try {
    await sql`DELETE FROM product_combos WHERE id = ${id}`
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to delete product combo" }
  }
}

export async function requestComboApproval(id: number): Promise<{
  success: boolean
  error?: string
}> {
  try {
    const session = await getStaffSession()
    const [updated] = await sql`
      UPDATE product_combos
      SET
        approval_status = 'pending',
        rejection_reason = NULL,
        device_id = COALESCE(device_id, ${session?.deviceId || null}),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ${id}
      RETURNING id, name, device_id, company_id
    `
    if (updated) {
      await createComboApprovalNotification({
        comboId: Number(updated.id),
        comboName: updated.name,
        deviceId: updated.device_id ? Number(updated.device_id) : session?.deviceId || null,
        companyId: updated.company_id ? Number(updated.company_id) : null,
      })
    }
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to request combo approval" }
  }
}

export async function getPendingComboApprovals(deviceId?: number): Promise<{
  success: boolean
  combos?: ProductCombo[]
  error?: string
}> {
  try {
    const combosRows = deviceId
      ? await sql`
          SELECT
            id, name, description, image_url,
            original_total::numeric AS original_total,
            calculated_total::numeric AS calculated_total,
            combo_price::numeric AS combo_price,
            is_active, start_date::text AS start_date, end_date::text AS end_date,
            approval_status, reviewed_by, reviewed_at::text AS reviewed_at, rejection_reason,
            created_by, created_at::text AS created_at, updated_at::text AS updated_at
          FROM product_combos
          WHERE approval_status = 'pending'
            AND device_id = ${deviceId}
          ORDER BY created_at DESC
        `
      : await sql`
          SELECT
            id, name, description, image_url,
            original_total::numeric AS original_total,
            calculated_total::numeric AS calculated_total,
            combo_price::numeric AS combo_price,
            is_active, start_date::text AS start_date, end_date::text AS end_date,
            approval_status, reviewed_by, reviewed_at::text AS reviewed_at, rejection_reason,
            created_by, created_at::text AS created_at, updated_at::text AS updated_at
          FROM product_combos
          WHERE approval_status = 'pending'
          ORDER BY created_at DESC
        `

    const comboIds = combosRows.map((c: any) => c.id)
    let itemRows: any[] = []
    if (comboIds.length > 0) {
      itemRows = await sql`
        SELECT
          pci.id,
          pci.combo_id,
          pci.product_id,
          pci.variant_id,
          pci.quantity,
          pci.discount_percentage::numeric AS discount_percentage,
          pci.original_price::numeric AS original_price,
          pci.offer_price::numeric AS offer_price,
          p.name AS product_name,
          pv.name AS variant_name
        FROM product_combo_items pci
        JOIN products p ON p.id = pci.product_id
        LEFT JOIN product_variants pv ON pv.id = pci.variant_id
        WHERE pci.combo_id = ANY(${comboIds})
        ORDER BY pci.id ASC
      `
    }

    const itemsByCombo = new Map<number, ProductComboItem[]>()
    for (const row of itemRows) {
      const list = itemsByCombo.get(row.combo_id) || []
      list.push({
        id: Number(row.id),
        combo_id: Number(row.combo_id),
        product_id: Number(row.product_id),
        variant_id: row.variant_id ? Number(row.variant_id) : null,
        quantity: Number(row.quantity),
        discount_percentage: Number(row.discount_percentage),
        original_price: Number(row.original_price),
        offer_price: Number(row.offer_price),
        product_name: row.product_name,
        variant_name: row.variant_name,
        cost_price: Number(row.cost_price) || 0,
      })
      itemsByCombo.set(row.combo_id, list)
    }

    const combos: ProductCombo[] = combosRows.map((c: any) => ({
      id: Number(c.id),
      name: c.name,
      description: c.description,
      image_url: c.image_url,
      original_total: Number(c.original_total),
      calculated_total: Number(c.calculated_total),
      combo_price: Number(c.combo_price),
      is_active: Boolean(c.is_active),
      start_date: c.start_date,
      end_date: c.end_date,
      approval_status: c.approval_status || "pending",
      reviewed_by: c.reviewed_by ? Number(c.reviewed_by) : null,
      reviewed_at: c.reviewed_at,
      rejection_reason: c.rejection_reason,
      created_by: c.created_by ? Number(c.created_by) : null,
      created_at: c.created_at,
      updated_at: c.updated_at,
      items: itemsByCombo.get(Number(c.id)) || [],
    }))

    return { success: true, combos }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to load pending combo approvals" }
  }
}

export async function getApprovedComboApprovals(deviceId?: number): Promise<{
  success: boolean
  combos?: ProductCombo[]
  error?: string
}> {
  try {
    const combosRows = deviceId
      ? await sql`
          SELECT
            id, name, description, image_url,
            original_total::numeric AS original_total,
            calculated_total::numeric AS calculated_total,
            combo_price::numeric AS combo_price,
            is_active, start_date::text AS start_date, end_date::text AS end_date,
            approval_status, reviewed_by, reviewed_at::text AS reviewed_at, rejection_reason,
            created_by, created_at::text AS created_at, updated_at::text AS updated_at
          FROM product_combos
          WHERE approval_status = 'approved'
            AND device_id = ${deviceId}
          ORDER BY reviewed_at DESC NULLS LAST, created_at DESC
        `
      : await sql`
          SELECT
            id, name, description, image_url,
            original_total::numeric AS original_total,
            calculated_total::numeric AS calculated_total,
            combo_price::numeric AS combo_price,
            is_active, start_date::text AS start_date, end_date::text AS end_date,
            approval_status, reviewed_by, reviewed_at::text AS reviewed_at, rejection_reason,
            created_by, created_at::text AS created_at, updated_at::text AS updated_at
          FROM product_combos
          WHERE approval_status = 'approved'
          ORDER BY reviewed_at DESC NULLS LAST, created_at DESC
        `

    const comboIds = combosRows.map((c: any) => c.id)
    let itemRows: any[] = []
    if (comboIds.length > 0) {
      itemRows = await sql`
        SELECT
          pci.id,
          pci.combo_id,
          pci.product_id,
          pci.variant_id,
          pci.quantity,
          pci.discount_percentage::numeric AS discount_percentage,
          pci.original_price::numeric AS original_price,
          pci.offer_price::numeric AS offer_price,
          p.name AS product_name,
          pv.name AS variant_name
        FROM product_combo_items pci
        JOIN products p ON p.id = pci.product_id
        LEFT JOIN product_variants pv ON pv.id = pci.variant_id
        WHERE pci.combo_id = ANY(${comboIds})
        ORDER BY pci.id ASC
      `
    }

    const itemsByCombo = new Map<number, ProductComboItem[]>()
    for (const row of itemRows) {
      const list = itemsByCombo.get(row.combo_id) || []
      list.push({
        id: Number(row.id),
        combo_id: Number(row.combo_id),
        product_id: Number(row.product_id),
        variant_id: row.variant_id ? Number(row.variant_id) : null,
        quantity: Number(row.quantity),
        discount_percentage: Number(row.discount_percentage),
        original_price: Number(row.original_price),
        offer_price: Number(row.offer_price),
        product_name: row.product_name,
        variant_name: row.variant_name,
        cost_price: Number(row.cost_price) || 0,
      })
      itemsByCombo.set(row.combo_id, list)
    }

    const combos: ProductCombo[] = combosRows.map((c: any) => ({
      id: Number(c.id),
      name: c.name,
      description: c.description,
      image_url: c.image_url,
      original_total: Number(c.original_total),
      calculated_total: Number(c.calculated_total),
      combo_price: Number(c.combo_price),
      is_active: Boolean(c.is_active),
      start_date: c.start_date,
      end_date: c.end_date,
      approval_status: c.approval_status || "approved",
      reviewed_by: c.reviewed_by ? Number(c.reviewed_by) : null,
      reviewed_at: c.reviewed_at,
      rejection_reason: c.rejection_reason,
      created_by: c.created_by ? Number(c.created_by) : null,
      created_at: c.created_at,
      updated_at: c.updated_at,
      items: itemsByCombo.get(Number(c.id)) || [],
    }))

    return { success: true, combos }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to load approved combos" }
  }
}

export async function approveProductCombo(
  id: number,
  adminId?: number | null
): Promise<{ success: boolean; error?: string }> {
  try {
    await sql`
      UPDATE product_combos
      SET
        approval_status = 'approved',
        is_active = true,
        reviewed_by = ${adminId || null},
        reviewed_at = CURRENT_TIMESTAMP,
        rejection_reason = NULL,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ${id}
    `
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to approve combo" }
  }
}

export async function rejectProductCombo(
  id: number,
  reason: string,
  adminId?: number | null
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!reason?.trim()) {
      return { success: false, error: "Rejection reason is required" }
    }
    await sql`
      UPDATE product_combos
      SET
        approval_status = 'rejected',
        reviewed_by = ${adminId || null},
        reviewed_at = CURRENT_TIMESTAMP,
        rejection_reason = ${reason.trim()},
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ${id}
    `
    return { success: true }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to reject combo" }
  }
}

export async function getApprovedLiveCombos(deviceId?: number): Promise<{
  success: boolean
  combos?: ProductCombo[]
  error?: string
}> {
  try {
    const combosRows = deviceId
      ? await sql`
          SELECT
            id, name, description, image_url,
            original_total::numeric AS original_total,
            calculated_total::numeric AS calculated_total,
            combo_price::numeric AS combo_price,
            is_active, start_date::text AS start_date, end_date::text AS end_date,
            approval_status, reviewed_by, reviewed_at::text AS reviewed_at, rejection_reason,
            created_by, created_at::text AS created_at, updated_at::text AS updated_at
          FROM product_combos
          WHERE approval_status = 'approved'
            AND is_active = true
            AND (start_date IS NULL OR start_date <= CURRENT_DATE)
            AND (end_date IS NULL OR end_date >= CURRENT_DATE)
            AND device_id = ${deviceId}
          ORDER BY created_at DESC
        `
      : await sql`
          SELECT
            id, name, description, image_url,
            original_total::numeric AS original_total,
            calculated_total::numeric AS calculated_total,
            combo_price::numeric AS combo_price,
            is_active, start_date::text AS start_date, end_date::text AS end_date,
            approval_status, reviewed_by, reviewed_at::text AS reviewed_at, rejection_reason,
            created_by, created_at::text AS created_at, updated_at::text AS updated_at
          FROM product_combos
          WHERE approval_status = 'approved'
            AND is_active = true
            AND (start_date IS NULL OR start_date <= CURRENT_DATE)
            AND (end_date IS NULL OR end_date >= CURRENT_DATE)
          ORDER BY created_at DESC
        `

    const comboIds = combosRows.map((c: any) => c.id)
    let itemRows: any[] = []
    if (comboIds.length > 0) {
      itemRows = await sql`
        SELECT
          pci.id, pci.combo_id, pci.product_id, pci.variant_id, pci.quantity,
          pci.discount_percentage::numeric AS discount_percentage,
          pci.original_price::numeric AS original_price,
          pci.offer_price::numeric AS offer_price,
          p.name AS product_name, pv.name AS variant_name,
          COALESCE(NULLIF(pv.wholesale_price, 0), p.wholesale_price, 0)::numeric AS cost_price
        FROM product_combo_items pci
        JOIN products p ON p.id = pci.product_id
        LEFT JOIN product_variants pv ON pv.id = pci.variant_id
        WHERE pci.combo_id = ANY(${comboIds})
        ORDER BY pci.id ASC
      `
    }

    const itemsByCombo = new Map<number, ProductComboItem[]>()
    for (const row of itemRows) {
      const list = itemsByCombo.get(row.combo_id) || []
      list.push({
        id: Number(row.id),
        combo_id: Number(row.combo_id),
        product_id: Number(row.product_id),
        variant_id: row.variant_id ? Number(row.variant_id) : null,
        quantity: Number(row.quantity),
        discount_percentage: Number(row.discount_percentage),
        original_price: Number(row.original_price),
        offer_price: Number(row.offer_price),
        product_name: row.product_name,
        variant_name: row.variant_name,
        cost_price: Number(row.cost_price) || 0,
      })
      itemsByCombo.set(row.combo_id, list)
    }

    const combos: ProductCombo[] = combosRows.map((c: any) => ({
      id: Number(c.id),
      name: c.name,
      description: c.description,
      image_url: c.image_url,
      original_total: Number(c.original_total),
      calculated_total: Number(c.calculated_total),
      combo_price: Number(c.combo_price),
      is_active: Boolean(c.is_active),
      start_date: c.start_date,
      end_date: c.end_date,
      approval_status: c.approval_status || "approved",
      reviewed_by: c.reviewed_by ? Number(c.reviewed_by) : null,
      reviewed_at: c.reviewed_at,
      rejection_reason: c.rejection_reason,
      created_by: c.created_by ? Number(c.created_by) : null,
      created_at: c.created_at,
      updated_at: c.updated_at,
      items: itemsByCombo.get(Number(c.id)) || [],
    }))

    return { success: true, combos }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to load live combos" }
  }
}

export async function verifyComboOrderPricing(
  comboId: number,
  selectedItems: ComboOrderItemInput[]
): Promise<{
  success: boolean
  pricing?: ComboOrderPricingResult
  error?: string
}> {
  try {
    const [comboRow] = await sql`
      SELECT
        id, name, is_active,
        start_date::text AS start_date,
        end_date::text AS end_date,
        approval_status
      FROM product_combos
      WHERE id = ${comboId}
      LIMIT 1
    `

    if (!comboRow) {
      return { success: false, error: "Combo not found" }
    }

    if (
      !isComboLive({
        is_active: Boolean(comboRow.is_active),
        start_date: comboRow.start_date,
        end_date: comboRow.end_date,
        approval_status: comboRow.approval_status,
      })
    ) {
      return { success: false, error: "Combo is not currently active or approved" }
    }

    const itemRows = await sql`
      SELECT
        id, combo_id, product_id, variant_id, quantity,
        discount_percentage::numeric AS discount_percentage,
        original_price::numeric AS original_price,
        offer_price::numeric AS offer_price
      FROM product_combo_items
      WHERE combo_id = ${comboId}
      ORDER BY id ASC
    `

    const comboItems: ProductComboItem[] = itemRows.map((row: any) => ({
      id: Number(row.id),
      combo_id: Number(row.combo_id),
      product_id: Number(row.product_id),
      variant_id: row.variant_id ? Number(row.variant_id) : null,
      quantity: Number(row.quantity),
      discount_percentage: Number(row.discount_percentage),
      original_price: Number(row.original_price),
      offer_price: Number(row.offer_price),
    }))

    const pricing = calculateCustomerComboPricing(comboItems, selectedItems)
    return { success: true, pricing }
  } catch (error: any) {
    return { success: false, error: error.message || "Failed to verify combo pricing" }
  }
}
