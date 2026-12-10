"use server"

import { addDays, parseISO, format } from "date-fns"
import postgres from "postgres"
import { sql, getLastError, resetConnectionState } from "@/lib/db"
import { revalidatePath } from "next/cache"
import { getStaffSession } from "@/lib/staff-session"
import { recordPurchaseTransaction, recordPurchaseAdjustment, deletePurchaseTransaction } from "./simplified-accounting"
import { getSupplierCreditSummary } from "./supplier-payment-actions"
import { adjustDeviceProductStock } from "@/lib/inventory-service"
import { allocatePurchaseCosts } from "@/lib/purchase-courier"
import { getDeviceCompanyId } from "@/lib/device-company"
import { ensureDateTime } from "@/lib/utils"

export async function getPurchases() {
  try {
    const purchases = await sql`
      SELECT * FROM purchases
      ORDER BY purchase_date DESC
    `

    return { success: true, data: purchases }
  } catch (error) {
    console.error("Get purchases error:", error)
    return { success: false, message: "Failed to fetch purchases" }
  }
}

interface GetUserPurchasesOptions {
  limit?: number
  searchTerm?: string
  dateFrom?: string
  dateTo?: string
}

function getExclusiveEndDate(dateTo: string): string {
  return format(addDays(parseISO(dateTo), 1), "yyyy-MM-dd")
}

async function queryDevicePurchases(deviceId: number, options: GetUserPurchasesOptions = {}) {
  const { limit, searchTerm, dateFrom, dateTo } = options
  const normalizedSearch = searchTerm?.trim() || null
  const searchPattern = normalizedSearch ? `%${normalizedSearch}%` : null
  // A leading # is how the list displays purchase numbers. Treat it as an ID search
  // without preventing the same term from matching invoice or batch text.
  const purchaseNumberPattern = normalizedSearch ? `%${normalizedSearch.replace(/^#/, "")}%` : null
  const endExclusive = dateTo ? getExclusiveEndDate(dateTo) : null

  return sql`
    SELECT 
      p.*,
      COALESCE(
        (
          SELECT COALESCE(SUM(ft.debit_amount), 0)
          FROM financial_transactions ft
          WHERE ft.reference_type = 'purchase'
            AND ft.reference_id = p.id
            AND ft.transaction_type = 'purchase_shipping'
            AND ft.debit_amount > 0
        ),
        0
      ) as courier_paid,
      COALESCE(
        (
          SELECT STRING_AGG(
            CONCAT(
              pr2.name,
              CASE 
                WHEN pv2.name IS NOT NULL AND pv2.name != '' AND LOWER(pv2.name) != 'default' AND LOWER(pv2.name) != 'default variant' 
                THEN CONCAT(' (', pv2.name, ')')
                ELSE ''
              END,
              ' × ', pi2.quantity
            ), ', '
          )
          FROM purchase_items pi2
          LEFT JOIN products pr2 ON pr2.id = pi2.product_id
          LEFT JOIN product_variants pv2 ON pv2.id = pi2.product_variant_id
          WHERE pi2.purchase_id = p.id
        ), '—'
      ) AS items_summary
    FROM purchases p
    WHERE p.device_id = ${deviceId}
      AND (${dateFrom}::date IS NULL OR p.purchase_date >= ${dateFrom}::date)
      AND (${endExclusive}::date IS NULL OR p.purchase_date < ${endExclusive}::date)
      AND (
        ${searchPattern}::text IS NULL
        OR p.supplier ILIKE ${searchPattern}
        OR EXISTS (
          SELECT 1 FROM suppliers s
          WHERE LOWER(TRIM(s.name)) = LOWER(TRIM(p.supplier))
            AND s.name ILIKE ${searchPattern}
        )
        OR EXISTS (
          SELECT 1 FROM purchase_items pi
          LEFT JOIN products pr ON pr.id = pi.product_id
          LEFT JOIN product_variants pv ON pv.id = pi.product_variant_id
          LEFT JOIN product_batches b ON b.id = pi.batch_id
          WHERE pi.purchase_id = p.id
            AND (
              pr.name ILIKE ${searchPattern}
              OR pv.name ILIKE ${searchPattern}
              OR b.batch_no ILIKE ${searchPattern}
            )
        )
        OR p.invoice_number ILIKE ${searchPattern}
        OR p.supplier_invoice_number ILIKE ${searchPattern}
        OR p.status ILIKE ${searchPattern}
        OR p.purchase_status ILIKE ${searchPattern}
        OR p.purchase_type ILIKE ${searchPattern}
        OR p.notes ILIKE ${searchPattern}
        OR CAST(p.id AS TEXT) ILIKE ${purchaseNumberPattern}
      )
    ORDER BY p.purchase_date DESC, p.id DESC
    LIMIT ${limit ?? null}
  `
}

// ---------------------------------------------------------------------------
// Server-side paginated Purchase list, KPI summary and column-filter options.
// All three share the same WHERE builder so list, KPIs and filters can never disagree.
// ---------------------------------------------------------------------------

export type PurchaseColumnKey =
  | "purchaseId"
  | "status"
  | "date"
  | "supplier"
  | "products"
  | "payment"
  | "total"
  | "paid"
  | "balance"
  | "delivery"
  | "type"

export type PurchaseColumnFilters = Partial<Record<PurchaseColumnKey, { contains?: string; selected?: string[] }>>

const PURCHASE_COLUMN_KEYS: PurchaseColumnKey[] = [
  "purchaseId",
  "status",
  "date",
  "supplier",
  "products",
  "payment",
  "total",
  "paid",
  "balance",
  "delivery",
  "type",
]

function purchaseItemsSummarySql(alias: string) {
  return `COALESCE((
    SELECT STRING_AGG(
      CONCAT(
        pr2.name,
        CASE
          WHEN pv2.name IS NOT NULL AND pv2.name != '' AND LOWER(pv2.name) != 'default' AND LOWER(pv2.name) != 'default variant'
          THEN CONCAT(' (', pv2.name, ')')
          ELSE ''
        END,
        ' × ', pi2.quantity
      ), ', '
    )
    FROM purchase_items pi2
    LEFT JOIN products pr2 ON pr2.id = pi2.product_id
    LEFT JOIN product_variants pv2 ON pv2.id = pi2.product_variant_id
    WHERE pi2.purchase_id = ${alias}.id
  ), '—')`
}

// Mirrors the browser helpers in purchase-tab.tsx (normalizePaymentStatus / getPaidAmount / getRemainingAmount).
const P_NORM_STATUS = `(CASE WHEN COALESCE(p.status, '') = 'Partial' THEN 'Cancelled' ELSE COALESCE(p.status, '') END)`
const P_TOTAL = `COALESCE(p.total_amount, 0)::numeric`
const P_RECEIVED = `COALESCE(p.received_amount, 0)::numeric`
const P_COURIER_PAID = `COALESCE((SELECT SUM(ft.debit_amount) FROM financial_transactions ft WHERE ft.reference_type = 'purchase' AND ft.reference_id = p.id AND ft.transaction_type = 'purchase_shipping' AND ft.debit_amount > 0), 0)::numeric`
const P_PAID = `(CASE WHEN ${P_NORM_STATUS} = 'Cancelled' THEN 0 WHEN ${P_NORM_STATUS} = 'Paid' THEN ${P_TOTAL} ELSE LEAST(${P_TOTAL}, ${P_RECEIVED} + ${P_COURIER_PAID}) END)`
const P_REMAINING = `(CASE WHEN ${P_NORM_STATUS} IN ('Cancelled', 'Paid') THEN 0 ELSE GREATEST(0, ${P_TOTAL} - LEAST(${P_TOTAL}, ${P_RECEIVED} + ${P_COURIER_PAID})) END)`
const P_DELIVERED = `(COALESCE(NULLIF(p.purchase_status, ''), 'Delivered') = 'Delivered')`
const numText = (expr: string) => `TRIM(TO_CHAR(ROUND(${expr}, 2), 'FM999999999990.00'))`

// SQL expression producing the same cell value the table's Excel filters used in the browser.
// Money columns use a plain 2-decimal number; the browser formats it for display.
const PURCHASE_COLUMN_EXPR: Record<PurchaseColumnKey, string> = {
  purchaseId: `p.id::text`,
  status: P_NORM_STATUS,
  date: `TO_CHAR(p.purchase_date, 'DD-MM-YYYY')`,
  supplier: `COALESCE(NULLIF(p.supplier, ''), '—')`,
  products: purchaseItemsSummarySql("p"),
  payment: `(CASE WHEN ${P_NORM_STATUS} IN ('Credit', 'Cancelled') THEN '—' ELSE COALESCE(NULLIF(p.payment_method, ''), 'Cash') END)`,
  total: numText(P_TOTAL),
  paid: numText(P_PAID),
  balance: numText(P_REMAINING),
  delivery: `COALESCE(NULLIF(p.purchase_status, ''), 'Delivered')`,
  type: `COALESCE(NULLIF(p.purchase_type, ''), 'Stock')`,
}

// Newest-first ordering for dropdown options of high-cardinality columns (others sort by value).
const PURCHASE_FACET_ORDER: Partial<Record<PurchaseColumnKey, string>> = {
  purchaseId: `MAX(p.id) DESC`,
  date: `MAX(p.purchase_date) DESC`,
  total: `MAX(${P_TOTAL}) DESC`,
  paid: `MAX(${P_PAID}) DESC`,
  balance: `MAX(${P_REMAINING}) DESC`,
}

const PURCHASE_FACET_LIMIT = 300

