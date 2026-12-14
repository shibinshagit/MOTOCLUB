"use server"

import { sql } from "@/lib/db"
import { revalidatePath } from "next/cache"
import { collectCustomerCredit } from "./customer-payment-actions"
import { paySupplierCredit } from "./supplier-payment-actions"

export async function linkCustomerAndSupplier(customerId: number, supplierId: number | null) {
  try {

    if (!customerId) {
      return { success: false, message: "Customer ID is required" }
    }

    if (supplierId) {
      // Unlink any other customer currently linked to this supplier
      await sql`
        UPDATE customers
        SET linked_supplier_id = NULL
        WHERE linked_supplier_id = ${supplierId} AND id != ${customerId}
      `
    }

    await sql`
      UPDATE customers
      SET linked_supplier_id = ${supplierId}
      WHERE id = ${customerId}
    `

    console.log("linkCustomerAndSupplier: linked", { customerId, supplierId })
    return { success: true }
  } catch (error) {
    console.error("linkCustomerAndSupplier error:", error)
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to link customer and supplier",
    }
  }
}

export async function linkSupplierToCustomer(supplierId: number, customerId: number | null) {
  try {

    if (!supplierId) {
      return { success: false, message: "Supplier ID is required" }
    }

    // Clear any existing customer linked to this supplier
    await sql`
      UPDATE customers
      SET linked_supplier_id = NULL
      WHERE linked_supplier_id = ${supplierId}
    `

    if (customerId) {
      await sql`
        UPDATE customers
        SET linked_supplier_id = ${supplierId}
        WHERE id = ${customerId}
      `
    }

    console.log("linkSupplierToCustomer: linked", { supplierId, customerId })
    return { success: true }
  } catch (error) {
    console.error("linkSupplierToCustomer error:", error)
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to link supplier and customer",
    }
  }
}

export interface LinkedPartyBalance {
  linked: boolean
  customerId?: number
  customerName?: string
  supplierId?: number
  supplierName?: string
  receivable: number
  payable: number
  netBalance: number // positive = they owe us (receivable), negative = we owe them (payable)
  maxCrossSettle: number
}

export async function getLinkedPartyBalance(params: {
  customerId?: number
  supplierId?: number
}): Promise<{ success: boolean; data?: LinkedPartyBalance; message?: string }> {
  try {

    let customerId = params.customerId
    let supplierId = params.supplierId
    let customerName = ""
    let supplierName = ""

    if (customerId && !supplierId) {
      const rows = await sql`
        SELECT c.id, c.name, c.linked_supplier_id, s.name AS supplier_name
        FROM customers c
        LEFT JOIN suppliers s ON s.id = c.linked_supplier_id
        WHERE c.id = ${customerId}
        LIMIT 1
      `
      if (rows.length === 0 || !rows[0].linked_supplier_id) {
        return {
          success: true,
          data: { linked: false, receivable: 0, payable: 0, netBalance: 0, maxCrossSettle: 0 },
        }
      }
      supplierId = Number(rows[0].linked_supplier_id)
      customerName = String(rows[0].name || "")
      supplierName = String(rows[0].supplier_name || "")
    } else if (supplierId && !customerId) {
      const rows = await sql`
        SELECT c.id AS customer_id, c.name AS customer_name, s.id AS supplier_id, s.name AS supplier_name
        FROM suppliers s
        LEFT JOIN customers c ON c.linked_supplier_id = s.id
        WHERE s.id = ${supplierId}
        LIMIT 1
      `
      if (rows.length === 0 || !rows[0].customer_id) {
        return {
          success: true,
          data: { linked: false, receivable: 0, payable: 0, netBalance: 0, maxCrossSettle: 0 },
        }
      }
      customerId = Number(rows[0].customer_id)
      customerName = String(rows[0].customer_name || "")
      supplierName = String(rows[0].supplier_name || "")
    } else if (!customerId || !supplierId) {
      return {
        success: true,
        data: { linked: false, receivable: 0, payable: 0, netBalance: 0, maxCrossSettle: 0 },
      }
    } else {
      const [cRows, sRows] = await Promise.all([
        sql`SELECT name FROM customers WHERE id = ${customerId} LIMIT 1`,
        sql`SELECT name FROM suppliers WHERE id = ${supplierId} LIMIT 1`,
      ])
      customerName = String(cRows[0]?.name || "")
      supplierName = String(sRows[0]?.name || "")
    }

    const [recRows, payRows] = await Promise.all([
      sql`
        SELECT COALESCE(SUM(GREATEST(total_amount - COALESCE(received_amount, 0), 0)), 0) AS receivable
        FROM sales
        WHERE customer_id = ${customerId}
          AND LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
      `,
      sql`
        SELECT COALESCE(SUM(GREATEST(total_amount - COALESCE(received_amount, 0), 0)), 0) AS payable
        FROM purchases
        WHERE (TRIM(supplier) = TRIM(${supplierName}) OR LOWER(TRIM(supplier)) = LOWER(TRIM(${supplierName})))
          AND LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'returned')
      `,
    ])

    const receivable = Math.max(0, Number(recRows[0]?.receivable || 0))
    const payable = Math.max(0, Number(payRows[0]?.payable || 0))
    const netBalance = receivable - payable
    const maxCrossSettle = Math.min(receivable, payable)

    return {
      success: true,
      data: {
        linked: true,
        customerId,
        customerName,
        supplierId,
        supplierName,
        receivable,
        payable,
        netBalance,
        maxCrossSettle,
      },
    }
  } catch (error) {
    console.error("getLinkedPartyBalance error:", error)
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to fetch linked party balance",
    }
  }
}

