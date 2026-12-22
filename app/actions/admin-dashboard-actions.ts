"use server"

import { sql } from "@/lib/db"
import {
  getAdminActor,
  verifyDashboardPin,
  setDashboardUnlockedSession,
  clearDashboardUnlockedSession,
  isDashboardUnlockedSession,
} from "@/lib/admin-dashboard-security"
import {
  startOfDay,
  endOfDay,
  subDays,
  startOfMonth,
  endOfMonth,
  subMonths,
  subYears,
  format,
  parseISO,
  isValid,
  differenceInCalendarDays,
  addDays,
} from "date-fns"

export type DatePreset = "today" | "last_7_days" | "this_month" | "last_month" | "custom"
export type ComparisonType = "previous_period" | "previous_month" | "previous_year"
export type DashboardMetric = "sales" | "balanceToReceive" | "profit" | "expenses" | "cogs" | "quantity" | "orders"

export interface AdminDashboardQuery {
  deviceId?: number
  datePreset: DatePreset
  customFrom?: string
  customTo?: string
  comparisonType: ComparisonType
  staffId?: number | "all"
  courierPartnerId?: number | "all"
  courierServiceName?: string | "all"
  paymentMethod?: string | "all"
  status?: string | "all"
}

export interface MetricCardValue {
  current: number
  previous: number
  diffPercent: number
  isIncrease: boolean
  isPositiveDirection: boolean // Whether an increase is good (true for sales/profit, false for expenses)
}

export interface ChartDataPoint {
  label: string
  currentDate: string
  previousDate: string
  currentVal: number
  previousVal: number
}

export interface StaffSummaryData {
  totalStaff: number
  activeStaff: number
  todayLogins: number
  activity: Array<{
    id: number
    name: string
    role: string
    position: string
    lastLogin: string | null
    isActive: boolean
  }>
}

export interface AdminDashboardData {
  currency: string
  periodStart: string
  periodEnd: string
  periodLabel: string
  comparisonLabel: string
  cards: {
    totalSales: MetricCardValue
    balanceToReceive: MetricCardValue
    totalProfit: MetricCardValue & {
      currentGross: number
      currentNet: number
      previousGross?: number
      previousNet?: number
      netDiffPercent?: number
      isNetIncrease?: boolean
      isFiltered?: boolean
    }
    totalExpenses: MetricCardValue
    totalCogs: MetricCardValue
    totalProductsSold: MetricCardValue
    totalOrders: MetricCardValue
  }
  chartData: Record<DashboardMetric, ChartDataPoint[]>
  staffSummary: StaffSummaryData
}

export interface AdminDashboardFilteredOrder {
  id: number
  sale_date: string
  customer_name: string
  staff_name: string
  status: string
  payment_status: string
  delivery_status: string
  payment_method: string
  total_amount: number
  discount: number
  received_amount: number
  balance_due: number
}

// ---------------------------------------------------------------------------
// 1. PIN & Lock Status Server Actions
// ---------------------------------------------------------------------------

export async function getAdminDashboardLockStatus() {
  try {
    const actor = await getAdminActor()
    if (!actor.isAuthorized) {
      return {
        unlocked: false,
        isAdmin: false,
        adminRole: null,
        message: actor.error || "Unauthorized",
      }
    }

    const unlocked = await isDashboardUnlockedSession()
    return {
      unlocked,
      isAdmin: true,
      adminRole: actor.adminRole,
      adminName: actor.name,
      deviceId: actor.deviceId,
    }
  } catch (error) {
    console.error("getAdminDashboardLockStatus error:", error)
    return {
      unlocked: false,
      isAdmin: false,
      adminRole: null,
      message: "Failed to determine lock state",
    }
  }
}

export async function unlockAdminDashboard(pin: string) {
  try {
    const actor = await getAdminActor()
    if (!actor.isAuthorized) {
      return {
        success: false,
        message: actor.error || "Only administrators can unlock the dashboard.",
      }
    }

    const isValidPin = await verifyDashboardPin(pin)
    if (!isValidPin) {
      return {
        success: false,
        message: "Incorrect Admin PIN. Please try again.",
      }
    }

    await setDashboardUnlockedSession({
      adminRole: actor.adminRole!,
      actorId: actor.actorId,
      deviceId: actor.deviceId,
    })

    return {
      success: true,
      message: "Dashboard unlocked successfully.",
    }
  } catch (error) {
    console.error("unlockAdminDashboard error:", error)
    return {
      success: false,
      message: "An error occurred while verifying the PIN.",
    }
  }
}

export async function lockAdminDashboard() {
  try {
    await clearDashboardUnlockedSession()
    return { success: true, message: "Dashboard locked." }
  } catch (error) {
    console.error("lockAdminDashboard error:", error)
    return { success: true }
  }
}

// ---------------------------------------------------------------------------
// 2. Filter Options Server Action
// ---------------------------------------------------------------------------