// $1 device, $2 dateFrom, $3 dateToExclusive, $4 search pattern, $5 purchase-number pattern
const PURCHASE_BASE_WHERE = `
  p.device_id = $1
  AND ($2::date IS NULL OR p.purchase_date >= $2::date)
  AND ($3::date IS NULL OR p.purchase_date < $3::date)
  AND (
    $4::text IS NULL
    OR p.supplier ILIKE $4
    OR EXISTS (
      SELECT 1 FROM suppliers s
      WHERE LOWER(TRIM(s.name)) = LOWER(TRIM(p.supplier))
        AND s.name ILIKE $4
    )
    OR EXISTS (
      SELECT 1 FROM purchase_items pi
      LEFT JOIN products pr ON pr.id = pi.product_id
      LEFT JOIN product_variants pv ON pv.id = pi.product_variant_id
      LEFT JOIN product_batches b ON b.id = pi.batch_id
      WHERE pi.purchase_id = p.id
        AND (
          pr.name ILIKE $4
          OR pv.name ILIKE $4
          OR b.batch_no ILIKE $4
        )
    )
    OR p.invoice_number ILIKE $4
    OR p.supplier_invoice_number ILIKE $4
    OR p.status ILIKE $4
    OR p.purchase_status ILIKE $4
    OR p.purchase_type ILIKE $4
    OR p.notes ILIKE $4
    OR CAST(p.id AS TEXT) ILIKE $5
  )`

// $6..$(5+N) contains (one per column), $(6+N)..$(5+2N) selected values as a JSON array (NULL = no filter)
const PURCHASE_COLUMN_WHERE = PURCHASE_COLUMN_KEYS.map((key, i) => {
  const c = 6 + i
  const sel = 6 + PURCHASE_COLUMN_KEYS.length + i
  const expr = PURCHASE_COLUMN_EXPR[key]
  // The selected-values parameter is cast through text so the driver binds a plain string, then parsed as JSON.
  return `($${c}::text IS NULL OR POSITION(LOWER($${c}) IN LOWER(${expr})) > 0)
  AND ($${sel}::text IS NULL OR ${expr} IN (SELECT jsonb_array_elements_text(($${sel}::text)::jsonb)))`
}).join("\n  AND ")

function buildPurchaseFilterParams(
  deviceId: number,
  options: { dateFrom?: string; dateTo?: string; searchTerm?: string; columnFilters?: PurchaseColumnFilters },
) {
  const search = options.searchTerm?.trim() || null
  const endExclusive = options.dateTo ? getExclusiveEndDate(options.dateTo) : null
  const params: any[] = [
    deviceId,
    options.dateFrom || null,
    endExclusive,
    search ? `%${search}%` : null,
    search ? `%${search.replace(/^#/, "")}%` : null,
  ]
  for (const key of PURCHASE_COLUMN_KEYS) {
    const contains = options.columnFilters?.[key]?.contains?.trim()
    params.push(contains ? contains : null)
  }
  for (const key of PURCHASE_COLUMN_KEYS) {
    const selected = options.columnFilters?.[key]?.selected
    params.push(Array.isArray(selected) && selected.length > 0 ? JSON.stringify(selected) : null)
  }
  return params
}

// Runs parameterised SQL through the shared `sql` client by splitting at $n placeholders, which is
// exactly what a tagged template call does. Every value stays a bound parameter.
function runPurchaseSql(text: string, params: any[]) {
  const strings: string[] = []
  const values: any[] = []
  let last = 0
  for (const match of text.matchAll(/\$(\d+)/g)) {
    strings.push(text.slice(last, match.index))
    values.push(params[Number(match[1]) - 1])
    last = (match.index as number) + match[0].length
  }
  strings.push(text.slice(last))
  const template = Object.assign(strings, { raw: strings }) as unknown as TemplateStringsArray
  return (sql as any)(template, ...values)
}

interface GetPaginatedPurchasesOptions {
  page?: number
  pageSize?: number
  dateFrom?: string
  dateTo?: string
  searchTerm?: string
  columnFilters?: PurchaseColumnFilters
}

export async function getPaginatedUserPurchases(deviceId: number, options: GetPaginatedPurchasesOptions = {}) {
  if (!deviceId) {
    return { success: false, message: "Device ID is required", data: [], totalCount: 0, page: 1, totalPages: 0 }
  }

  resetConnectionState()

  const page = Math.max(1, Math.floor(options.page || 1))
  const pageSize = Math.max(1, Math.min(1000, Math.floor(options.pageSize || 25)))
  const offset = (page - 1) * pageSize

  try {
    const filterParams = buildPurchaseFilterParams(deviceId, options)
    const params = [...filterParams, pageSize, offset]
    const text = `
      SELECT q.*, ${purchaseItemsSummarySql("q")} AS items_summary,
        COALESCE((
          SELECT SUM(ft.debit_amount)
          FROM financial_transactions ft
          WHERE ft.reference_type = 'purchase'
            AND ft.reference_id = q.id
            AND ft.transaction_type = 'purchase_shipping'
            AND ft.debit_amount > 0
        ), 0)::float8 AS courier_paid
      FROM (
        SELECT p.*, COUNT(*) OVER() AS total_count
        FROM purchases p
        WHERE ${PURCHASE_BASE_WHERE}
          AND ${PURCHASE_COLUMN_WHERE}
        ORDER BY p.purchase_date DESC, p.id DESC
        LIMIT $26 OFFSET $27
      ) q
      ORDER BY q.purchase_date DESC, q.id DESC`
    const rows: any[] = await runPurchaseSql(text, params)

    let totalCount = rows.length > 0 ? Number(rows[0].total_count) : 0
    if (rows.length === 0 && page > 1) {
      const countRows = await runPurchaseSql(
        `SELECT COUNT(*)::int AS n FROM purchases p WHERE ${PURCHASE_BASE_WHERE} AND ${PURCHASE_COLUMN_WHERE}`,
        filterParams,
      )
      totalCount = Number(countRows[0]?.n || 0)
    }
    const data = rows.map(({ total_count: _total, ...rest }) => rest)

    return { success: true, data, totalCount, page, totalPages: Math.ceil(totalCount / pageSize) }
  } catch (error) {
    console.error("Get paginated purchases error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}.`,
      data: [],
      totalCount: 0,
      page: 1,
      totalPages: 0,
    }
  }
}

export async function getPurchaseSummary(
  deviceId: number,
  options: Omit<GetPaginatedPurchasesOptions, "page" | "pageSize"> = {},
) {
  const empty = { count: 0, total: 0, paid: 0, remaining: 0, delivered: 0 }
  if (!deviceId) return { success: false, summary: empty }

  resetConnectionState()

  try {
    const rows = await runPurchaseSql(
      `SELECT
         COUNT(*)::int AS count,
         COALESCE(SUM(${P_TOTAL}), 0)::float8 AS total,
         COALESCE(SUM(${P_PAID}), 0)::float8 AS paid,
         COALESCE(SUM(${P_REMAINING}), 0)::float8 AS remaining,
         (COUNT(*) FILTER (WHERE ${P_DELIVERED}))::int AS delivered
       FROM purchases p
       WHERE ${PURCHASE_BASE_WHERE}
         AND ${PURCHASE_COLUMN_WHERE}`,
      buildPurchaseFilterParams(deviceId, options),
    )
    const r = rows[0] || {}
    return {
      success: true,
      summary: {
        count: Number(r.count || 0),
        total: Number(r.total || 0),
        paid: Number(r.paid || 0),
        remaining: Number(r.remaining || 0),
        delivered: Number(r.delivered || 0),
      },
    }
  } catch (error) {
    console.error("Get purchase summary error:", error)
    return { success: false, summary: empty }
  }
}

// Distinct values for the Excel column-filter dropdowns. Like the old browser behaviour, options reflect the
// selected date range and search only (not the other column filters). Loaded lazily when a dropdown opens.
export async function getPurchaseFilterOptions(
  deviceId: number,
  options: { dateFrom?: string; dateTo?: string; searchTerm?: string } = {},
) {
  if (!deviceId) return { success: false, options: {}, truncated: {} }

  resetConnectionState()

  try {
    const selects = PURCHASE_COLUMN_KEYS.map((key) => {
      const expr = PURCHASE_COLUMN_EXPR[key]
      const order = PURCHASE_FACET_ORDER[key] || expr
      return `(SELECT '${key}' AS k, v FROM (
        SELECT ${expr} AS v FROM purchases p WHERE ${PURCHASE_BASE_WHERE} GROUP BY ${expr} ORDER BY ${order} LIMIT ${PURCHASE_FACET_LIMIT + 1}
      ) x_${key})`
    })
    const rows: { k: PurchaseColumnKey; v: string }[] = await runPurchaseSql(
      selects.join("\nUNION ALL\n"),
      buildPurchaseFilterParams(deviceId, options).slice(0, 5),
    )
    const out: Partial<Record<PurchaseColumnKey, string[]>> = {}
    const truncated: Partial<Record<PurchaseColumnKey, boolean>> = {}
    for (const key of PURCHASE_COLUMN_KEYS) {
      const values = rows.filter((r) => r.k === key).map((r) => r.v)
      truncated[key] = values.length > PURCHASE_FACET_LIMIT
      out[key] = values.slice(0, PURCHASE_FACET_LIMIT)
    }
    return { success: true, options: out, truncated }
  } catch (error) {
    console.error("Get purchase filter options error:", error)
    return { success: false, options: {}, truncated: {} }
  }
}

export async function getUserPurchases(
  deviceId: number,
  limitOrOptions: number | GetUserPurchasesOptions = 500,
  searchTerm?: string,
) {
  if (!deviceId) {
    return { success: false, message: "Device ID is required", data: [] }
  }

  const options: GetUserPurchasesOptions =
    typeof limitOrOptions === "object"
      ? limitOrOptions
      : { limit: limitOrOptions, searchTerm }

  resetConnectionState()

  try {
    // The list only needs the row summary (items_summary is built in SQL). Items and payments are loaded
    // on demand by getPurchaseDetails when a purchase is viewed or edited.
    const purchases = await queryDevicePurchases(deviceId, options)

    return { success: true, data: purchases }
  } catch (error) {
    console.error("Get device purchases error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: [],
    }
  }
}