export async function executeCrossSettle(params: {
  customerId: number
  supplierId: number
  amount: number
  userId: number
  deviceId: number
  notes?: string
}) {
  const { customerId, supplierId, amount, userId, deviceId, notes } = params

  if (!customerId || !supplierId || !userId || !deviceId) {
    return { success: false, message: "Missing required parameters" }
  }

  const safeAmount = Math.max(0, Number(amount) || 0)
  if (safeAmount <= 0) {
    return { success: false, message: "Cross Settle amount must be greater than zero" }
  }

  try {
    const balanceRes = await getLinkedPartyBalance({ customerId, supplierId })
    if (!balanceRes.success || !balanceRes.data || !balanceRes.data.linked) {
      return { success: false, message: "Customer and Supplier are not linked" }
    }

    const maxAllowed = balanceRes.data.maxCrossSettle
    if (safeAmount > maxAllowed + 0.01) {
      return {
        success: false,
        message: `Amount (₹${safeAmount.toFixed(2)}) exceeds maximum Cross Settle amount (₹${maxAllowed.toFixed(2)})`,
      }
    }

    const ref = `CS-${Date.now()}`
    const fullNote = `[Cross Settle ${ref}]${notes?.trim() ? ` ${notes.trim()}` : ""}`

    const custRes = await collectCustomerCredit(
      customerId,
      safeAmount,
      userId,
      deviceId,
      "Cross Settlement",
      fullNote,
      new Date(),
    )

    if (!custRes.success) {
      return { success: false, message: custRes.message || "Failed to settle customer receivable" }
    }

    const suppRes = await paySupplierCredit(
      supplierId,
      safeAmount,
      userId,
      deviceId,
      "Cross Settlement",
      fullNote,
      new Date(),
    )

    if (!suppRes.success) {
      return {
        success: false,
        message: suppRes.message || "Customer side settled, but supplier side failed. Please check supplier ledger.",
      }
    }

    revalidatePath("/dashboard")
    return {
      success: true,
      ref,
      amount: safeAmount,
      message: `Cross Settled ₹${safeAmount.toFixed(2)} (${ref})`,
    }
  } catch (error) {
    console.error("executeCrossSettle error:", error)
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to execute Cross Settle",
    }
  }
}

export async function listLinkableSuppliers(userId?: number) {
  try {
    const rows = userId
      ? await sql`SELECT id, name, phone FROM suppliers WHERE created_by = ${userId} ORDER BY name ASC`
      : await sql`SELECT id, name, phone FROM suppliers ORDER BY name ASC`
    return {
      success: true,
      data: rows.map((r: any) => ({
        id: Number(r.id),
        name: String(r.name || ""),
        phone: r.phone ? String(r.phone) : "",
      })),
    }
  } catch (error) {
    console.error("listLinkableSuppliers error:", error)
    return { success: false, data: [] }
  }
}

export async function listLinkableCustomers() {
  try {
    const rows = await sql`
      SELECT id, name, phone, linked_supplier_id
      FROM customers
      ORDER BY name ASC
    `
    return {
      success: true,
      data: rows.map((r: any) => ({
        id: Number(r.id),
        name: String(r.name || ""),
        phone: r.phone ? String(r.phone) : "",
        linked_supplier_id: r.linked_supplier_id ? Number(r.linked_supplier_id) : null,
      })),
    }
  } catch (error) {
    console.error("listLinkableCustomers error:", error)
    return { success: false, data: [] }
  }
}