export async function getAdminDashboardFilterOptions(deviceId?: number) {
  try {
    const actor = await getAdminActor()
    if (!actor.isAuthorized) {
      return {
        success: false,
        message: "Unauthorized",
        data: null,
      }
    }

    const effectiveDeviceId = deviceId || actor.deviceId || 0

    // Run all option queries in parallel
    const [staffRows, courierRows, paymentRows, statusRows, partnerRows] = await Promise.all([
      effectiveDeviceId > 0
        ? sql`SELECT id, name, role FROM staff WHERE device_id = ${effectiveDeviceId} ORDER BY name ASC`
        : sql`SELECT id, name, role FROM staff ORDER BY name ASC`,

      effectiveDeviceId > 0
        ? sql`
            SELECT DISTINCT courier_service_name as name
            FROM sales
            WHERE courier_service_name IS NOT NULL AND courier_service_name != '' AND device_id = ${effectiveDeviceId}
            UNION
            SELECT name FROM master_data WHERE category = 'courier' AND (device_id = ${effectiveDeviceId} OR device_id = 0)
            ORDER BY name ASC
          `
        : sql`
            SELECT DISTINCT courier_service_name as name
            FROM sales
            WHERE courier_service_name IS NOT NULL AND courier_service_name != ''
            UNION
            SELECT name FROM master_data WHERE category = 'courier'
            ORDER BY name ASC
          `,

      effectiveDeviceId > 0
        ? sql`
            SELECT DISTINCT payment_method as name
            FROM sales
            WHERE payment_method IS NOT NULL AND payment_method != '' AND device_id = ${effectiveDeviceId}
            ORDER BY name ASC
          `
        : sql`
            SELECT DISTINCT payment_method as name
            FROM sales
            WHERE payment_method IS NOT NULL AND payment_method != ''
            ORDER BY name ASC
          `,

      effectiveDeviceId > 0
        ? sql`
            SELECT DISTINCT status as name
            FROM sales
            WHERE status IS NOT NULL AND status != '' AND device_id = ${effectiveDeviceId}
            ORDER BY name ASC
          `
        : sql`
            SELECT DISTINCT status as name
            FROM sales
            WHERE status IS NOT NULL AND status != ''
            ORDER BY name ASC
          `,

      effectiveDeviceId > 0
        ? sql`
            SELECT id, name FROM staff WHERE role = 'partner' AND device_id = ${effectiveDeviceId}
            UNION
            SELECT id, name FROM master_data WHERE category = 'courier' AND (device_id = ${effectiveDeviceId} OR device_id = 0)
            ORDER BY name ASC
          `
        : sql`
            SELECT id, name FROM staff WHERE role = 'partner'
            UNION
            SELECT id, name FROM master_data WHERE category = 'courier'
            ORDER BY name ASC
          `,
    ])

    return {
      success: true,
      data: {
        staff: staffRows.map((s: any) => ({ id: s.id, name: s.name, role: s.role })),
        courierServices: courierRows.map((c: any) => c.name).filter(Boolean),
        courierPartners: partnerRows.map((p: any) => ({ id: p.id, name: p.name })),
        paymentMethods: paymentRows.map((p: any) => p.name).filter(Boolean),
        statuses: statusRows.map((s: any) => s.name).filter(Boolean),
      },
    }
  } catch (error) {
    console.error("getAdminDashboardFilterOptions error:", error)
    return {
      success: false,
      message: "Failed to load dashboard filter options.",
      data: null,
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Main Dashboard Data Aggregation Action
// ---------------------------------------------------------------------------

function isEcomAllowedDevice(deviceId: number): boolean {
  const allowed = process.env.ECOMMERCE_DEVICE_IDS
    ? process.env.ECOMMERCE_DEVICE_IDS.split(",").map((id) => Number(id.trim()))
    : [1, 4]
  return allowed.includes(Number(deviceId))
}

function calculatePercentageDiff(current: number, previous: number) {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) {
    return { diff: 0, isIncrease: false }
  }
  if (previous === 0) {
    if (current > 0) return { diff: 100, isIncrease: true }
    if (current < 0) return { diff: -100, isIncrease: false }
    return { diff: 0, isIncrease: false }
  }
  const rawDiff = ((current - previous) / Math.abs(previous)) * 100
  return {
    diff: Number.isFinite(rawDiff) ? Math.round(Math.abs(rawDiff) * 10) / 10 : 0,
    isIncrease: rawDiff >= 0,
  }
}

function resolveDateRanges(query: AdminDashboardQuery) {
  const now = new Date()
  let currentStart: Date
  let currentEnd: Date

  switch (query.datePreset) {
    case "today":
      currentStart = startOfDay(now)
      currentEnd = endOfDay(now)
      break
    case "last_7_days":
      currentStart = startOfDay(subDays(now, 6))
      currentEnd = endOfDay(now)
      break
    case "last_month":
      const lastMonthDate = subMonths(now, 1)
      currentStart = startOfMonth(lastMonthDate)
      currentEnd = endOfMonth(lastMonthDate)
      break
    case "custom":
      const parsedFrom = query.customFrom ? parseISO(query.customFrom) : null
      const parsedTo = query.customTo ? parseISO(query.customTo) : null
      currentStart = parsedFrom && isValid(parsedFrom) ? startOfDay(parsedFrom) : startOfMonth(now)
      currentEnd = parsedTo && isValid(parsedTo) ? endOfDay(parsedTo) : endOfDay(now)
      break
    case "this_month":
    default:
      currentStart = startOfMonth(now)
      currentEnd = endOfDay(now)
      break
  }

  const durationDays = differenceInCalendarDays(currentEnd, currentStart) + 1

  let prevStart: Date
  let prevEnd: Date

  switch (query.comparisonType) {
    case "previous_month":
      prevStart = subMonths(currentStart, 1)
      prevEnd = subMonths(currentEnd, 1)
      break
    case "previous_year":
      prevStart = subYears(currentStart, 1)
      prevEnd = subYears(currentEnd, 1)
      break
    case "previous_period":
    default:
      prevStart = subDays(currentStart, durationDays)
      prevEnd = subDays(currentEnd, durationDays)
      break
  }

  return {
    currentStart,
    currentEnd,
    prevStart,
    prevEnd,
    durationDays,
  }
}

export async function getAdminDashboardData(query: AdminDashboardQuery) {
  try {
    // Security checks in parallel
    const [actor, isUnlocked] = await Promise.all([
      getAdminActor(),
      isDashboardUnlockedSession(),
    ])
    if (!actor.isAuthorized) {
      return {
        success: false,
        unauthorized: true,
        message: actor.error || "Unauthorized. Admin privileges required.",
        data: null,
      }
    }

    if (!isUnlocked) {
      return {
        success: false,
        locked: true,
        message: "Dashboard is locked. Please enter your Admin PIN to view financial metrics.",
        data: null,
      }
    }

    const effectiveDeviceId = query.deviceId || actor.deviceId || 0
    const allowEcom = effectiveDeviceId === 0 || isEcomAllowedDevice(effectiveDeviceId)
    const { currentStart, currentEnd, prevStart, prevEnd, durationDays } = resolveDateRanges(query)

    const currStartStr = format(currentStart, "yyyy-MM-dd HH:mm:ss")
    const currEndStr = format(currentEnd, "yyyy-MM-dd HH:mm:ss")
    const prevStartStr = format(prevStart, "yyyy-MM-dd HH:mm:ss")
    const prevEndStr = format(prevEnd, "yyyy-MM-dd HH:mm:ss")

    // Dynamic Filter Clauses
    const staffFilter = query.staffId && query.staffId !== "all" ? Number(query.staffId) : null
    const courierPartnerFilter =
      query.courierPartnerId && query.courierPartnerId !== "all" ? Number(query.courierPartnerId) : null
    const courierServiceFilter =
      query.courierServiceName && query.courierServiceName !== "all" ? query.courierServiceName.trim() : null
    const paymentMethodFilter =
      query.paymentMethod && query.paymentMethod !== "all" ? query.paymentMethod.trim() : null
    const statusFilter = query.status && query.status !== "all" ? query.status.trim() : null

    const hasSalesFilter = Boolean(
      staffFilter !== null ||
      courierPartnerFilter !== null ||
      courierServiceFilter !== null ||
      paymentMethodFilter !== null ||
      statusFilter !== null
    )

    const isHourly = durationDays <= 1

    // Run all dashboard queries in a single parallel batch
    const [
      deviceRes,
      currentDailyRows,
      previousDailyRows,
      currentDailyExpenses,
      previousDailyExpenses,
      staffStats,
      staffActivityRows,
    ] = await Promise.all([
      effectiveDeviceId > 0
        ? sql`SELECT currency FROM devices WHERE id = ${effectiveDeviceId} LIMIT 1`.catch(() => [])
        : Promise.resolve([]),
      isHourly
        ? sql`
            WITH filtered_sales AS (
              SELECT
                s.id,
                s.total_amount,
                COALESCE(s.received_amount, 0) as received_amount,
                COALESCE(
                  NULLIF(s.balance_amount, 0),
                  GREATEST(0, COALESCE(s.total_amount, 0) - COALESCE(s.discount, 0) - COALESCE(s.received_amount, 0))
                ) as balance_due,
                COALESCE(s.sale_date, s.created_at) as sale_date,
                EXTRACT(HOUR FROM COALESCE(s.sale_date, s.created_at))::int as hour_val
              FROM sales s
              WHERE s.total_amount != 'NaN'::numeric
                AND COALESCE(s.sale_date, s.created_at) >= ${currStartStr}::timestamp
                AND COALESCE(s.sale_date, s.created_at) <= ${currEndStr}::timestamp
                AND (${effectiveDeviceId === 0} OR s.device_id = ${effectiveDeviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
                AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
                AND (
                  (${statusFilter === null}
                    AND LOWER(TRIM(COALESCE(s.status, ''))) NOT IN ('cancelled', 'returned')
                    AND LOWER(TRIM(COALESCE(s.payment_status, ''))) NOT IN ('cancelled', 'returned')
                    AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) NOT IN ('returned', 'failed')
                  )
                  OR (${statusFilter !== null} AND LOWER(TRIM(s.status)) = LOWER(${statusFilter}))
                )
                AND (${staffFilter === null} OR s.staff_id = ${staffFilter})
                AND (${courierPartnerFilter === null} OR s.courier_partner_id = ${courierPartnerFilter})
                AND (${courierServiceFilter === null} OR LOWER(TRIM(COALESCE(s.courier_service_name, ''))) = LOWER(${courierServiceFilter}))
                AND (${paymentMethodFilter === null} OR LOWER(TRIM(COALESCE(s.payment_method, ''))) = LOWER(${paymentMethodFilter}))
            ),
            sales_agg AS (
              SELECT 
                hour_val,
                COUNT(id)::int as order_count,
                COALESCE(SUM(received_amount), 0)::numeric as total_sales,
                COALESCE(SUM(balance_due), 0)::numeric as balance_to_receive
              FROM filtered_sales
              GROUP BY hour_val
            ),
            batch_costs AS (
              SELECT sba.sale_item_id, SUM(sba.quantity * sba.cost_price) as alloc_cost
              FROM sale_batch_allocations sba
              JOIN sale_items si ON si.id = sba.sale_item_id
              JOIN filtered_sales fs ON fs.id = si.sale_id
              GROUP BY sba.sale_item_id
            ),
            items_agg AS (
              SELECT 
                fs.hour_val,
                COALESCE(SUM(si.quantity), 0)::int as total_quantity,
                COALESCE(SUM(
                  COALESCE(bc.alloc_cost, si.quantity * COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0))
                ), 0)::numeric as total_cogs
              FROM sale_items si
              JOIN filtered_sales fs ON si.sale_id = fs.id
              LEFT JOIN batch_costs bc ON bc.sale_item_id = si.id
              LEFT JOIN products p ON si.product_id = p.id
              LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
              GROUP BY fs.hour_val
            )
            SELECT 
              sa.hour_val,
              sa.order_count,
              sa.total_sales,
              sa.balance_to_receive,
              COALESCE(ia.total_quantity, 0)::int as total_quantity,
              COALESCE(ia.total_cogs, 0)::numeric as total_cogs
            FROM sales_agg sa
            LEFT JOIN items_agg ia ON sa.hour_val = ia.hour_val
            ORDER BY sa.hour_val ASC
          `
        : sql`
            WITH filtered_sales AS (
              SELECT
                s.id,
                s.total_amount,
                COALESCE(s.received_amount, 0) as received_amount,
                COALESCE(
                  NULLIF(s.balance_amount, 0),
                  GREATEST(0, COALESCE(s.total_amount, 0) - COALESCE(s.discount, 0) - COALESCE(s.received_amount, 0))
                ) as balance_due,
                COALESCE(s.sale_date, s.created_at) as sale_date,
                DATE(COALESCE(s.sale_date, s.created_at)) as day_date
              FROM sales s
              WHERE s.total_amount != 'NaN'::numeric
                AND COALESCE(s.sale_date, s.created_at) >= ${currStartStr}::timestamp
                AND COALESCE(s.sale_date, s.created_at) <= ${currEndStr}::timestamp
                AND (${effectiveDeviceId === 0} OR s.device_id = ${effectiveDeviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
                AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
                AND (
                  (${statusFilter === null}
                    AND LOWER(TRIM(COALESCE(s.status, ''))) NOT IN ('cancelled', 'returned')
                    AND LOWER(TRIM(COALESCE(s.payment_status, ''))) NOT IN ('cancelled', 'returned')
                    AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) NOT IN ('returned', 'failed')
                  )
                  OR (${statusFilter !== null} AND LOWER(TRIM(s.status)) = LOWER(${statusFilter}))
                )
                AND (${staffFilter === null} OR s.staff_id = ${staffFilter})
                AND (${courierPartnerFilter === null} OR s.courier_partner_id = ${courierPartnerFilter})
                AND (${courierServiceFilter === null} OR LOWER(TRIM(COALESCE(s.courier_service_name, ''))) = LOWER(${courierServiceFilter}))
                AND (${paymentMethodFilter === null} OR LOWER(TRIM(COALESCE(s.payment_method, ''))) = LOWER(${paymentMethodFilter}))
            ),
            sales_agg AS (
              SELECT 
                day_date,
                COUNT(id)::int as order_count,
                COALESCE(SUM(received_amount), 0)::numeric as total_sales,
                COALESCE(SUM(balance_due), 0)::numeric as balance_to_receive
              FROM filtered_sales
              GROUP BY day_date
            ),
            batch_costs AS (
              SELECT sba.sale_item_id, SUM(sba.quantity * sba.cost_price) as alloc_cost
              FROM sale_batch_allocations sba
              JOIN sale_items si ON si.id = sba.sale_item_id
              JOIN filtered_sales fs ON fs.id = si.sale_id
              GROUP BY sba.sale_item_id
            ),
            items_agg AS (
              SELECT 
                fs.day_date,
                COALESCE(SUM(si.quantity), 0)::int as total_quantity,
                COALESCE(SUM(
                  COALESCE(bc.alloc_cost, si.quantity * COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0))
                ), 0)::numeric as total_cogs
              FROM sale_items si
              JOIN filtered_sales fs ON si.sale_id = fs.id
              LEFT JOIN batch_costs bc ON bc.sale_item_id = si.id
              LEFT JOIN products p ON si.product_id = p.id
              LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
              GROUP BY fs.day_date
            )
            SELECT 
              sa.day_date,
              sa.order_count,
              sa.total_sales,
              sa.balance_to_receive,
              COALESCE(ia.total_quantity, 0)::int as total_quantity,
              COALESCE(ia.total_cogs, 0)::numeric as total_cogs
            FROM sales_agg sa
            LEFT JOIN items_agg ia ON sa.day_date = ia.day_date
            ORDER BY sa.day_date ASC
          `,
      isHourly
        ? sql`
            WITH filtered_sales AS (
              SELECT
                s.id,
                s.total_amount,
                COALESCE(s.received_amount, 0) as received_amount,
                COALESCE(
                  NULLIF(s.balance_amount, 0),
                  GREATEST(0, COALESCE(s.total_amount, 0) - COALESCE(s.discount, 0) - COALESCE(s.received_amount, 0))
                ) as balance_due,
                COALESCE(s.sale_date, s.created_at) as sale_date,
                EXTRACT(HOUR FROM COALESCE(s.sale_date, s.created_at))::int as hour_val
              FROM sales s
              WHERE s.total_amount != 'NaN'::numeric
                AND COALESCE(s.sale_date, s.created_at) >= ${prevStartStr}::timestamp
                AND COALESCE(s.sale_date, s.created_at) <= ${prevEndStr}::timestamp
                AND (${effectiveDeviceId === 0} OR s.device_id = ${effectiveDeviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
                AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
                AND (
                  (${statusFilter === null}
                    AND LOWER(TRIM(COALESCE(s.status, ''))) NOT IN ('cancelled', 'returned')
                    AND LOWER(TRIM(COALESCE(s.payment_status, ''))) NOT IN ('cancelled', 'returned')
                    AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) NOT IN ('returned', 'failed')
                  )
                  OR (${statusFilter !== null} AND LOWER(TRIM(s.status)) = LOWER(${statusFilter}))
                )
                AND (${staffFilter === null} OR s.staff_id = ${staffFilter})
                AND (${courierPartnerFilter === null} OR s.courier_partner_id = ${courierPartnerFilter})
                AND (${courierServiceFilter === null} OR LOWER(TRIM(COALESCE(s.courier_service_name, ''))) = LOWER(${courierServiceFilter}))
                AND (${paymentMethodFilter === null} OR LOWER(TRIM(COALESCE(s.payment_method, ''))) = LOWER(${paymentMethodFilter}))
            ),
            sales_agg AS (
              SELECT 
                hour_val,
                COUNT(id)::int as order_count,
                COALESCE(SUM(received_amount), 0)::numeric as total_sales,
                COALESCE(SUM(balance_due), 0)::numeric as balance_to_receive
              FROM filtered_sales
              GROUP BY hour_val
            ),
            batch_costs AS (
              SELECT sba.sale_item_id, SUM(sba.quantity * sba.cost_price) as alloc_cost
              FROM sale_batch_allocations sba
              JOIN sale_items si ON si.id = sba.sale_item_id
              JOIN filtered_sales fs ON fs.id = si.sale_id
              GROUP BY sba.sale_item_id
            ),
            items_agg AS (
              SELECT 
                fs.hour_val,
                COALESCE(SUM(si.quantity), 0)::int as total_quantity,
                COALESCE(SUM(
                  COALESCE(bc.alloc_cost, si.quantity * COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0))
                ), 0)::numeric as total_cogs
              FROM sale_items si
              JOIN filtered_sales fs ON si.sale_id = fs.id
              LEFT JOIN batch_costs bc ON bc.sale_item_id = si.id
              LEFT JOIN products p ON si.product_id = p.id
              LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
              GROUP BY fs.hour_val
            )
            SELECT 
              sa.hour_val,
              sa.order_count,
              sa.total_sales,
              sa.balance_to_receive,
              COALESCE(ia.total_quantity, 0)::int as total_quantity,
              COALESCE(ia.total_cogs, 0)::numeric as total_cogs
            FROM sales_agg sa
            LEFT JOIN items_agg ia ON sa.hour_val = ia.hour_val
            ORDER BY sa.hour_val ASC
          `
        : sql`
            WITH filtered_sales AS (
              SELECT
                s.id,
                s.total_amount,
                COALESCE(s.received_amount, 0) as received_amount,
                COALESCE(
                  NULLIF(s.balance_amount, 0),
                  GREATEST(0, COALESCE(s.total_amount, 0) - COALESCE(s.discount, 0) - COALESCE(s.received_amount, 0))
                ) as balance_due,
                COALESCE(s.sale_date, s.created_at) as sale_date,
                DATE(COALESCE(s.sale_date, s.created_at)) as day_date
              FROM sales s
              WHERE s.total_amount != 'NaN'::numeric
                AND COALESCE(s.sale_date, s.created_at) >= ${prevStartStr}::timestamp
                AND COALESCE(s.sale_date, s.created_at) <= ${prevEndStr}::timestamp
                AND (${effectiveDeviceId === 0} OR s.device_id = ${effectiveDeviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
                AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
                AND (
                  (${statusFilter === null}
                    AND LOWER(TRIM(COALESCE(s.status, ''))) NOT IN ('cancelled', 'returned')
                    AND LOWER(TRIM(COALESCE(s.payment_status, ''))) NOT IN ('cancelled', 'returned')
                    AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) NOT IN ('returned', 'failed')
                  )
                  OR (${statusFilter !== null} AND LOWER(TRIM(s.status)) = LOWER(${statusFilter}))
                )
                AND (${staffFilter === null} OR s.staff_id = ${staffFilter})
                AND (${courierPartnerFilter === null} OR s.courier_partner_id = ${courierPartnerFilter})
                AND (${courierServiceFilter === null} OR LOWER(TRIM(COALESCE(s.courier_service_name, ''))) = LOWER(${courierServiceFilter}))
                AND (${paymentMethodFilter === null} OR LOWER(TRIM(COALESCE(s.payment_method, ''))) = LOWER(${paymentMethodFilter}))
            ),
            sales_agg AS (
              SELECT 
                day_date,
                COUNT(id)::int as order_count,
                COALESCE(SUM(received_amount), 0)::numeric as total_sales,
                COALESCE(SUM(balance_due), 0)::numeric as balance_to_receive
              FROM filtered_sales
              GROUP BY day_date
            ),
            batch_costs AS (
              SELECT sba.sale_item_id, SUM(sba.quantity * sba.cost_price) as alloc_cost
              FROM sale_batch_allocations sba
              JOIN sale_items si ON si.id = sba.sale_item_id
              JOIN filtered_sales fs ON fs.id = si.sale_id
              GROUP BY sba.sale_item_id
            ),
            items_agg AS (
              SELECT 
                fs.day_date,
                COALESCE(SUM(si.quantity), 0)::int as total_quantity,
                COALESCE(SUM(
                  COALESCE(bc.alloc_cost, si.quantity * COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0))
                ), 0)::numeric as total_cogs
              FROM sale_items si
              JOIN filtered_sales fs ON si.sale_id = fs.id
              LEFT JOIN batch_costs bc ON bc.sale_item_id = si.id
              LEFT JOIN products p ON si.product_id = p.id
              LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
              GROUP BY fs.day_date
            )
            SELECT 
              sa.day_date,
              sa.order_count,
              sa.total_sales,
              sa.balance_to_receive,
              COALESCE(ia.total_quantity, 0)::int as total_quantity,
              COALESCE(ia.total_cogs, 0)::numeric as total_cogs
            FROM sales_agg sa
            LEFT JOIN items_agg ia ON sa.day_date = ia.day_date
            ORDER BY sa.day_date ASC
          `,
      isHourly
        ? sql`
            SELECT 
              EXTRACT(HOUR FROM transaction_date)::int as hour_val,
              COALESCE(SUM(debit_amount), 0)::numeric as total_expenses
            FROM financial_transactions
            WHERE transaction_date >= ${currStartStr}::timestamp
              AND transaction_date <= ${currEndStr}::timestamp
              AND (${effectiveDeviceId === 0} OR device_id = ${effectiveDeviceId})
              AND (
                (transaction_type = 'manual' AND debit_amount > 0)
              )
            GROUP BY EXTRACT(HOUR FROM transaction_date)::int
            ORDER BY hour_val ASC
          `
        : sql`
            SELECT 
              DATE(transaction_date) as day_date,
              COALESCE(SUM(debit_amount), 0)::numeric as total_expenses
            FROM financial_transactions
            WHERE transaction_date >= ${currStartStr}::timestamp
              AND transaction_date <= ${currEndStr}::timestamp
              AND (${effectiveDeviceId === 0} OR device_id = ${effectiveDeviceId})
              AND (
                (transaction_type = 'manual' AND debit_amount > 0)
              )
            GROUP BY DATE(transaction_date)
            ORDER BY day_date ASC
          `,
      isHourly
        ? sql`
            SELECT 
              EXTRACT(HOUR FROM transaction_date)::int as hour_val,
              COALESCE(SUM(debit_amount), 0)::numeric as total_expenses
            FROM financial_transactions
            WHERE transaction_date >= ${prevStartStr}::timestamp
              AND transaction_date <= ${prevEndStr}::timestamp
              AND (${effectiveDeviceId === 0} OR device_id = ${effectiveDeviceId})
              AND (
                (transaction_type = 'manual' AND debit_amount > 0)
              )
            GROUP BY EXTRACT(HOUR FROM transaction_date)::int
            ORDER BY hour_val ASC
          `
        : sql`
            SELECT 
              DATE(transaction_date) as day_date,
              COALESCE(SUM(debit_amount), 0)::numeric as total_expenses
            FROM financial_transactions
            WHERE transaction_date >= ${prevStartStr}::timestamp
              AND transaction_date <= ${prevEndStr}::timestamp
              AND (${effectiveDeviceId === 0} OR device_id = ${effectiveDeviceId})
              AND (
                (transaction_type = 'manual' AND debit_amount > 0)
              )
            GROUP BY DATE(transaction_date)
            ORDER BY day_date ASC
          `,
      sql`
        SELECT 
          COUNT(*)::int as total_staff,
          COALESCE(SUM(CASE WHEN is_active = true THEN 1 ELSE 0 END), 0)::int as active_staff,
          (
            SELECT COUNT(DISTINCT staff_id)::int
            FROM staff_attendance
            WHERE date = CURRENT_DATE
              AND (${effectiveDeviceId === 0} OR device_id = ${effectiveDeviceId})
          ) as today_logins
        FROM staff
        WHERE (${effectiveDeviceId === 0} OR device_id = ${effectiveDeviceId})
          AND COALESCE(user_type, 'staff') = 'staff'
      `,
      sql`
        SELECT 
          s.id,
          s.name,
          s.role,
          s.position,
          s.is_active,
          COALESCE(
            (SELECT MAX(sa.check_in) FROM staff_attendance sa WHERE sa.staff_id = s.id),
            s.updated_at
          ) as last_login
        FROM staff s
        WHERE (${effectiveDeviceId === 0} OR s.device_id = ${effectiveDeviceId})
          AND COALESCE(s.user_type, 'staff') = 'staff'
        ORDER BY s.name ASC
      `,
    ])

    const currency = deviceRes[0]?.currency || "INR"

    // Safe Numeric Parser
    const toNum = (val: any) => {
      const n = Number(val)
      return Number.isFinite(n) ? n : 0
    }

    // Derive period card totals directly from full daily/hourly query results
    const currSales = currentDailyRows.reduce((sum: number, r: any) => sum + toNum(r.total_sales), 0)
    const currBalanceToReceive = currentDailyRows.reduce((sum: number, r: any) => sum + toNum(r.balance_to_receive), 0)
    const currOrders = currentDailyRows.reduce((sum: number, r: any) => sum + toNum(r.order_count), 0)
    const currQuantity = currentDailyRows.reduce((sum: number, r: any) => sum + toNum(r.total_quantity), 0)
    const currCogs = currentDailyRows.reduce((sum: number, r: any) => sum + toNum(r.total_cogs), 0)
    const currExpenses = currentDailyExpenses.reduce((sum: number, r: any) => sum + toNum(r.total_expenses), 0)
    const currGrossProfit = currSales - currCogs
    const currNetProfit = currGrossProfit - currExpenses

    const prevSales = previousDailyRows.reduce((sum: number, r: any) => sum + toNum(r.total_sales), 0)
    const prevBalanceToReceive = previousDailyRows.reduce((sum: number, r: any) => sum + toNum(r.balance_to_receive), 0)
    const prevOrders = previousDailyRows.reduce((sum: number, r: any) => sum + toNum(r.order_count), 0)
    const prevQuantity = previousDailyRows.reduce((sum: number, r: any) => sum + toNum(r.total_quantity), 0)
    const prevCogs = previousDailyRows.reduce((sum: number, r: any) => sum + toNum(r.total_cogs), 0)
    const prevExpenses = previousDailyExpenses.reduce((sum: number, r: any) => sum + toNum(r.total_expenses), 0)
    const prevGrossProfit = prevSales - prevCogs
    const prevNetProfit = prevGrossProfit - prevExpenses

    // Differences
    const salesDiff = calculatePercentageDiff(currSales, prevSales)
    const balanceToReceiveDiff = calculatePercentageDiff(currBalanceToReceive, prevBalanceToReceive)
    const profitDiff = calculatePercentageDiff(currGrossProfit, prevGrossProfit)
    const netProfitDiff = calculatePercentageDiff(currNetProfit, prevNetProfit)
    const expensesDiff = calculatePercentageDiff(currExpenses, prevExpenses)
    const cogsDiff = calculatePercentageDiff(currCogs, prevCogs)
    const quantityDiff = calculatePercentageDiff(currQuantity, prevQuantity)
    const ordersDiff = calculatePercentageDiff(currOrders, prevOrders)

    // Map data by key (hour number or date string YYYY-MM-DD)
    const currSalesMap = new Map<number | string, any>()
    currentDailyRows.forEach((r: any) => {
      const key = isHourly ? Number(r.hour_val) : format(new Date(r.day_date), "yyyy-MM-dd")
      currSalesMap.set(key, r)
    })

    const prevSalesMap = new Map<number | string, any>()
    previousDailyRows.forEach((r: any) => {
      const key = isHourly ? Number(r.hour_val) : format(new Date(r.day_date), "yyyy-MM-dd")
      prevSalesMap.set(key, r)
    })

    const currExpenseMap = new Map<number | string, number>()
    currentDailyExpenses.forEach((r: any) => {
      const key = isHourly ? Number(r.hour_val) : format(new Date(r.day_date), "yyyy-MM-dd")
      currExpenseMap.set(key, Number(r.total_expenses || 0))
    })

    const prevExpenseMap = new Map<number | string, number>()
    previousDailyExpenses.forEach((r: any) => {
      const key = isHourly ? Number(r.hour_val) : format(new Date(r.day_date), "yyyy-MM-dd")
      prevExpenseMap.set(key, Number(r.total_expenses || 0))
    })

    // Build timeline points
    const salesChart: ChartDataPoint[] = []
    const balanceToReceiveChart: ChartDataPoint[] = []
    const profitChart: ChartDataPoint[] = []
    const expensesChart: ChartDataPoint[] = []
    const cogsChart: ChartDataPoint[] = []
    const quantityChart: ChartDataPoint[] = []
    const ordersChart: ChartDataPoint[] = []

    if (isHourly) {
      for (let h = 0; h < 24; h++) {
        const hourLabel = `${String(h).padStart(2, "0")}:00`
        const currKey = `${format(currentStart, "yyyy-MM-dd")} ${hourLabel}`
        const prevKey = `${format(prevStart, "yyyy-MM-dd")} ${hourLabel}`

        const currData = currSalesMap.get(h) || { total_sales: 0, balance_to_receive: 0, order_count: 0, total_quantity: 0, total_cogs: 0 }
        const prevData = prevSalesMap.get(h) || { total_sales: 0, balance_to_receive: 0, order_count: 0, total_quantity: 0, total_cogs: 0 }

        const currDaySales = Number(currData.total_sales || 0)
        const prevDaySales = Number(prevData.total_sales || 0)

        const currDayBal = Number(currData.balance_to_receive || 0)
        const prevDayBal = Number(prevData.balance_to_receive || 0)

        const currDayOrders = Number(currData.order_count || 0)
        const prevDayOrders = Number(prevData.order_count || 0)

        const currDayQty = Number(currData.total_quantity || 0)
        const prevDayQty = Number(prevData.total_quantity || 0)

        const currDayCogs = Number(currData.total_cogs || 0)
        const prevDayCogs = Number(prevData.total_cogs || 0)

        const currDayExp = currExpenseMap.get(h) || 0
        const prevDayExp = prevExpenseMap.get(h) || 0

        const currDayProfit = currDaySales - currDayCogs
        const prevDayProfit = prevDaySales - prevDayCogs

        salesChart.push({
          label: hourLabel,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDaySales,
          previousVal: prevDaySales,
        })

        balanceToReceiveChart.push({
          label: hourLabel,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayBal,
          previousVal: prevDayBal,
        })

        profitChart.push({
          label: hourLabel,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayProfit,
          previousVal: prevDayProfit,
        })

        expensesChart.push({
          label: hourLabel,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayExp,
          previousVal: prevDayExp,
        })

        cogsChart.push({
          label: hourLabel,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayCogs,
          previousVal: prevDayCogs,
        })

        quantityChart.push({
          label: hourLabel,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayQty,
          previousVal: prevDayQty,
        })

        ordersChart.push({
          label: hourLabel,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayOrders,
          previousVal: prevDayOrders,
        })
      }
    } else {
      for (let i = 0; i < Math.min(durationDays, 366); i++) {
        const currDay = addDays(currentStart, i)
        const prevDay = addDays(prevStart, i)

        const currKey = format(currDay, "yyyy-MM-dd")
        const prevKey = format(prevDay, "yyyy-MM-dd")

        const currData = currSalesMap.get(currKey) || { total_sales: 0, balance_to_receive: 0, order_count: 0, total_quantity: 0, total_cogs: 0 }
        const prevData = prevSalesMap.get(prevKey) || { total_sales: 0, balance_to_receive: 0, order_count: 0, total_quantity: 0, total_cogs: 0 }

        const currDaySales = Number(currData.total_sales || 0)
        const prevDaySales = Number(prevData.total_sales || 0)

        const currDayBal = Number(currData.balance_to_receive || 0)
        const prevDayBal = Number(prevData.balance_to_receive || 0)

        const currDayOrders = Number(currData.order_count || 0)
        const prevDayOrders = Number(prevData.order_count || 0)

        const currDayQty = Number(currData.total_quantity || 0)
        const prevDayQty = Number(prevData.total_quantity || 0)

        const currDayCogs = Number(currData.total_cogs || 0)
        const prevDayCogs = Number(prevData.total_cogs || 0)

        const currDayExp = currExpenseMap.get(currKey) || 0
        const prevDayExp = prevExpenseMap.get(currKey) || 0

        const currDayProfit = currDaySales - currDayCogs
        const prevDayProfit = prevDaySales - prevDayCogs

        const label = format(currDay, "dd MMM")

        salesChart.push({
          label,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDaySales,
          previousVal: prevDaySales,
        })

        balanceToReceiveChart.push({
          label,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayBal,
          previousVal: prevDayBal,
        })

        profitChart.push({
          label,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayProfit,
          previousVal: prevDayProfit,
        })

        expensesChart.push({
          label,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayExp,
          previousVal: prevDayExp,
        })

        cogsChart.push({
          label,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayCogs,
          previousVal: prevDayCogs,
        })

        quantityChart.push({
          label,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayQty,
          previousVal: prevDayQty,
        })

        ordersChart.push({
          label,
          currentDate: currKey,
          previousDate: prevKey,
          currentVal: currDayOrders,
          previousVal: prevDayOrders,
        })
      }
    }

    // Staff Statistics & Activity List already fetched in the parallel batch above

    const totalStaff = Number(staffStats[0]?.total_staff || 0)
    const activeStaff = Number(staffStats[0]?.active_staff || 0)
    const todayLogins = Number(staffStats[0]?.today_logins || 0)

    const staffActivity = staffActivityRows.map((row: any) => ({
      id: row.id,
      name: row.name,
      role: row.role || "staff",
      position: row.position || "Staff Member",
      lastLogin: row.last_login ? new Date(row.last_login).toISOString() : null,
      isActive: Boolean(row.is_active),
    }))

    // Period Labels
    const periodStart = format(currentStart, "yyyy-MM-dd")
    const periodEnd = format(currentEnd, "yyyy-MM-dd")
    const periodLabel = `${format(currentStart, "dd MMM yyyy")} - ${format(currentEnd, "dd MMM yyyy")}`
    const comparisonLabel = `${format(prevStart, "dd MMM yyyy")} - ${format(prevEnd, "dd MMM yyyy")}`

    const payload: AdminDashboardData = {
      currency,
      periodStart,
      periodEnd,
      periodLabel,
      comparisonLabel,
      cards: {
        totalSales: {
          current: currSales,
          previous: prevSales,
          diffPercent: salesDiff.diff,
          isIncrease: salesDiff.isIncrease,
          isPositiveDirection: true,
        },
        balanceToReceive: {
          current: currBalanceToReceive,
          previous: prevBalanceToReceive,
          diffPercent: balanceToReceiveDiff.diff,
          isIncrease: balanceToReceiveDiff.isIncrease,
          isPositiveDirection: false,
        },
        totalProfit: {
          current: currGrossProfit,
          previous: prevGrossProfit,
          diffPercent: profitDiff.diff,
          isIncrease: profitDiff.isIncrease,
          isPositiveDirection: true,
          currentGross: currGrossProfit,
          currentNet: currNetProfit,
          previousGross: prevGrossProfit,
          previousNet: prevNetProfit,
          netDiffPercent: netProfitDiff.diff,
          isNetIncrease: netProfitDiff.isIncrease,
          isFiltered: hasSalesFilter,
        },
        totalExpenses: {
          current: currExpenses,
          previous: prevExpenses,
          diffPercent: expensesDiff.diff,
          isIncrease: expensesDiff.isIncrease,
          isPositiveDirection: false, // Expense increase is considered red
        },
        totalCogs: {
          current: currCogs,
          previous: prevCogs,
          diffPercent: cogsDiff.diff,
          isIncrease: cogsDiff.isIncrease,
          isPositiveDirection: false,
        },
        totalProductsSold: {
          current: currQuantity,
          previous: prevQuantity,
          diffPercent: quantityDiff.diff,
          isIncrease: quantityDiff.isIncrease,
          isPositiveDirection: true,
        },
        totalOrders: {
          current: currOrders,
          previous: prevOrders,
          diffPercent: ordersDiff.diff,
          isIncrease: ordersDiff.isIncrease,
          isPositiveDirection: true,
        },
      },
      chartData: {
        sales: salesChart,
        balanceToReceive: balanceToReceiveChart,
        profit: profitChart,
        expenses: expensesChart,
        cogs: cogsChart,
        quantity: quantityChart,
        orders: ordersChart,
      },
      staffSummary: {
        totalStaff,
        activeStaff,
        todayLogins,
        activity: staffActivity,
      },
    }

    return {
      success: true,
      data: payload,
    }
  } catch (error) {
    console.error("getAdminDashboardData error:", error)
    return {
      success: false,
      message: "An unexpected error occurred while calculating dashboard metrics.",
      data: null,
    }
  }
}

export async function getAdminDashboardFilteredOrders(query: AdminDashboardQuery): Promise<{
  success: boolean
  message?: string
  data: AdminDashboardFilteredOrder[]
}> {
  try {
    const actor = await getAdminActor()
    if (!actor.isAuthorized) {
      return { success: false, message: "Unauthorized", data: [] }
    }

    const unlocked = await isDashboardUnlockedSession()
    if (!unlocked) {
      return { success: false, message: "Dashboard is locked.", data: [] }
    }

    const effectiveDeviceId = query.deviceId ? Number(query.deviceId) : 0
    const allowEcom = effectiveDeviceId === 0 || isEcomAllowedDevice(effectiveDeviceId)

    const { currentStart, currentEnd } = resolveDateRanges(query)
    const currStartStr = format(currentStart, "yyyy-MM-dd HH:mm:ss")
    const currEndStr = format(currentEnd, "yyyy-MM-dd HH:mm:ss")

    const staffFilter = query.staffId && query.staffId !== "all" ? Number(query.staffId) : null
    const courierPartnerFilter =
      query.courierPartnerId && query.courierPartnerId !== "all" ? Number(query.courierPartnerId) : null
    const courierServiceFilter =
      query.courierServiceName && query.courierServiceName !== "all" ? query.courierServiceName.trim() : null
    const paymentMethodFilter =
      query.paymentMethod && query.paymentMethod !== "all" ? query.paymentMethod.trim() : null
    const statusFilter = query.status && query.status !== "all" ? query.status.trim() : null

    const rows = await sql`
      SELECT
        s.id,
        COALESCE(s.sale_date, s.created_at) as sale_date,
        COALESCE(NULLIF(TRIM(s.customer_name_override), ''), c.name, 'Walk-in Customer') as customer_name,
        COALESCE(st.name, 'Store / Admin') as staff_name,
        COALESCE(s.status, 'Completed') as status,
        COALESCE(s.payment_status, '') as payment_status,
        COALESCE(s.delivery_status, '') as delivery_status,
        COALESCE(s.payment_method, 'Cash') as payment_method,
        COALESCE(s.total_amount, 0)::numeric as total_amount,
        COALESCE(s.discount, 0)::numeric as discount,
        COALESCE(s.received_amount, 0)::numeric as received_amount,
        COALESCE(
          NULLIF(s.balance_amount, 0),
          GREATEST(0, COALESCE(s.total_amount, 0) - COALESCE(s.discount, 0) - COALESCE(s.received_amount, 0))
        )::numeric as balance_due
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      LEFT JOIN staff st ON s.staff_id = st.id
      WHERE s.total_amount != 'NaN'::numeric
        AND COALESCE(s.sale_date, s.created_at) >= ${currStartStr}::timestamp
        AND COALESCE(s.sale_date, s.created_at) <= ${currEndStr}::timestamp
        AND (${effectiveDeviceId === 0} OR s.device_id = ${effectiveDeviceId} OR (${allowEcom} = true AND s.source = 'ECOMMERCE'))
        AND (${allowEcom} = true OR s.source IS NULL OR s.source != 'ECOMMERCE')
        AND (
          (${statusFilter === null}
            AND LOWER(TRIM(COALESCE(s.status, ''))) NOT IN ('cancelled', 'returned')
            AND LOWER(TRIM(COALESCE(s.payment_status, ''))) NOT IN ('cancelled', 'returned')
            AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) NOT IN ('returned', 'failed')
          )
          OR (${statusFilter !== null} AND LOWER(TRIM(s.status)) = LOWER(${statusFilter}))
        )
        AND (${staffFilter === null} OR s.staff_id = ${staffFilter})
        AND (${courierPartnerFilter === null} OR s.courier_partner_id = ${courierPartnerFilter})
        AND (${courierServiceFilter === null} OR LOWER(TRIM(COALESCE(s.courier_service_name, ''))) = LOWER(${courierServiceFilter}))
        AND (${paymentMethodFilter === null} OR LOWER(TRIM(COALESCE(s.payment_method, ''))) = LOWER(${paymentMethodFilter}))
      ORDER BY COALESCE(s.sale_date, s.created_at) DESC, s.id DESC
      LIMIT 500
    `

    return {
      success: true,
      data: rows.map((r: any) => ({
        id: Number(r.id),
        sale_date: r.sale_date ? new Date(r.sale_date).toISOString() : "",
        customer_name: String(r.customer_name || "Walk-in Customer"),
        staff_name: String(r.staff_name || "Store / Admin"),
        status: String(r.status || ""),
        payment_status: String(r.payment_status || ""),
        delivery_status: String(r.delivery_status || ""),
        payment_method: String(r.payment_method || ""),
        total_amount: Number(r.total_amount || 0),
        discount: Number(r.discount || 0),
        received_amount: Number(r.received_amount || 0),
        balance_due: Number(r.balance_due || 0),
      })),
    }
  } catch (error) {
    console.error("getAdminDashboardFilteredOrders error:", error)
    return {
      success: false,
      message: "Failed to load filtered orders.",
      data: [],
    }
  }
}

export interface StaffFinancialModalMetrics {
  salesCount: number
  receivedSalesAmount: number
  cogs: number
  profit: number
  courierExpense: number
  currency: string
}

export async function getStaffFinancialModalMetrics(params: {
  staffId: number
  deviceId?: number
  startDate: string
  endDate: string
}): Promise<{
  success: boolean
  message?: string
  data: StaffFinancialModalMetrics | null
}> {
  try {
    const [actor, unlocked] = await Promise.all([
      getAdminActor(),
      isDashboardUnlockedSession(),
    ])
    if (!actor.isAuthorized) {
      return { success: false, message: "Unauthorized", data: null }
    }

    if (!unlocked) {
      return { success: false, message: "Dashboard is locked.", data: null }
    }

    const effectiveDeviceId =
      typeof params.deviceId === "number" && params.deviceId > 0
        ? params.deviceId
        : actor.deviceId || 0

    const startStr = `${params.startDate.slice(0, 10)} 00:00:00`
    const endStr = `${params.endDate.slice(0, 10)} 23:59:59`

    const [deviceRes, summaryRows] = await Promise.all([
      effectiveDeviceId > 0
        ? sql`SELECT currency FROM devices WHERE id = ${effectiveDeviceId} LIMIT 1`.catch(() => [])
        : Promise.resolve([]),
      sql`
        WITH staff_sales AS (
          SELECT
            s.id,
            COALESCE(s.received_amount, 0)::numeric as received_amount,
            COALESCE(s.expense_courier, 0)::numeric as courier_expense
          FROM sales s
          WHERE s.staff_id = ${params.staffId}
            AND s.total_amount != 'NaN'::numeric
            AND (
              (s.sale_date IS NOT NULL AND s.sale_date >= ${startStr}::timestamp AND s.sale_date <= ${endStr}::timestamp)
              OR (s.sale_date IS NULL AND s.created_at >= ${startStr}::timestamp AND s.created_at <= ${endStr}::timestamp)
            )
            AND (${effectiveDeviceId === 0} OR s.device_id = ${effectiveDeviceId})
            AND LOWER(TRIM(COALESCE(s.status, ''))) NOT IN ('cancelled', 'returned')
            AND LOWER(TRIM(COALESCE(s.payment_status, ''))) NOT IN ('cancelled', 'returned')
            AND LOWER(TRIM(COALESCE(s.delivery_status, ''))) NOT IN ('returned', 'failed')
        ),
        cogs_agg AS (
          SELECT
            COALESCE(SUM(
              COALESCE(
                (SELECT SUM(sba.quantity * sba.cost_price) FROM sale_batch_allocations sba WHERE sba.sale_item_id = si.id),
                si.quantity * COALESCE(si.cost, pv.wholesale_price, p.wholesale_price, 0)
              )
            ), 0)::numeric as total_cogs
          FROM sale_items si
          JOIN staff_sales ss ON si.sale_id = ss.id
          LEFT JOIN products p ON si.product_id = p.id
          LEFT JOIN product_variants pv ON si.product_variant_id = pv.id
        ),
        sales_agg AS (
          SELECT
            COUNT(id)::int as sales_count,
            COALESCE(SUM(received_amount), 0)::numeric as received_sales_amount,
            COALESCE(SUM(courier_expense), 0)::numeric as courier_expense
          FROM staff_sales
        )
        SELECT
          sa.sales_count,
          sa.received_sales_amount,
          sa.courier_expense,
          ca.total_cogs
        FROM sales_agg sa
        CROSS JOIN cogs_agg ca
      `,
    ])

    const currency = deviceRes[0]?.currency || "INR"
    const row = summaryRows[0] || {}
    const salesCount = Number(row.sales_count || 0)
    const receivedSalesAmount = Number(row.received_sales_amount || 0)
    const cogs = Number(row.total_cogs || 0)
    const courierExpense = Number(row.courier_expense || 0)
    const profit = receivedSalesAmount - cogs - courierExpense

    return {
      success: true,
      data: {
        salesCount,
        receivedSalesAmount,
        cogs,
        profit,
        courierExpense,
        currency,
      },
    }
  } catch (error) {
    console.error("getStaffFinancialModalMetrics error:", error)
    return {
      success: false,
      message: "Failed to load staff performance metrics.",
      data: null,
    }
  }
}

export interface PurchaseManagerModalMetrics {
  totalOrders: number
  totalAmount: number
  deliveredCount: number
  returnedCount: number
  returnedAmount: number
  cancelledCount: number
  cancelledAmount: number
  currency: string
  suppliers: Array<{
    supplierName: string
    orderCount: number
  }>
}

export async function getPurchaseManagerModalMetrics(params: {
  staffId: number
  deviceId?: number
  startDate: string
  endDate: string
}): Promise<{
  success: boolean
  message?: string
  data: PurchaseManagerModalMetrics | null
}> {
  try {
    const [actor, unlocked] = await Promise.all([
      getAdminActor(),
      isDashboardUnlockedSession(),
    ])
    if (!actor.isAuthorized) {
      return { success: false, message: "Unauthorized", data: null }
    }
    if (!unlocked) {
      return { success: false, message: "Dashboard is locked.", data: null }
    }

    const effectiveDeviceId =
      typeof params.deviceId === "number" && params.deviceId > 0
        ? params.deviceId
        : actor.deviceId || 0

    const startStr = `${params.startDate.slice(0, 10)} 00:00:00`
    const endStr = `${params.endDate.slice(0, 10)} 23:59:59`

    const [deviceRes, summaryRows, supplierRows] = await Promise.all([
      effectiveDeviceId > 0
        ? sql`SELECT currency FROM devices WHERE id = ${effectiveDeviceId} LIMIT 1`.catch(() => [])
        : Promise.resolve([]),
      sql`
        SELECT
          COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(p.purchase_status, ''))) IN ('delivered', 'received', 'ordered') THEN 1 ELSE 0 END), 0)::int as total_orders,
          COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(p.purchase_status, ''))) IN ('delivered', 'received', 'ordered') THEN COALESCE(p.received_amount, 0) ELSE 0 END), 0)::numeric as total_amount,
          COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(p.purchase_status, ''))) IN ('delivered', 'received') THEN 1 ELSE 0 END), 0)::int as delivered_count,
          COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(p.purchase_status, ''))) = 'returned' OR LOWER(TRIM(COALESCE(p.status, ''))) = 'returned' OR EXISTS (SELECT 1 FROM purchase_returns pr WHERE pr.purchase_id = p.id) THEN 1 ELSE 0 END), 0)::int as returned_count,
          COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(p.purchase_status, ''))) = 'returned' OR LOWER(TRIM(COALESCE(p.status, ''))) = 'returned' OR EXISTS (SELECT 1 FROM purchase_returns pr WHERE pr.purchase_id = p.id) THEN COALESCE(p.received_amount, 0) ELSE 0 END), 0)::numeric as returned_amount,
          COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(p.status, ''))) = 'cancelled' OR LOWER(TRIM(COALESCE(p.purchase_status, ''))) = 'cancelled' THEN 1 ELSE 0 END), 0)::int as cancelled_count,
          COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(p.status, ''))) = 'cancelled' OR LOWER(TRIM(COALESCE(p.purchase_status, ''))) = 'cancelled' THEN COALESCE(p.received_amount, 0) ELSE 0 END), 0)::numeric as cancelled_amount
        FROM purchases p
        WHERE p.staff_id = ${params.staffId}
          AND (
            (p.purchase_date IS NOT NULL AND p.purchase_date >= ${startStr}::timestamp AND p.purchase_date <= ${endStr}::timestamp)
            OR (p.purchase_date IS NULL AND p.created_at >= ${startStr}::timestamp AND p.created_at <= ${endStr}::timestamp)
          )
          AND (${effectiveDeviceId === 0} OR p.device_id = ${effectiveDeviceId})
      `,
      sql`
        SELECT
          COALESCE(NULLIF(TRIM(p.supplier), ''), 'Unknown Supplier') as supplier_name,
          COUNT(*)::int as order_count
        FROM purchases p
        WHERE p.staff_id = ${params.staffId}
          AND (
            (p.purchase_date IS NOT NULL AND p.purchase_date >= ${startStr}::timestamp AND p.purchase_date <= ${endStr}::timestamp)
            OR (p.purchase_date IS NULL AND p.created_at >= ${startStr}::timestamp AND p.created_at <= ${endStr}::timestamp)
          )
          AND (${effectiveDeviceId === 0} OR p.device_id = ${effectiveDeviceId})
          AND LOWER(TRIM(COALESCE(p.status, ''))) != 'cancelled'
        GROUP BY COALESCE(NULLIF(TRIM(p.supplier), ''), 'Unknown Supplier')
        ORDER BY order_count DESC, supplier_name ASC
      `,
    ])

    const currency = deviceRes[0]?.currency || "INR"
    const row = summaryRows[0] || {}

    return {
      success: true,
      data: {
        totalOrders: Number(row.total_orders || 0),
        totalAmount: Number(row.total_amount || 0),
        deliveredCount: Number(row.delivered_count || 0),
        returnedCount: Number(row.returned_count || 0),
        returnedAmount: Number(row.returned_amount || 0),
        cancelledCount: Number(row.cancelled_count || 0),
        cancelledAmount: Number(row.cancelled_amount || 0),
        currency,
        suppliers: supplierRows.map((r: any) => ({
          supplierName: String(r.supplier_name || "Unknown Supplier"),
          orderCount: Number(r.order_count || 0),
        })),
      },
    }
  } catch (error) {
    console.error("getPurchaseManagerModalMetrics error:", error)
    return {
      success: false,
      message: "Failed to load purchase manager metrics.",
      data: null,
    }
  }
}

export interface LogisticsModalMetrics {
  totalHandled: number
  deliveredCount: number
  shippedCount: number
  returnedCount: number
}

export async function getLogisticsModalMetrics(params: {
  staffId: number
  deviceId?: number
  startDate: string
  endDate: string
}): Promise<{
  success: boolean
  message?: string
  data: LogisticsModalMetrics | null
}> {
  try {
    const [actor, unlocked] = await Promise.all([
      getAdminActor(),
      isDashboardUnlockedSession(),
    ])
    if (!actor.isAuthorized) {
      return { success: false, message: "Unauthorized", data: null }
    }
    if (!unlocked) {
      return { success: false, message: "Dashboard is locked.", data: null }
    }

    const effectiveDeviceId =
      typeof params.deviceId === "number" && params.deviceId > 0
        ? params.deviceId
        : actor.deviceId || 0

    const startStr = `${params.startDate.slice(0, 10)} 00:00:00`
    const endStr = `${params.endDate.slice(0, 10)} 23:59:59`

    const rows = await sql`
      SELECT
        COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'delivered' THEN 1 ELSE 0 END), 0)::int as delivered_count,
        COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(s.delivery_status, ''))) IN ('shipped', 'shipping') THEN 1 ELSE 0 END), 0)::int as shipped_count,
        COALESCE(SUM(CASE WHEN LOWER(TRIM(COALESCE(s.delivery_status, ''))) = 'returned' THEN 1 ELSE 0 END), 0)::int as returned_count
      FROM sales s
      WHERE s.logistics_staff_id = ${params.staffId}
        AND (
          (s.sale_date IS NOT NULL AND s.sale_date >= ${startStr}::timestamp AND s.sale_date <= ${endStr}::timestamp)
          OR (s.sale_date IS NULL AND s.created_at >= ${startStr}::timestamp AND s.created_at <= ${endStr}::timestamp)
        )
        AND (${effectiveDeviceId === 0} OR s.device_id = ${effectiveDeviceId})
    `

    const row = rows[0] || {}
    const deliveredCount = Number(row.delivered_count || 0)
    const shippedCount = Number(row.shipped_count || 0)
    const returnedCount = Number(row.returned_count || 0)

    return {
      success: true,
      data: {
        totalHandled: deliveredCount + shippedCount + returnedCount,
        deliveredCount,
        shippedCount,
        returnedCount,
      },
    }
  } catch (error) {
    console.error("getLogisticsModalMetrics error:", error)
    return {
      success: false,
      message: "Failed to load logistics metrics.",
      data: null,
    }
  }
}