export async function getPurchaseDetails(purchaseId: number) {
  try {
    const purchaseItems = await sql`
      SELECT 
        pi.*, 
        p.name as product_name, 
        p.category,
        pv.name as variant_name,
        pb.batch_no as batch_no
      FROM purchase_items pi
      JOIN products p ON pi.product_id = p.id
      LEFT JOIN product_variants pv ON pi.product_variant_id = pv.id
      LEFT JOIN product_batches pb ON pi.batch_id = pb.id
      WHERE pi.purchase_id = ${purchaseId}
    `

    const purchase = await sql`
      SELECT * FROM purchases
      WHERE id = ${purchaseId}
    `

    if (purchase.length === 0) {
      return { success: false, message: "Purchase not found" }
    }

    const paymentsResult = await sql`
      SELECT id, payment_method, amount, reference_number, notes
      FROM transaction_payments
      WHERE purchase_id = ${purchaseId}
      ORDER BY id ASC
    `

    const paymentsList = paymentsResult.map((p: any) => ({
      id: p.id,
      paymentMethod: p.payment_method,
      amount: Number(p.amount) || 0,
      referenceNumber: p.reference_number || undefined,
      notes: p.notes || undefined,
    }))

    let returnsList: any[] = []
    try {
      const returnsRows = await sql`
        SELECT pr.id, pr.return_number, pr.calculated_return_value, pr.refund_amount, pr.status, pr.created_at,
          (
            SELECT json_agg(json_build_object(
              'productName', p.name,
              'variantName', pv.name,
              'returnedQuantity', pri.returned_quantity
            ))
            FROM purchase_return_items pri
            LEFT JOIN products p ON p.id = pri.product_id
            LEFT JOIN product_variants pv ON pv.id = pri.product_variant_id
            WHERE pri.purchase_return_id = pr.id
          ) as items
        FROM purchase_returns pr
        WHERE pr.purchase_id = ${purchaseId}
        ORDER BY pr.created_at DESC
      `
      returnsList = returnsRows.map((r: any) => ({
        id: r.id,
        returnNumber: r.return_number,
        calculatedReturnValue: Number(r.calculated_return_value) || 0,
        refundAmount: Number(r.refund_amount) || 0,
        status: r.status,
        createdAt: r.created_at,
        items: r.items || []
      }))
    } catch (e) {
      // Table might not exist yet
    }

    let courierPaid = 0
    const courierPayments: Array<{ paymentMethod: string; amount: number; transactionDate?: string | Date | null }> = []
    const pRow = purchase[0]
    const isDropship = (pRow.purchase_type || "").toLowerCase() === "dropship"
    if (isDropship && pRow.notes) {
      const match = String(pRow.notes).match(/(?:Job Card|Order|Sale)\s*#(\d+)/i)
      if (match) {
        const linkedSaleId = parseInt(match[1], 10)
        const saleShipRows = await sql`
          SELECT debit_amount, payment_method, COALESCE(transaction_date, created_at) as tx_date
          FROM financial_transactions
          WHERE reference_type = 'sale'
            AND reference_id = ${linkedSaleId}
            AND transaction_type = 'sale_shipping'
            AND debit_amount > 0
          ORDER BY COALESCE(transaction_date, created_at) ASC
        `
        for (const r of saleShipRows) {
          const amt = Number(r.debit_amount) || 0
          courierPaid += amt
          courierPayments.push({
            paymentMethod: `Courier (${r.payment_method || "Cash"})`,
            amount: amt,
            transactionDate: r.tx_date,
          })
        }
      }
    } else {
      const shipRows = await sql`
        SELECT debit_amount, payment_method, COALESCE(transaction_date, created_at) as tx_date
        FROM financial_transactions
        WHERE reference_type = 'purchase'
          AND reference_id = ${purchaseId}
          AND transaction_type = 'purchase_shipping'
          AND debit_amount > 0
        ORDER BY COALESCE(transaction_date, created_at) ASC
      `
      for (const r of shipRows) {
        const amt = Number(r.debit_amount) || 0
        courierPaid += amt
        courierPayments.push({
          paymentMethod: `Courier (${r.payment_method || "Cash"})`,
          amount: amt,
          transactionDate: r.tx_date,
        })
      }
    }

    const basePayments: any[] = (paymentsList.length > 0 ? [...paymentsList] : [
      {
        paymentMethod: purchase[0].payment_method || "Cash",
        amount: Number(purchase[0].received_amount) || 0,
        transactionDate: purchase[0].purchase_date || purchase[0].created_at,
      }
    ]).filter((p) => Number(p.amount) > 0)
    for (const cp of courierPayments) {
      basePayments.push(cp)
    }

    const purchaseData = {
      returns: returnsList,
      ...purchase[0],
      courier_paid: courierPaid,
      payments: basePayments,
    }

    return {
      success: true,
      data: {
        purchase: purchaseData,
        items: purchaseItems,
      },
    }
  } catch (error) {
    console.error("Get purchase details error:", error)
    return { success: false, message: "Failed to fetch purchase details" }
  }
}

export async function createPurchase(formData: FormData) {
  const supplier = (formData.get("supplier") as string)?.trim()
  const totalAmount = Number.parseFloat(formData.get("total_amount") as string)
  const status = (formData.get("status") as string) || "Credit"
  const purchaseStatus = (formData.get("purchase_status") as string) || "Delivered"
  const purchaseType = (formData.get("purchase_type") as string)?.trim() || "Stock"
  const paymentMethod = (formData.get("payment_method") as string) || null
  const userId = Number.parseInt(formData.get("user_id") as string)
  const deviceId = Number.parseInt(formData.get("device_id") as string)
  const purchaseDate = (formData.get("purchase_date") as string) || new Date().toISOString()
  const receivedAmount = Number.parseFloat(formData.get("received_amount") as string) || 0
  const courierCharge = Number.parseFloat(formData.get("courier_charge") as string) || 0
  const courierChargePercentage = Number.parseFloat(formData.get("courier_charge_percentage") as string) || 0
  const discount = Number.parseFloat(formData.get("discount") as string) || Number.parseFloat(formData.get("discount_amount") as string) || 0
  const notes = (formData.get("notes") as string)?.trim() || null

  // Parse optional payments array from JSON string
  const paymentsJson = formData.get("payments") as string
  let paymentsList: any[] = []
  if (paymentsJson) {
    try {
      paymentsList = JSON.parse(paymentsJson).filter((p: any) => Number(p.amount) > 0)
    } catch (e) {
      console.warn("Invalid payments JSON in createPurchase:", e)
    }
  }

  // Parse items from JSON string
  const itemsJson = formData.get("items") as string
  let items = []

  try {
    items = JSON.parse(itemsJson)
  } catch (e) {
    return { success: false, message: "Invalid items format" }
  }

  // Normalise items so every numeric field is a real number
  items = items.map((it: any) => {
    const quantity = Number(it.quantity) || 0
    const price = Number(it.price) || 0
    const taxPercentage = Number(it.tax_percentage) || 0
    const taxAmount = quantity * price * (taxPercentage / 100)
    const lineTotal = (quantity * price) + taxAmount

    return {
      product_id: Number(it.product_id) || 0,
      variant_id: it.variant_id ? Number(it.variant_id) : null,
      batch_id: it.batch_id ? Number(it.batch_id) : null,
      quantity,
      price,
      tax_percentage: taxPercentage,
      tax_amount: taxAmount,
      line_total: lineTotal,
    }
  })

  if (!supplier || isNaN(totalAmount) || items.length === 0 || !userId || !deviceId) {
    return { success: false, message: "Supplier, total amount, at least one item, user ID, and device ID are required" }
  }

  const isDropship = (purchaseType || "").toLowerCase() === "dropship"
  const costAllocations = allocatePurchaseCosts(items, isDropship ? 0 : courierCharge, discount)

  let finalReceivedAmount = receivedAmount
  if (paymentsList.length > 0) {
    finalReceivedAmount = paymentsList.reduce((s, p) => s + (Number(p.amount) || 0), 0)
  } else if (status.toLowerCase() === "paid") {
    finalReceivedAmount = totalAmount
  } else if (status.toLowerCase() === "cancelled") {
    finalReceivedAmount = 0
  }

  if (finalReceivedAmount > totalAmount) {
    return { success: false, message: "Paid amount cannot be greater than total amount" }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    const result = await sql.begin(async (tx: any) => {
      // Prevent double submission: Acquire transaction-level advisory lock
      const lockKeyStr = `pur-${supplier}-${totalAmount}-${userId}-${deviceId}`
      let lockKey = 0
      for (let i = 0; i < lockKeyStr.length; i++) {
        lockKey = ((lockKey << 5) - lockKey) + lockKeyStr.charCodeAt(i)
        lockKey |= 0
      }
      await tx`SELECT pg_advisory_xact_lock(${lockKey})`

      // Check if an identical purchase was created in the last 30 seconds
      const duplicateCheck = await tx`
        SELECT id FROM purchases
        WHERE supplier = ${supplier}
          AND total_amount = ${totalAmount}
          AND created_by = ${userId}
          AND device_id = ${deviceId}
          AND created_at > NOW() - INTERVAL '30 seconds'
        LIMIT 1
      `
      if (duplicateCheck.length > 0) {
        throw new Error("Duplicate purchase detected. This exact purchase was just submitted.")
      }

      console.log("Creating purchase with received amount:", finalReceivedAmount)

      const primaryPaymentMethod =
        paymentsList.length === 1
          ? paymentsList[0].paymentMethod
          : paymentsList.length > 1
          ? paymentsList.map((p) => p.paymentMethod).join(" + ")
          : paymentMethod || "Cash"

      const staffSession = await getStaffSession()
      const purchaseStaffId = staffSession?.staffId ?? null

      // Create the purchase
      const purchaseResult = await tx`
        INSERT INTO purchases (
          supplier, total_amount, status, payment_method, purchase_status, purchase_type,
          created_by, device_id, purchase_date, received_amount,
          courier_charge, courier_charge_percentage, discount, notes, staff_id
        )
        VALUES (
          ${supplier}, ${totalAmount}, ${status}, ${primaryPaymentMethod}, ${purchaseStatus}, ${purchaseType},
          ${userId}, ${deviceId}, ${purchaseDate}, ${finalReceivedAmount},
          ${courierCharge}, ${courierChargePercentage}, ${discount}, ${notes}, ${purchaseStaffId}
        )
        RETURNING *
      `

      if (purchaseResult.length === 0) {
        throw new Error("Failed to create purchase")
      }

      const purchaseId = purchaseResult[0].id
      const isDelivered = purchaseStatus.toLowerCase() === "delivered"
      const isCancelled = status.toLowerCase() === "cancelled"

      if (paymentsList.length > 0) {
        for (const p of paymentsList) {
          await tx`
            INSERT INTO transaction_payments (
              purchase_id, payment_method, amount, reference_number, notes, payment_date
            ) VALUES (
              ${purchaseId}, ${p.paymentMethod || "Cash"}, ${Number(p.amount) || 0}, ${p.referenceNumber || null}, ${p.notes || null}, ${purchaseDate}
            )
          `
        }
      } else if (finalReceivedAmount > 0) {
        await tx`
          INSERT INTO transaction_payments (
            purchase_id, payment_method, amount, payment_date
          ) VALUES (
            ${purchaseId}, ${primaryPaymentMethod}, ${finalReceivedAmount}, ${purchaseDate}
          )
        `
      }

      // Add purchase items and handle stock...
      let itemIndex = 0;
      for (let item of items) {
        const alloc = costAllocations[itemIndex]
        const unitAcquisitionCost = alloc ? alloc.unitAcquisitionCost : item.price
        const itemCourierCharge = alloc ? alloc.courierCharge : 0
        const itemDiscountAmount = alloc ? alloc.discountAmount : 0
        itemIndex++;

        // Resolve variant: use provided variant_id, or fetch the default variant.
        // If no variant exists (legacy product), auto-create one so purchase never fails.
        let variantId = item.variant_id || null;
        if (!variantId) {
          const defaultVariant = await tx`
            SELECT id FROM product_variants WHERE product_id = ${item.product_id} ORDER BY id ASC LIMIT 1
          `;
          if (defaultVariant.length > 0) {
            variantId = defaultVariant[0].id;
          } else {
            const productInfo = await tx`
              SELECT price, wholesale_price, msp, barcode FROM products WHERE id = ${item.product_id}
            `;
            const fallbackPrice = productInfo.length > 0 ? Number(productInfo[0].price) || 0 : item.price;
            const newVar = await tx`
              INSERT INTO product_variants (product_id, name, price, wholesale_price, msp, barcode)
              VALUES (${item.product_id}, 'Default Variant', ${fallbackPrice}, ${productInfo[0]?.wholesale_price || 0}, ${productInfo[0]?.msp || 0}, ${productInfo[0]?.barcode || null})
              RETURNING id
            `;
            variantId = newVar[0].id;
          }
        }

        const isDropship = (purchaseType || "").toLowerCase() === "dropship"

        if (!isDropship) {
          if (variantId) {
            await tx`
              UPDATE product_variants
              SET cost_price = ${unitAcquisitionCost},
                  wholesale_price = ${unitAcquisitionCost}
              WHERE id = ${variantId}
            `
          }

          await tx`
            UPDATE products
            SET wholesale_price = ${unitAcquisitionCost},
                updated_at = NOW()
            WHERE id = ${item.product_id}
          `
        }

        // Every purchase MUST create a NEW BATCH — never reuse or merge (Stock purchases only).
        let batchId: number | null = null;
        if (!isDropship && isDelivered && !isCancelled) {
          const batchNo = `BATCH-PUR-${purchaseId}-${itemIndex}-${Date.now()}`;
          const newBatch = await tx`
            INSERT INTO product_batches (
              product_id, product_variant_id, batch_no, cost_price, selling_price,
              quantity_purchased, remaining_quantity, status, purchase_id
            ) VALUES (
              ${item.product_id}, ${variantId}, ${batchNo}, ${unitAcquisitionCost}, ${item.price},
              ${item.quantity}, ${item.quantity}, 'active', ${purchaseId}
            ) RETURNING id
          `;
          batchId = newBatch[0].id;
        }
        item.variant_id = variantId;
        item.batch_id = batchId;

        await tx`
          INSERT INTO purchase_items (
            purchase_id, product_id, product_variant_id, batch_id, quantity, price,
            tax_percentage, tax_amount, line_total, courier_charge, discount, unit_cost
          )
          VALUES (
            ${purchaseId}, ${item.product_id}, ${item.variant_id || null}, ${item.batch_id || null},
            ${item.quantity}, ${item.price}, ${item.tax_percentage}, ${item.tax_amount},
            ${item.line_total}, ${itemCourierCharge}, ${itemDiscountAmount}, ${unitAcquisitionCost}
          )
        `

        // Only update stock when purchase status is Delivered AND not Cancelled AND NOT Dropship
        if (!isDropship && isDelivered && !isCancelled) {
          await adjustDeviceProductStock(item.product_id, (item as any).variant_id || null, (item as any).batch_id || null, deviceId, Number(item.quantity), tx)

          // Add stock history entry for purchase
          try {
            const historyNote = `Stock added from purchase #${purchaseId} - ${supplier}`

            await tx`
              INSERT INTO product_stock_history (
                product_id, product_variant_id, batch_id, quantity, type, reference_id, reference_type, notes, created_by, device_id
              ) VALUES (
                ${item.product_id}, ${item.variant_id}, ${item.batch_id}, ${item.quantity}, 'purchase', ${purchaseId}, 'purchase', 
                ${historyNote}, ${userId}, ${deviceId}
              )
            `
          } catch (error) {
            console.error("Failed to add stock history for purchase:", error)
            // Continue execution even if this fails
          }
        }
      }

      // Apply supplier credit if explicitly requested by user
      const creditToApplyRequested = Number.parseFloat(formData.get("credit_to_apply") as string) || 0
      let effectiveReceivedAmount = finalReceivedAmount
      let effectiveStatus = status

      if (!isCancelled && creditToApplyRequested > 0 && effectiveReceivedAmount < totalAmount) {
        const supplierRows = await tx`
          SELECT id FROM suppliers WHERE TRIM(name) = TRIM(${supplier}) AND created_by = ${userId} LIMIT 1
        `
        if (supplierRows.length > 0) {
          const supplierId = supplierRows[0].id
          const summaryRes = await getSupplierCreditSummary(supplierId, userId, tx)
          if (summaryRes.success && summaryRes.data && summaryRes.data.availableCredit > 0) {
            const remainingUnpaid = totalAmount - effectiveReceivedAmount
            const creditToApply = Math.min(creditToApplyRequested, summaryRes.data.availableCredit, remainingUnpaid)

            if (creditToApply > 0) {
              effectiveReceivedAmount += creditToApply
              effectiveStatus = (totalAmount - effectiveReceivedAmount) <= 0.01 ? "Paid" : "Credit"

              await tx`
                UPDATE purchases
                SET received_amount = ${effectiveReceivedAmount},
                    status = ${effectiveStatus}
                WHERE id = ${purchaseId}
              `

              await tx`
                INSERT INTO transaction_payments (
                  purchase_id, payment_method, amount, payment_date, notes
                ) VALUES (
                  ${purchaseId}, 'Supplier Credit', ${creditToApply}, ${purchaseDate}, 'Applied from available supplier credit'
                )
              `

              const creditDescription = `Supplier Credit Used - ${supplier} - Applied to purchase #${purchaseId}`
              const creditNotes = JSON.stringify({
                v: 1,
                userNotes: "Applied from available credit on purchase creation",
                appliedAmount: creditToApply,
                allocations: [{ purchaseId, amount: creditToApply }],
              })

              await tx`
                INSERT INTO financial_transactions (
                  transaction_type, reference_type, reference_id,
                  amount, received_amount, cost_amount, debit_amount, credit_amount,
                  status, payment_method, description, notes, device_id, company_id, created_by, transaction_date
                ) VALUES (
                  'supplier_credit_use', 'supplier', ${supplierId},
                  ${creditToApply}, ${creditToApply}, 0, 0, 0,
                  'Completed', 'Supplier Credit', ${creditDescription}, ${creditNotes},
                  ${deviceId}, ${await getDeviceCompanyId(deviceId)}, ${userId}, ${purchaseDate}
                )
              `

              console.log(`Applied ${creditToApply} supplier credit to purchase #${purchaseId}`)
            }
          }
        }
      }

      // Two-way sync: if dropship purchase has courier charge, note in sales order fulfillment
      if (isDropship && (courierCharge || 0) > 0) {
        const match = (notes || "").match(/(?:Job Card|Order|Sale)\s*#(\d+)/i)
        if (match) {
          const linkedSaleId = parseInt(match[1], 10)
          await tx`
            UPDATE sales
            SET expense_courier = ${courierCharge}, updated_at = NOW()
            WHERE id = ${linkedSaleId}
          `
        }
      }

      // Record purchase in simplified accounting system
      await recordPurchaseTransaction({
        purchaseId,
        totalAmount,
        receivedAmount: effectiveReceivedAmount,
        outstandingAmount: totalAmount - effectiveReceivedAmount,
        status: effectiveStatus,
        paymentMethod: primaryPaymentMethod,
        supplierName: supplier,
        deviceId,
        userId,
        purchaseDate: ensureDateTime(purchaseDate),
        courierCharge: courierCharge || 0,
        purchaseType: purchaseType || "Stock",
        payments: paymentsList.length > 0 ? paymentsList : undefined,
      }, tx)

      return { success: true, message: "Purchase added successfully", data: purchaseResult[0] }
    })

    try {
      revalidatePath("/dashboard", "layout")
    } catch (_) {}
    return result
  } catch (error) {
    console.error("Add purchase error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

/** Receives an ordered purchase exactly once and makes its batches saleable. */
export async function markPurchaseDelivered(purchaseId: number, deviceId: number) {
  if (!purchaseId || !deviceId) return { success: false, message: "Purchase and device are required" }
  const databaseUrl = process.env.DATABASE_URL || process.env.NEON_DATABASE_URL || process.env.NEON_POSTGRES_URL || process.env.NEON_POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL
  if (!databaseUrl) return { success: false, message: "Database connection is not configured" }
  const client = postgres(databaseUrl, { max: 1 })
  console.log("[receive purchase] request received", { purchaseId, deviceId })
  try {
    const outcome = await client.begin(async (tx) => {
      console.log("[receive purchase] transaction started")
      // A lock must surface as an error, never hold the UI in a pending state.
      await tx`SET LOCAL statement_timeout = '15s'`
      await tx`SET LOCAL lock_timeout = '15s'`
      const purchases = await tx`
        SELECT id, supplier, status, purchase_status, purchase_type, created_by, courier_charge, discount, total_amount
        FROM purchases WHERE id = ${purchaseId} AND device_id = ${deviceId}
        FOR UPDATE
      `
      if (!purchases.length) {
        return { success: false, message: "Purchase not found" }
      }

      const purchase = purchases[0]
      if (String(purchase.purchase_status).toLowerCase() === "delivered") {
        return { success: true, alreadyDelivered: true, message: "Purchase is already delivered" }
      }
      if (String(purchase.purchase_status).toLowerCase() !== "ordered" || String(purchase.status).toLowerCase() === "cancelled") {
        return { success: false, message: "Only active ordered purchases can be delivered" }
      }

      // Dropship purchases do not hold warehouse inventory or alter master product costs
      const isDropship = String(purchase.purchase_type || "").toLowerCase() === "dropship"
      if (isDropship) {
        const result = await tx`
          UPDATE purchases SET purchase_status = 'Delivered', updated_at = NOW()
          WHERE id = ${purchaseId} AND device_id = ${deviceId} AND purchase_status = 'Ordered' RETURNING *
        `
        if (!result.length) throw new Error("Purchase status changed while receiving")
        return { success: true, data: result[0], message: "Purchase marked as delivered" }
      }

      console.log("[receive purchase] loading items")
      const items = await tx`
        SELECT id, product_id, product_variant_id, batch_id, quantity, price, tax_percentage, tax_amount, line_total
        FROM purchase_items WHERE purchase_id = ${purchaseId}
      `

      const costAllocations = allocatePurchaseCosts(items as any, Number(purchase.courier_charge) || 0, Number(purchase.discount) || 0)

      for (let index = 0; index < items.length; index++) {
        const item = items[index]
        const alloc = costAllocations[index]
        const unitAcquisitionCost = alloc ? alloc.unitAcquisitionCost : item.price
        const quantity = Number(item.quantity) || 0
        if (quantity <= 0) continue
        if (!item.product_variant_id) throw new Error(`Purchase item ${item.id} has no variant`)

        // Update variant reference costs
        await tx`
          UPDATE product_variants
          SET cost_price = ${unitAcquisitionCost}, wholesale_price = ${unitAcquisitionCost}
          WHERE id = ${item.product_variant_id}
        `

        await tx`
          UPDATE products
          SET wholesale_price = ${unitAcquisitionCost},
              updated_at = NOW()
          WHERE id = ${item.product_id}
        `

        let batchId = item.batch_id ? Number(item.batch_id) : null
        if (batchId) {
          const existingBatch = await tx`
            SELECT id FROM product_batches
            WHERE id = ${batchId}
              AND purchase_id = ${purchaseId}
              AND product_id = ${item.product_id}
              AND product_variant_id = ${item.product_variant_id}
          `
          if (existingBatch.length === 0) batchId = null
        }
        if (!batchId) {
          const batchNo = `PUR-${purchaseId}-${item.product_id}-${item.id}`
          console.log("[receive purchase] creating batch", { itemId: item.id })
          const batches = await tx`
            INSERT INTO product_batches (
              product_id, product_variant_id, batch_no, cost_price, selling_price,
              quantity_purchased, remaining_quantity, status, purchase_id
            ) VALUES (
              ${item.product_id}, ${item.product_variant_id}, ${batchNo}, ${unitAcquisitionCost}, ${item.price},
              ${quantity}, ${quantity}, 'active', ${purchaseId}
            ) RETURNING id
          `
          batchId = Number(batches[0].id)
          await tx`
            UPDATE purchase_items
            SET batch_id = ${batchId},
                courier_charge = ${alloc ? alloc.courierCharge : 0},
                discount = ${alloc ? alloc.discountAmount : 0},
                unit_cost = ${unitAcquisitionCost}
            WHERE id = ${item.id}
          `
        } else {
          await tx`
            UPDATE product_batches
            SET cost_price = ${unitAcquisitionCost}
            WHERE id = ${batchId}
          `
          await tx`
            UPDATE purchase_items
            SET courier_charge = ${alloc ? alloc.courierCharge : 0},
                discount = ${alloc ? alloc.discountAmount : 0},
                unit_cost = ${unitAcquisitionCost}
            WHERE id = ${item.id}
          `
        }
        let remainingQty = quantity
        if (remainingQty > 0 && item.product_variant_id) {
          const negBatches = await tx`
            SELECT pb.id, pbds.stock
            FROM product_batch_device_stock pbds
            JOIN product_batches pb ON pb.id = pbds.batch_id
            WHERE pb.product_id = ${item.product_id}
              AND pb.product_variant_id = ${item.product_variant_id}
              AND pbds.device_id = ${deviceId}
              AND pbds.stock < 0
            ORDER BY pb.manufacture_date ASC NULLS LAST, pb.created_at ASC, pb.id ASC
          `
          for (const nb of negBatches) {
            if (remainingQty <= 0) break
            const offset = Math.min(remainingQty, -Number(nb.stock))
            if (offset > 0) {
              await adjustDeviceProductStock(item.product_id, item.product_variant_id, Number(nb.id), deviceId, offset, tx)
              remainingQty -= offset
            }
          }
        }
        if (remainingQty > 0) {
          await adjustDeviceProductStock(item.product_id, item.product_variant_id, batchId, deviceId, remainingQty, tx)
        }
        await tx`
          INSERT INTO product_stock_history (
            product_id, product_variant_id, batch_id, quantity, type, reference_id, reference_type, notes, created_by, device_id
          ) VALUES (
            ${item.product_id}, ${item.product_variant_id}, ${batchId}, ${quantity}, 'purchase', ${purchaseId}, 'purchase',
            ${"Stock received from purchase #" + purchaseId + " - " + purchase.supplier}, ${purchase.created_by}, ${deviceId}
          )
        `
      }

      console.log("[receive purchase] updating status")
      const result = await tx`
        UPDATE purchases SET purchase_status = 'Delivered', updated_at = NOW()
        WHERE id = ${purchaseId} AND device_id = ${deviceId} AND purchase_status = 'Ordered' RETURNING *
      `
      if (!result.length) throw new Error("Purchase status changed while receiving")
      console.log("[receive purchase] transaction committing")
      return { success: true, data: result[0], message: "Purchase marked as delivered" }
    })
    console.log("[receive purchase] response sent", outcome)
    try {
      revalidatePath("/dashboard")
    } catch (_) {}
    return outcome
  } catch (error) {
    // postgres rolls back begin() automatically when this callback throws.
    console.error("[receive purchase] transaction rolled back", error)
    return { success: false, message: "Unable to receive purchase" }
  } finally {
    await client.end({ timeout: 5 })
    console.log("[receive purchase] database client released")
  }
}

export async function updatePurchase(formData: FormData) {
  const purchaseId = Number.parseInt(formData.get("id") as string)
  const supplier = (formData.get("supplier") as string)?.trim()
  const purchaseDate = formData.get("purchase_date") as string
  const totalAmount = Number.parseFloat(formData.get("total_amount") as string)
  const status = (formData.get("status") as string) || "Credit"
  const purchaseStatus = (formData.get("purchase_status") as string) || "Delivered"
  const purchaseType = (formData.get("purchase_type") as string)?.trim() || null
  const paymentMethod = (formData.get("payment_method") as string) || null
  const userId = Number.parseInt(formData.get("user_id") as string)
  const deviceId = Number.parseInt(formData.get("device_id") as string)
  const receivedAmount = Number.parseFloat(formData.get("received_amount") as string) || 0
  const courierCharge = Number.parseFloat(formData.get("courier_charge") as string) || 0
  const courierChargePercentage = Number.parseFloat(formData.get("courier_charge_percentage") as string) || 0
  const discount = Number.parseFloat(formData.get("discount") as string) || Number.parseFloat(formData.get("discount_amount") as string) || 0
  const notes = (formData.get("notes") as string)?.trim() || null

  // Parse optional payments array from JSON string
  const paymentsJson = formData.get("payments") as string
  let paymentsList: any[] = []
  if (paymentsJson) {
    try {
      paymentsList = JSON.parse(paymentsJson).filter((p: any) => Number(p.amount) > 0)
    } catch (e) {
      console.warn("Invalid payments JSON in updatePurchase:", e)
    }
  }

  const primaryPaymentMethod =
    paymentsList.length === 1
      ? paymentsList[0].paymentMethod
      : paymentsList.length > 1
      ? paymentsList.map((p) => p.paymentMethod).join(" + ")
      : paymentMethod || "Cash"

  // Parse items from JSON string
  const itemsJson = formData.get("items") as string
  let items = []

  try {
    items = JSON.parse(itemsJson)
  } catch (e) {
    return { success: false, message: "Invalid items format" }
  }

  // Normalise items so every numeric field is a real number
  items = items.map((it: any) => {
    const quantity = Number(it.quantity) || 0
    const price = Number(it.price) || 0
    const taxPercentage = Number(it.tax_percentage) || 0
    const taxAmount = quantity * price * (taxPercentage / 100)
    const lineTotal = (quantity * price) + taxAmount

    return {
      product_id: Number(it.product_id) || 0,
      variant_id: it.variant_id ? Number(it.variant_id) : null,
      batch_id: it.batch_id ? Number(it.batch_id) : null,
      quantity,
      price,
      tax_percentage: taxPercentage,
      tax_amount: taxAmount,
      line_total: lineTotal,
    }
  })

  if (!purchaseId || !supplier || isNaN(totalAmount) || items.length === 0 || !userId || !deviceId) {
    return {
      success: false,
      message: "Purchase ID, supplier, total amount, at least one item, user ID, and device ID are required",
    }
  }

  const isDropship = (purchaseType || "").toLowerCase() === "dropship"
  const costAllocations = allocatePurchaseCosts(items, isDropship ? 0 : courierCharge, discount)

  // Validate paid amount
  if (receivedAmount > totalAmount) {
    return { success: false, message: "Paid amount cannot be greater than total amount" }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    const result = await sql.begin(async (tx: any) => {
      // Get current purchase details to check status change
      const currentPurchase = await tx`
        SELECT status, purchase_status, purchase_type, received_amount, total_amount FROM purchases WHERE id = ${purchaseId} AND device_id = ${deviceId}
      `

      if (currentPurchase.length === 0) {
        throw new Error("Purchase not found")
      }

      const isDropship = (purchaseType || currentPurchase[0]?.purchase_type || "").toLowerCase() === "dropship"

      // Get current items to handle stock changes properly
      const currentItems = await tx`
        SELECT id, product_id, product_variant_id, batch_id, quantity FROM purchase_items WHERE purchase_id = ${purchaseId}
      `

      // Calculate final received amount based on status
      let finalReceivedAmount = receivedAmount
      if (status.toLowerCase() === "paid") {
        finalReceivedAmount = totalAmount // Full payment
      } else if (status.toLowerCase() === "cancelled") {
        finalReceivedAmount = 0 // No payment
      }

      console.log("Updating purchase with received amount:", finalReceivedAmount)

      // Update purchase with received amount
      const purchaseResult = await tx`
        UPDATE purchases 
        SET supplier = ${supplier}, total_amount = ${totalAmount}, 
            status = ${status}, purchase_date = ${purchaseDate},
            purchase_status = ${purchaseStatus}, payment_method = ${paymentMethod},
            purchase_type = COALESCE(${purchaseType}, purchase_type),
            received_amount = ${finalReceivedAmount},
            courier_charge = ${courierCharge},
            courier_charge_percentage = ${courierChargePercentage},
            discount = ${discount},
            notes = ${notes}
        WHERE id = ${purchaseId} AND device_id = ${deviceId}
        RETURNING *
      `

      if (purchaseResult.length === 0) {
        throw new Error("Failed to update purchase")
      }

      console.log("Purchase updated successfully:", purchaseResult[0])

      // Handle stock updates based on status changes
      const oldStatus = currentPurchase[0].status?.toLowerCase()
      const oldPurchaseStatus = currentPurchase[0].purchase_status?.toLowerCase()
      const newStatus = status.toLowerCase()
      const newPurchaseStatus = purchaseStatus.toLowerCase()

      // Determine if stock was previously added and if it should be added now
      const wasStockAdded = oldPurchaseStatus === "delivered" && oldStatus !== "cancelled"
      const shouldAddStock = newPurchaseStatus === "delivered" && newStatus !== "cancelled"

      console.log("Stock status:", {
        wasStockAdded,
        shouldAddStock,
        oldStatus,
        newStatus,
        oldPurchaseStatus,
        newPurchaseStatus,
      })

      let itemIndex = 0;
      for (let item of items) {
        const alloc = costAllocations[itemIndex]
        const unitAcquisitionCost = alloc ? alloc.unitAcquisitionCost : item.price
        const itemCourierCharge = alloc ? alloc.courierCharge : 0
        const itemDiscountAmount = alloc ? alloc.discountAmount : 0
        itemIndex++;

        let variantId = item.variant_id || null;
        if (!variantId) {
          const defaultVariant = await tx`
            SELECT id FROM product_variants WHERE product_id = ${item.product_id} ORDER BY id ASC LIMIT 1
          `;
          if (defaultVariant.length > 0) {
            variantId = defaultVariant[0].id;
          } else {
            const productInfo = await tx`
              SELECT price, wholesale_price, msp, barcode FROM products WHERE id = ${item.product_id}
            `;
            const fallbackPrice = productInfo.length > 0 ? Number(productInfo[0].price) || 0 : item.price;
            const newVar = await tx`
              INSERT INTO product_variants (product_id, name, price, wholesale_price, msp, barcode)
              VALUES (${item.product_id}, 'Default Variant', ${fallbackPrice}, ${productInfo[0]?.wholesale_price || 0}, ${productInfo[0]?.msp || 0}, ${productInfo[0]?.barcode || null})
              RETURNING id
            `;
            variantId = newVar[0].id;
          }
        }

        let batchId: number | null = item.batch_id ? Number(item.batch_id) : null;

        if (!isDropship) {
          if (variantId) {
            await tx`
              UPDATE product_variants
              SET cost_price = ${unitAcquisitionCost}, wholesale_price = ${unitAcquisitionCost}
              WHERE id = ${variantId}
            `
          }

          await tx`
            UPDATE products
            SET wholesale_price = ${unitAcquisitionCost},
                updated_at = NOW()
            WHERE id = ${item.product_id}
          `

          // Resolve Batch: reuse existing batch for this purchase item/product to avoid duplicate batches
          if (batchId) {
            const existingBatch = await tx`
              SELECT id FROM product_batches
              WHERE id = ${batchId}
                AND purchase_id = ${purchaseId}
                AND product_id = ${item.product_id}
                AND product_variant_id = ${variantId}
            `;
            if (existingBatch.length === 0) batchId = null;
          }

          if (!batchId) {
            const matchingBatch = await tx`
              SELECT id FROM product_batches 
              WHERE purchase_id = ${purchaseId} 
                AND product_id = ${item.product_id} 
                AND product_variant_id = ${variantId}
              ORDER BY id ASC LIMIT 1
            `;
            if (matchingBatch.length > 0) {
              batchId = Number(matchingBatch[0].id);
            }
          }

          if (batchId) {
            // Update existing batch details and quantity
            await tx`
              UPDATE product_batches
              SET cost_price = ${unitAcquisitionCost},
                  selling_price = ${item.price},
                  quantity_purchased = ${item.quantity},
                  status = ${shouldAddStock ? 'active' : 'inactive'},
                  updated_at = NOW()
              WHERE id = ${batchId}
            `;
          } else if (shouldAddStock) {
            // Create a new batch only if none existed
            const batchNo = `BATCH-PUR-${purchaseId}-${itemIndex}-${Date.now()}`;
            const newBatch = await tx`
              INSERT INTO product_batches (
                product_id, product_variant_id, batch_no, cost_price, selling_price,
                quantity_purchased, remaining_quantity, status, purchase_id
              ) VALUES (
                ${item.product_id}, ${variantId}, ${batchNo}, ${unitAcquisitionCost}, ${item.price},
                ${item.quantity}, ${item.quantity}, 'active', ${purchaseId}
              ) RETURNING id
            `;
            batchId = Number(newBatch[0].id);
          }
        }

        item.variant_id = variantId;
        item.batch_id = batchId;
        item.unit_acquisition_cost = unitAcquisitionCost;
        item.item_courier_charge = itemCourierCharge;
        item.item_discount_amount = itemDiscountAmount;
      }

      // Handle stock movement cleanly without duplicate additions (Stock purchases only)
      if (!isDropship && wasStockAdded && shouldAddStock) {
        // Case 1: Was delivered and stays delivered -> apply net quantity change per product/batch
        for (let item of items) {
          const oldItem = currentItems.find((ci: any) => 
            ci.product_id === item.product_id && (ci.product_variant_id === item.variant_id || !ci.product_variant_id)
          );
          const oldQty = oldItem ? Number(oldItem.quantity) || 0 : 0;
          const newQty = Number(item.quantity) || 0;
          const netChange = newQty - oldQty;

          if (netChange !== 0) {
            await adjustDeviceProductStock(item.product_id, item.variant_id, item.batch_id, deviceId, netChange, tx);
            try {
              const historyType = netChange > 0 ? "purchase" : "adjustment";
              const historyNote = netChange > 0
                ? `Stock increased by ${netChange} from purchase #${purchaseId} update - ${supplier}`
                : `Stock decreased by ${Math.abs(netChange)} from purchase #${purchaseId} update - ${supplier}`;

              await tx`
                INSERT INTO product_stock_history (
                  product_id, product_variant_id, batch_id, quantity, type, reference_id, reference_type, notes, created_by, device_id
                ) VALUES (
                  ${item.product_id}, ${item.variant_id}, ${item.batch_id}, ${netChange}, ${historyType}, ${purchaseId}, 'purchase',
                  ${historyNote}, ${userId}, ${deviceId}
                )
              `;
            } catch (hErr) {
              console.error("Failed to add stock history for purchase update:", hErr);
            }
          }
        }

        // Items removed entirely from the purchase
        for (let oldItem of currentItems) {
          const isPresent = items.some((it: any) => it.product_id === oldItem.product_id);
          if (!isPresent) {
            const removeQty = Number(oldItem.quantity) || 0;
            if (removeQty > 0) {
              await adjustDeviceProductStock(oldItem.product_id, oldItem.product_variant_id, oldItem.batch_id, deviceId, -removeQty, tx);
              try {
                await tx`
                  INSERT INTO product_stock_history (
                    product_id, product_variant_id, batch_id, quantity, type, reference_id, reference_type, notes, created_by, device_id
                  ) VALUES (
                    ${oldItem.product_id}, ${oldItem.product_variant_id}, ${oldItem.batch_id}, ${-removeQty}, 'adjustment', ${purchaseId}, 'purchase',
                    ${`Stock decreased by ${removeQty} (item removed from purchase #${purchaseId}) - ${supplier}`}, ${userId}, ${deviceId}
                  )
                `;
              } catch (hErr) {
                console.error("Failed to add stock history for removed item:", hErr);
              }
              if (oldItem.batch_id) {
                await tx`UPDATE product_batches SET status = 'inactive', remaining_quantity = 0 WHERE id = ${oldItem.batch_id}`;
              }
            }
          }
        }
      } else if (!isDropship && !wasStockAdded && shouldAddStock) {
        // Case 2: Status changed from Ordered -> Delivered -> add full stock
        for (let item of items) {
          const qty = Number(item.quantity) || 0;
          if (qty > 0) {
            await adjustDeviceProductStock(item.product_id, item.variant_id, item.batch_id, deviceId, qty, tx);
            try {
              await tx`
                INSERT INTO product_stock_history (
                  product_id, product_variant_id, batch_id, quantity, type, reference_id, reference_type, notes, created_by, device_id
                ) VALUES (
                  ${item.product_id}, ${item.variant_id}, ${item.batch_id}, ${qty}, 'purchase', ${purchaseId}, 'purchase',
                  ${`Stock added from purchase #${purchaseId} - ${supplier}`}, ${userId}, ${deviceId}
                )
              `;
            } catch (hErr) {
              console.error("Failed to add stock history for delivered purchase:", hErr);
            }
          }
        }
      } else if (!isDropship && wasStockAdded && !shouldAddStock) {
        // Case 3: Status changed from Delivered -> Cancelled/Ordered -> reverse full stock
        for (let oldItem of currentItems) {
          const qty = Number(oldItem.quantity) || 0;
          if (qty > 0) {
            await adjustDeviceProductStock(oldItem.product_id, oldItem.product_variant_id, oldItem.batch_id, deviceId, -qty, tx);
            try {
              await tx`
                INSERT INTO product_stock_history (
                  product_id, product_variant_id, batch_id, quantity, type, reference_id, reference_type, notes, created_by, device_id
                ) VALUES (
                  ${oldItem.product_id}, ${oldItem.product_variant_id}, ${oldItem.batch_id}, ${-qty}, 'adjustment', ${purchaseId}, 'purchase',
                  ${`Stock reversed from purchase #${purchaseId} (status: ${status}/${purchaseStatus}) - ${supplier}`}, ${userId}, ${deviceId}
                )
              `;
            } catch (hErr) {
              console.error("Failed to add stock history for reversed purchase:", hErr);
            }
            if (oldItem.batch_id) {
              await tx`UPDATE product_batches SET status = 'inactive', remaining_quantity = 0 WHERE id = ${oldItem.batch_id}`;
            }
          }
        }
      }

      // Delete existing items and add updated ones
      await tx`DELETE FROM purchase_items WHERE purchase_id = ${purchaseId}`

      for (let item of items) {
        const pVariantId = item.variant_id || null
        const pBatchId = item.batch_id || null
        const pQty = Number(item.quantity) || 0
        const pPrice = Number(item.price) || 0
        const pTaxPct = Number(item.tax_percentage) || 0
        const pTaxAmt = Number(item.tax_amount) || 0
        const pLineTotal = Number(item.line_total) || 0

        await tx`
          INSERT INTO purchase_items (
            purchase_id, product_id, product_variant_id, batch_id, quantity, price,
            tax_percentage, tax_amount, line_total, courier_charge, discount, unit_cost
          ) VALUES (
            ${purchaseId}, ${item.product_id}, ${pVariantId}, ${pBatchId}, ${pQty}, ${pPrice},
            ${pTaxPct}, ${pTaxAmt}, ${pLineTotal}, ${item.item_courier_charge}, ${item.item_discount_amount}, ${item.unit_acquisition_cost}
          )
        `
      }

      const oldCourierCharge = Number(currentPurchase[0]?.courier_charge) || 0
      const newCourierCharge = Number(courierCharge) || 0
      const wasPaid = oldStatus === "paid" || oldStatus === "completed" || (Number(currentPurchase[0]?.total_amount) > 0 && Number(currentPurchase[0]?.received_amount) >= Number(currentPurchase[0]?.total_amount))
      const isNowPaid = newStatus === "paid" || newStatus === "completed" || (totalAmount > 0 && finalReceivedAmount >= totalAmount)

      const isFlippedToPaid = !wasPaid && isNowPaid
      const isCourierAddedLater = wasPaid && isNowPaid && oldCourierCharge <= 0 && newCourierCharge > 0

      const effectiveCourierDate = (isFlippedToPaid || isCourierAddedLater) ? new Date() : undefined
      const effectivePaymentDate = isFlippedToPaid ? new Date() : ensureDateTime(purchaseDate)

      // Two-way sync: if dropship purchase, synchronize courier charge to sales order fulfillment
      if (isDropship) {
        const pNotes = notes || currentPurchase[0]?.notes || ""
        const match = pNotes.match(/(?:Job Card|Order|Sale)\s*#(\d+)/i)
        if (match) {
          const linkedSaleId = parseInt(match[1], 10)
          if (newCourierCharge >= 0) {
            await tx`
              UPDATE sales
              SET expense_courier = ${newCourierCharge}, updated_at = NOW()
              WHERE id = ${linkedSaleId}
            `
          }
        }
      }

      await recordPurchaseTransaction({
        purchaseId,
        totalAmount,
        receivedAmount: finalReceivedAmount,
        outstandingAmount: totalAmount - finalReceivedAmount,
        status,
        paymentMethod: primaryPaymentMethod,
        supplierName: supplier,
        deviceId,
        userId,
        purchaseDate: effectivePaymentDate,
        courierCharge: newCourierCharge,
        courierDate: effectiveCourierDate,
        purchaseType: purchaseType || "Stock",
        payments: paymentsList.length > 0 ? paymentsList : undefined,
      }, tx)

      return { success: true, message: "Purchase updated successfully", data: purchaseResult[0] }
    })

    try {
      revalidatePath("/dashboard", "layout")
    } catch (_) {}
    return result
  } catch (error) {
    console.error("Update purchase error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

export async function cancelPurchase(purchaseId: number, deviceId: number, userId?: number, reason?: string) {
  if (!purchaseId || !deviceId) {
    return { success: false, message: "Purchase ID and Device ID are required" }
  }

  resetConnectionState()

  try {
    const outcome = await sql.begin(async (tx: any) => {
      // 1. Fetch current purchase
      const purchaseRows = await tx`
        SELECT * FROM purchases WHERE id = ${purchaseId} AND device_id = ${deviceId} FOR UPDATE
      `
      if (purchaseRows.length === 0) {
        return { success: false, message: "Purchase not found" }
      }
      const purchase = purchaseRows[0]

      if (String(purchase.status).toLowerCase() === "cancelled") {
        return { success: false, message: "Purchase is already cancelled" }
      }

      // 2. Check if returns exist
      const returnRows = await tx`
        SELECT 1 FROM purchase_returns WHERE purchase_id = ${purchaseId} LIMIT 1
      `
      if (returnRows.length > 0) {
        return {
          success: false,
          message: "Cannot cancel a purchase that has return records. Please handle returns instead."
        }
      }

      // 3. Fetch purchase items
      const items = await tx`
        SELECT product_id, product_variant_id, batch_id, quantity
        FROM purchase_items
        WHERE purchase_id = ${purchaseId}
      `

      // 4. Reverse stock if stock was previously added
      const isDropship = String(purchase.purchase_type || "").toLowerCase() === "dropship"
      const wasStockAdded = String(purchase.purchase_status || "").toLowerCase() === "delivered" && String(purchase.status || "").toLowerCase() !== "cancelled"

      if (!isDropship && wasStockAdded) {
        for (const item of items) {
          const qty = Number(item.quantity) || 0
          if (qty > 0) {
            await adjustDeviceProductStock(
              item.product_id,
              item.product_variant_id || null,
              item.batch_id || null,
              deviceId,
              -qty,
              tx
            )

            try {
              await tx`
                INSERT INTO product_stock_history (
                  product_id, product_variant_id, batch_id, quantity, type, reference_id, reference_type, notes, created_by, device_id
                ) VALUES (
                  ${item.product_id}, ${item.product_variant_id || null}, ${item.batch_id || null}, ${-qty},
                  'adjustment', ${purchaseId}, 'purchase',
                  ${`Stock reversed: Purchase #${purchaseId} cancelled - ${purchase.supplier || ""}`},
                  ${userId || purchase.created_by}, ${deviceId}
                )
              `
            } catch (hErr) {
              console.error("Failed to add stock history for cancelled purchase:", hErr)
            }

            if (item.batch_id) {
              await tx`
                UPDATE product_batches
                SET status = 'cancelled', remaining_quantity = 0, updated_at = NOW()
                WHERE id = ${item.batch_id}
              `
            }
          }
        }
      }

      // 5. Calculate total paid amount from financial_transactions or purchase.received_amount
      const existingPayments = await tx`
        SELECT id, amount, debit_amount, payment_method, transaction_date
        FROM financial_transactions
        WHERE reference_type = 'purchase'
          AND reference_id = ${purchaseId}
          AND device_id = ${deviceId}
          AND debit_amount > 0
      `

      let totalPaidAmount = 0
      for (const ep of existingPayments) {
        totalPaidAmount += Number(ep.debit_amount) || 0
      }

      if (totalPaidAmount <= 0) {
        const rawReceived = Number(purchase.received_amount) || 0
        if (rawReceived > 0) {
          totalPaidAmount = rawReceived
        }
      }

      // Check if a refund has already been recorded for this cancellation
      const existingRefundRows = await tx`
        SELECT 1 FROM financial_transactions
        WHERE reference_type = 'purchase'
          AND reference_id = ${purchaseId}
          AND transaction_type = 'purchase_cancel_refund'
        LIMIT 1
      `

      // Option 2: Keep the original Money Out transaction row(s) and insert an offsetting Money In (refund) row
      if (totalPaidAmount > 0 && existingRefundRows.length === 0) {
        const paymentMethod = purchase.payment_method || existingPayments[0]?.payment_method || "Cash"
        const refundDescription = `Purchase #${purchaseId} Cancelled - Refund from ${purchase.supplier || "Supplier"}`
        const companyId = await getDeviceCompanyId(deviceId)

        await tx`
          INSERT INTO financial_transactions (
            transaction_name,
            transaction_type,
            reference_type,
            reference_id,
            amount,
            received_amount,
            cost_amount,
            debit_amount,
            credit_amount,
            status,
            payment_method,
            description,
            notes,
            device_id,
            company_id,
            created_by,
            transaction_date
          ) VALUES (
            'Purchase Cancellation Refund',
            'purchase_cancel_refund',
            'purchase',
            ${purchaseId},
            ${totalPaidAmount},
            ${totalPaidAmount},
            0,
            0,
            ${totalPaidAmount},
            'Completed',
            ${paymentMethod},
            ${refundDescription},
            ${reason ? `Cancellation reason: ${reason.trim()}` : 'Purchase cancelled - payment refunded'},
            ${deviceId},
            ${companyId},
            ${userId || purchase.created_by},
            NOW()
          )
        `
      }

      // 6. Update purchase status to Cancelled
      const cancelNotes = reason?.trim()
        ? `${purchase.notes ? purchase.notes + " | " : ""}Cancelled: ${reason.trim()}`
        : (purchase.notes ? `${purchase.notes} | Cancelled` : "Purchase cancelled")

      await tx`
        UPDATE purchases
        SET
          status = 'Cancelled',
          purchase_status = 'Cancelled',
          notes = ${cancelNotes},
          updated_at = NOW()
        WHERE id = ${purchaseId} AND device_id = ${deviceId}
      `

      return { success: true, message: `Purchase #${purchaseId} cancelled successfully` }
    })

    if (outcome.success) {
      try {
        revalidatePath("/dashboard", "layout")
        revalidatePath("/purchases")
      } catch (_) {}
    }

    return outcome
  } catch (error) {
    console.error("Cancel purchase error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

export async function deletePurchase(purchaseId: number, deviceId: number) {
  if (!purchaseId || !deviceId) {
    return { success: false, message: "Purchase ID and Device ID are required" }
  }

  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    const result = await sql.begin(async (tx: any) => {
      // Get the purchase status first
      const purchaseResult = await tx`
        SELECT purchase_status, status, created_by FROM purchases WHERE id = ${purchaseId} AND device_id = ${deviceId}
      `

      if (purchaseResult.length === 0) {
        await tx`ROLLBACK`
        return { success: false, message: "Purchase not found" }
      }

      const purchase = purchaseResult[0]
      const wasStockAdded =
        purchase.purchase_status?.toLowerCase() === "delivered" && purchase.status?.toLowerCase() !== "cancelled"

      // Get items to restore stock if needed
      const items = await tx`
        SELECT product_id, product_variant_id, batch_id, quantity FROM purchase_items WHERE purchase_id = ${purchaseId}
      `

      // If stock was previously added, remove it
      if (wasStockAdded) {
        console.log("Removing stock for deleted purchase items:", items)
        for (let item of items) {
          const qty = Number(item.quantity) || 0
          if (qty > 0) {
            await adjustDeviceProductStock(
              item.product_id, 
              item.product_variant_id || null, 
              item.batch_id || null, 
              deviceId, 
              -qty, 
              tx
            )

            // Record negative adjustment
            try {
              await tx`
                INSERT INTO product_stock_history (
                  product_id,
                  product_variant_id,
                  batch_id,
                  quantity,
                  type,
                  reference_id,
                  reference_type,
                  notes,
                  created_by,
                  device_id
                )
                VALUES (
                  ${item.product_id},
                  ${item.product_variant_id || null},
                  ${item.batch_id || null},
                  ${-qty},
                  'adjustment',
                  ${purchaseId},
                  'purchase',
                  ${"Stock removed due to purchase #" + purchaseId + " deletion"},
                  ${purchase.created_by},
                  ${deviceId}
                )
              `
            } catch (error) {
              console.error("Failed to add stock history for deleted purchase:", error)
            }
          }
        }

        // Mark purchase batches cancelled/inactive
        await tx`
          UPDATE product_batches
          SET status = 'cancelled', remaining_quantity = 0, updated_at = NOW()
          WHERE purchase_id = ${purchaseId}
        `
      }

      // Delete financial transactions
      await deletePurchaseTransaction(purchaseId, deviceId)

      // Delete purchase items first
      await tx`DELETE FROM purchase_items WHERE purchase_id = ${purchaseId}`

      // Delete the purchase with device_id check
      const result = await tx`DELETE FROM purchases WHERE id = ${purchaseId} AND device_id = ${deviceId} RETURNING id`

      if (result.length === 0) {
        await tx`ROLLBACK`
        return { success: false, message: "Failed to delete purchase" }
      }

      return { success: true, message: "Purchase deleted successfully" }
    })

    try {
      revalidatePath("/dashboard", "layout")
    } catch (_) {}
    return result
  } catch (error) {
    console.error("Delete purchase error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
    }
  }
}

// Add this new function to get unique supplier names
export async function getSuppliers() {
  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    const result = await sql`
      SELECT DISTINCT TRIM(supplier) as supplier
      FROM purchases 
      WHERE supplier IS NOT NULL AND TRIM(supplier) != ''
      ORDER BY TRIM(supplier)
    `

    // Extract just the supplier names as an array of strings
    const suppliers = result.map((row: any) => row.supplier)

    return { success: true, data: suppliers }
  } catch (error) {
    console.error("Get suppliers error:", error)
    return {
      success: false,
      message: `Database error: ${getLastError()?.message || "Unknown error"}. Please try again later.`,
      data: [],
    }
  }
}

export async function getPurchaseById(id: number) {
  // Reset connection state to allow a fresh attempt
  resetConnectionState()

  try {
    console.log("Fetching purchase with ID:", id)

    // First get the purchase details
    const purchaseResult = await sql`SELECT * FROM purchases WHERE id = ${id}`

    if (purchaseResult.length === 0) {
      console.log("Purchase not found for ID:", id)
      return { success: false, message: "Purchase not found" }
    }

    const purchase = purchaseResult[0]
    console.log("Found purchase:", purchase)

    // Then get the purchase items with product details
    const itemsResult = await sql`
      SELECT 
        pi.id,
        pi.product_id,
        pi.quantity,
        pi.price,
        p.name as product_name,
        p.category,
        p.barcode
      FROM purchase_items pi
      LEFT JOIN products p ON pi.product_id = p.id
      WHERE pi.purchase_id = ${id}
      ORDER BY pi.id
    `

    console.log("Found purchase items:", itemsResult)

    // Check if courier charge was paid separately via Petty Cash / Accounts
    let courierPaid = 0
    const isDropship = (purchase.purchase_type || "").toLowerCase() === "dropship"
    if (isDropship && purchase.notes) {
      const match = String(purchase.notes).match(/(?:Job Card|Order|Sale)\s*#(\d+)/i)
      if (match) {
        const linkedSaleId = parseInt(match[1], 10)
        const saleShipRows = await sql`
          SELECT COALESCE(SUM(debit_amount), 0) as total
          FROM financial_transactions
          WHERE reference_type = 'sale'
            AND reference_id = ${linkedSaleId}
            AND transaction_type = 'sale_shipping'
            AND debit_amount > 0
        `
        courierPaid = Number(saleShipRows[0]?.total) || 0
      }
    } else {
      const shipRows = await sql`
        SELECT COALESCE(SUM(debit_amount), 0) as total
        FROM financial_transactions
        WHERE reference_type = 'purchase'
          AND reference_id = ${id}
          AND transaction_type = 'purchase_shipping'
          AND debit_amount > 0
      `
      courierPaid = Number(shipRows[0]?.total) || 0
    }

    // Combine purchase and items
    const result = {
      ...purchase,
      courier_paid: courierPaid,
      items: itemsResult,
    }

    console.log("Final result:", result)

    return { success: true, data: result }
  } catch (error) {
    console.error("Get purchase by ID error:", error)
    return { success: false, message: "Failed to fetch purchase" }
  }
}
