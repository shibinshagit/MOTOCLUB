"use server"

import { sql } from "@/lib/db"
import { revalidatePath, unstable_noStore as noStore } from "next/cache"
import {
  DEFAULT_STAFF_VALUE_RESTRICTIONS,
  parseStringArray,
  type StaffPageId,
  type StaffValueRestriction,
} from "@/lib/staff-restrictions"
import { clearStaffSessionCookie, setStaffSessionCookie, getStaffSession } from "@/lib/staff-session"

async function generatePasswordHash(password: string): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(password)
  const hashBuffer = await crypto.subtle.digest("SHA-256", data)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("")
}

function normalizeUserType(userType?: string): "staff" | "external" | "tester" {
  if (userType === "external") return "external"
  if (userType === "tester") return "tester"
  return "staff"
}

function normalizeStaffRole(role?: string): "admin" | "staff" | "partner" | "purchase_manager" | "logistics" | "media_manager" | "viewer" | "analytics" {
  if (role === "admin") return "admin"
  if (role === "partner") return "partner"
  if (role === "purchase_manager") return "purchase_manager"
  if (role === "logistics") return "logistics"
  if (role === "media_manager") return "media_manager"
  if (role === "viewer") return "viewer"
  if (role === "analytics") return "analytics"
  return "staff"
}

function normalizeRestrictedPages(pages?: StaffPageId[]): StaffPageId[] {
  return parseStringArray<StaffPageId>(pages)
}

function normalizeRestrictedValues(
  role: "admin" | "staff" | "partner" | "purchase_manager" | "logistics" | "media_manager" | "viewer" | "analytics",
  values?: StaffValueRestriction[],
): StaffValueRestriction[] {
  if (role === "admin" || role === "partner" || role === "purchase_manager" || role === "logistics" || role === "media_manager" || role === "viewer" || role === "analytics") return []
  const parsed = parseStringArray<StaffValueRestriction>(values)
  return parsed.length > 0 ? parsed : [...DEFAULT_STAFF_VALUE_RESTRICTIONS]
}

function normalizeRestrictedValuesForUpdate(
  role: "admin" | "staff" | "partner" | "purchase_manager" | "logistics" | "media_manager" | "viewer" | "analytics",
  values?: StaffValueRestriction[],
): StaffValueRestriction[] {
  if (role === "admin" || role === "partner" || role === "purchase_manager" || role === "logistics" || role === "media_manager" || role === "viewer" || role === "analytics") return []
  return parseStringArray<StaffValueRestriction>(values)
}

// Schema is managed by `npm run migrate`
export async function getDeviceStaff(deviceId: number) {
  try {
    const staff = await sql`
      SELECT s.*,
             COALESCE(
               (SELECT SUM(total_amount) FROM sales WHERE staff_id = s.id AND status != 'Cancelled'),
               0
             ) as total_sales_amount,
             COALESCE(
               (SELECT COUNT(*) FROM sales WHERE staff_id = s.id AND status != 'Cancelled'),
               0
             ) as total_orders_count
      FROM staff s
      WHERE s.device_id = ${deviceId}
      ORDER BY s.is_active DESC, s.name ASC
    `

    return { success: true, data: staff }
  } catch (error) {
    console.error("Error fetching staff:", error)
    return { success: false, message: "Failed to fetch staff", data: [] }
  }
}

// Get all active partners globally (across all devices)
export async function getAllActivePartners() {
  try {
    const partners = await sql`
      SELECT * FROM staff 
      WHERE role = 'partner' AND is_active = true
      ORDER BY name ASC
    `
    return { success: true, data: partners }
  } catch (error) {
    console.error("Error fetching partners:", error)
    return { success: false, message: "Failed to fetch partners", data: [] }
  }
}

// Get only active staff for a device
export async function getActiveStaff(deviceId: number) {
  try {


    const staff = await sql`
      SELECT * FROM staff 
      WHERE device_id = ${deviceId} AND is_active = true
      ORDER BY name ASC
    `

    return { success: true, data: staff }
  } catch (error) {
    console.error("Error fetching active staff:", error)
    return { success: false, message: "Failed to fetch active staff", data: [] }
  }
}

// Update staff member
export async function updateStaff(
  staffId: number,
  staffData: {
    name: string
    phone: string
    email?: string
    role?: "admin" | "staff" | "partner" | "purchase_manager" | "logistics" | "media_manager" | "viewer" | "analytics" | "viewer" | "analytics"
    restrictedPages?: StaffPageId[]
    restrictedValues?: StaffValueRestriction[]
    position: string
    salary: number
    salaryDate: string
    joinedOn: string
    age?: number
    idCardNumber?: string
    address?: string
    deviceId: number
    password?: string
    isActive?: boolean
    linkedPartnerId?: number | null
  },
) {
  try {
    // Validate required IDs
    if (!staffData.deviceId || staffData.deviceId === null || staffData.deviceId === undefined) {
      console.error("❌ Device ID is missing or null:", staffData.deviceId)
      return { success: false, message: "Device ID is required" }
    }

    if (!staffId || staffId === null || staffId === undefined) {
      console.error("❌ Staff ID is missing or null:", staffId)
      return { success: false, message: "Staff ID is required" }
    }



    // Check if staff member exists and belongs to the device
    const existingStaff = await sql`
      SELECT id, name FROM staff 
      WHERE id = ${staffId} AND device_id = ${staffData.deviceId}
      LIMIT 1
    `

    if (existingStaff.length === 0) {
      return { success: false, message: "Staff member not found or access denied" }
    }

    const newPasswordHash =
      staffData.password && staffData.password.trim().length > 0
        ? await generatePasswordHash(staffData.password.trim())
        : null

    const role = normalizeStaffRole(staffData.role)
    const userType = (staffData as { userType?: string }).userType !== undefined
      ? normalizeUserType((staffData as { userType?: string }).userType)
      : undefined
    const restrictedPages = normalizeRestrictedPages(staffData.restrictedPages)
    const restrictedValues = normalizeRestrictedValuesForUpdate(role, staffData.restrictedValues)
    const isActive = staffData.isActive !== false

    if (!isActive) {
      const activeCount = await sql`
        SELECT COUNT(*)::int AS count
        FROM staff
        WHERE device_id = ${staffData.deviceId}
          AND is_active = true
          AND id != ${staffId}
      `
      if (activeCount[0].count === 0) {
        return { success: false, message: "At least one staff member must remain active." }
      }
    }

    // Update the staff member
    const result = await sql`
      UPDATE staff SET
        name = ${staffData.name},
        phone = ${staffData.phone},
        email = ${staffData.email || null},
        role = ${role},
        restricted_pages = ${JSON.stringify(restrictedPages)}::jsonb,
        restricted_values = ${JSON.stringify(restrictedValues)}::jsonb,
        position = ${staffData.position},
        salary = ${staffData.salary},
        salary_date = ${staffData.salaryDate},
        joined_on = ${staffData.joinedOn},
        age = ${staffData.age || null},
        id_card_number = ${staffData.idCardNumber || null},
        address = ${staffData.address || null},
        is_active = ${isActive},
        staff_password_hash = COALESCE(${newPasswordHash}, staff_password_hash),
        linked_partner_id = ${staffData.linkedPartnerId || null},
        user_type = COALESCE(${userType ?? null}, user_type),
        staff_since = CASE
          WHEN ${userType ?? null} = 'staff' AND COALESCE(user_type, 'staff') != 'staff' THEN NOW()
          ELSE staff_since
        END,
        updated_at = NOW()
      WHERE id = ${staffId} AND device_id = ${staffData.deviceId}
      RETURNING *
    `

    if (result.length === 0) {
      return { success: false, message: "Failed to update staff member" }
    }

    console.log("✅ Staff member updated successfully:", result[0])
    revalidatePath("/dashboard")
    revalidatePath("/admin", "layout")

    return {
      success: true,
      data: result[0],
      message: `${result[0].name} updated successfully`,
    }
  } catch (error) {
    console.error("❌ Error updating staff:", error)
    return { success: false, message: `Failed to update staff member: ${error instanceof Error ? error.message : String(error)}` }
  }
}

// Activate staff (does not deactivate others — multiple staff can be active)
export async function activateStaff(staffId: number, deviceId: number) {
  try {
    // Enable selected staff without changing others (multi-active support)
    const result = await sql`
      UPDATE staff 
      SET is_active = true, updated_at = NOW()
      WHERE id = ${staffId} AND device_id = ${deviceId}
      RETURNING *
    `

    if (result.length === 0) {
      return { success: false, message: "Staff member not found" }
    }

    // Get all updated staff data to return
    const allStaff = await sql`
      SELECT * FROM staff 
      WHERE device_id = ${deviceId}
      ORDER BY is_active DESC, name ASC
    `

    revalidatePath("/dashboard")
    return {
      success: true,
      data: result[0],
      allStaff: allStaff,
      message: `${result[0].name} is now active`,
    }
  } catch (error) {
    console.error("Error activating staff:", error)
    return { success: false, message: "Failed to activate staff member" }
  }
}

// Add a new staff member
export async function addStaff(staffData: {
  name: string
  phone: string
  email?: string
  role?: "admin" | "staff" | "partner" | "purchase_manager" | "logistics" | "media_manager" | "viewer" | "analytics"
  restrictedPages?: StaffPageId[]
  restrictedValues?: StaffValueRestriction[]
  position: string
  salary: number
  salaryDate: string
  joinedOn: string
  age?: number
  idCardNumber?: string
  address?: string
  deviceId: number
  userId?: number
  password: string
  isActive?: boolean
  linkedPartnerId?: number | null
  userType?: "staff" | "external" | "tester"
}) {
  try {
    // Validate required IDs
    if (!staffData.deviceId || staffData.deviceId === null || staffData.deviceId === undefined) {
      console.error("❌ Device ID is missing or null:", staffData.deviceId)
      return { success: false, message: "Device ID is required" }
    }

    if (!staffData.password || !staffData.password.trim()) {
      return { success: false, message: "Staff password is required" }
    }

    const createdBy = staffData.userId || staffData.deviceId
    const staffPasswordHash = await generatePasswordHash(staffData.password.trim())


    // New staff is active by default unless explicitly disabled
    const isActive = staffData.isActive !== false

    const role = normalizeStaffRole(staffData.role)
    const userType = normalizeUserType(staffData.userType)
    const restrictedPages = normalizeRestrictedPages(staffData.restrictedPages)
    const restrictedValues = normalizeRestrictedValues(role, staffData.restrictedValues)

    const result = await sql`
      INSERT INTO staff (
        name, phone, email, role, user_type, staff_since, restricted_pages, restricted_values, position, salary, salary_date, joined_on, 
        age, id_card_number, address, device_id, created_by, is_active, staff_password_hash, linked_partner_id
      ) VALUES (
        ${staffData.name},
        ${staffData.phone},
        ${staffData.email || null},
        ${role},
        ${userType},
        ${userType === "staff" ? new Date().toISOString() : null},
        ${JSON.stringify(restrictedPages)}::jsonb,
        ${JSON.stringify(restrictedValues)}::jsonb,
        ${staffData.position},
        ${staffData.salary},
        ${staffData.salaryDate},
        ${staffData.joinedOn},
        ${staffData.age || null},
        ${staffData.idCardNumber || null},
        ${staffData.address || null},
        ${staffData.deviceId},
        ${createdBy},
        ${isActive},
        ${staffPasswordHash},
        ${staffData.linkedPartnerId || null}
      ) RETURNING *
    `

    console.log("✅ Staff member created successfully:", result[0])
    revalidatePath("/dashboard")

    const message = "Staff member added and activated successfully"

    return { success: true, data: result[0], message }
  } catch (error) {
    console.error("❌ Error adding staff:", error)
    return { success: false, message: `Failed to add staff member: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export async function getStaffForAuthentication(deviceId: number) {
  try {
    const staff = await sql`
      SELECT id, name, position, role, is_active, restricted_pages, restricted_values
      FROM staff
      WHERE device_id = ${deviceId} AND is_active = true
      ORDER BY name ASC
    `

    return { success: true, data: staff }
  } catch (error) {
    console.error("Error fetching staff for authentication:", error)
    return { success: false, message: "Failed to fetch staff members", data: [] }
  }
}

export async function authenticateStaff(
  staffId: number,
  deviceId: number,
  password: string,
) {
  try {
    if (!password?.trim()) {
      return { success: false, message: "Staff password is required" }
    }

    const passwordHash = await generatePasswordHash(password.trim())
    const staffResult = await sql`
      SELECT *
      FROM staff
      WHERE id = ${staffId}
        AND device_id = ${deviceId}
        AND is_active = true
      LIMIT 1
    `

    if (staffResult.length === 0) {
      return { success: false, message: "Staff not found or inactive" }
    }

    const staff = staffResult[0]
    if (!staff.staff_password_hash || staff.staff_password_hash !== passwordHash) {
      return { success: false, message: "Invalid staff password" }
    }

    const activateResult = await activateStaff(staffId, deviceId)
    if (!activateResult.success) {
      return { success: false, message: activateResult.message || "Failed to activate staff session" }
    }

    const deviceResult = await sql`SELECT company_id FROM devices WHERE id = ${deviceId} LIMIT 1`
    const companyId = deviceResult.length > 0 ? deviceResult[0].company_id : null

    let restricted_pages: string[] = []
    let restricted_values: string[] = []
    try {
      restricted_pages = typeof staff.restricted_pages === 'string' 
        ? JSON.parse(staff.restricted_pages) : (staff.restricted_pages || [])
      restricted_values = typeof staff.restricted_values === 'string' 
        ? JSON.parse(staff.restricted_values) : (staff.restricted_values || [])
    } catch (e) {
      console.warn("Failed to parse staff restrictions during login", e)
    }

    await setStaffSessionCookie({
      staffId: staff.id,
      companyId: companyId,
      deviceId: deviceId,
      branchId: deviceId,
      phoneNumber: staff.phone || "",
      role: staff.role || "staff",
      permissions: {
        restricted_pages,
        restricted_values,
      },
    })

    return {
      success: true,
      message: "Staff authenticated successfully",
      data: activateResult.data,
      allStaff: activateResult.allStaff,
    }
  } catch (error) {
    console.error("Error authenticating staff:", error)
    return { success: false, message: "Failed to authenticate staff" }
  }
}

// Search staff
export async function searchStaff(deviceId: number, searchTerm: string) {
  try {
    const searchPattern = `%${searchTerm.toLowerCase()}%`

    const staff = await sql`
      SELECT * FROM staff 
      WHERE device_id = ${deviceId} 
        AND is_active = true
        AND (
          LOWER(name) LIKE ${searchPattern}
          OR LOWER(phone) LIKE ${searchPattern}
          OR LOWER(position) LIKE ${searchPattern}
        )
      ORDER BY name ASC
      LIMIT 20
    `

    return { success: true, data: staff }
  } catch (error) {
    console.error("Error searching staff:", error)
    return { success: false, message: "Failed to search staff", data: [] }
  }
}

// Get staff by ID
export async function getStaffById(staffId: number, deviceId: number) {
  try {
    const result = await sql`
      SELECT * FROM staff 
      WHERE id = ${staffId} AND device_id = ${deviceId}
    `

    if (result.length === 0) {
      return { success: false, message: "Staff member not found" }
    }

    return { success: true, data: result[0] }
  } catch (error) {
    console.error("Error fetching staff:", error)
    return { success: false, message: "Failed to fetch staff member" }
  }
}

// Delete staff member (soft delete)
export async function deleteStaff(staffId: number, deviceId: number) {
  try {
    // Check if this is the only staff member
    const staffCount = await sql`
      SELECT COUNT(*) as count FROM staff 
      WHERE device_id = ${deviceId}
    `

    if (staffCount[0].count <= 1) {
      return {
        success: false,
        message: "Cannot delete the only staff member.",
      }
    }

    // Check if this is the active staff
    const staffToDelete = await sql`
      SELECT is_active, name, linked_partner_id FROM staff 
      WHERE id = ${staffId} AND device_id = ${deviceId}
    `

    if (staffToDelete.length === 0) {
      return { success: false, message: "Staff member not found" }
    }

    const wasActive = staffToDelete[0].is_active

    // Delete linked master data item if exists
    if (staffToDelete[0].linked_partner_id) {
      await sql`
        DELETE FROM master_data 
        WHERE id = ${staffToDelete[0].linked_partner_id} AND device_id = ${deviceId}
      `
    }

    // Delete the staff member
    await sql`
      DELETE FROM staff 
      WHERE id = ${staffId} AND device_id = ${deviceId}
    `

    // If we deleted the active staff, activate the first remaining staff
    if (wasActive) {
      const remainingStaff = await sql`
        SELECT id FROM staff 
        WHERE device_id = ${deviceId}
        ORDER BY name ASC
        LIMIT 1
      `

      if (remainingStaff.length > 0) {
        await sql`
          UPDATE staff 
          SET is_active = true, updated_at = NOW()
          WHERE id = ${remainingStaff[0].id}
        `
      }
    }

    revalidatePath("/dashboard")
    return { success: true, message: "Staff member deleted successfully" }
  } catch (error) {
    console.error("Error deleting staff:", error)
    return { success: false, message: "Failed to delete staff member" }
  }
}

// Toggle staff active status (multiple staff can be active at once)
export async function updateStaffStatus(staffId: number, deviceId: number, isActive: boolean) {
  try {
    const existingStaff = await sql`
      SELECT id, is_active FROM staff
      WHERE id = ${staffId} AND device_id = ${deviceId}
      LIMIT 1
    `

    if (existingStaff.length === 0) {
      return { success: false, message: "Staff member not found" }
    }

    if (!isActive) {
      const activeCount = await sql`
        SELECT COUNT(*)::int AS count
        FROM staff
        WHERE device_id = ${deviceId}
          AND is_active = true
          AND id != ${staffId}
      `
      if (activeCount[0].count === 0) {
        return {
          success: false,
          message: "At least one staff member must remain active.",
        }
      }
    }

    const result = await sql`
      UPDATE staff
      SET is_active = ${isActive}, updated_at = NOW()
      WHERE id = ${staffId} AND device_id = ${deviceId}
      RETURNING *
    `

    const allStaff = await sql`
      SELECT * FROM staff
      WHERE device_id = ${deviceId}
      ORDER BY is_active DESC, name ASC
    `

    revalidatePath("/dashboard")

    return {
      success: true,
      data: result[0],
      allStaff,
      message: isActive ? "Staff member activated" : "Staff member deactivated",
    }
  } catch (error) {
    console.error("Error updating staff status:", error)
    return { success: false, message: "Failed to update staff status" }
  }
}

export async function restoreStaffSession(staffId: number, deviceId: number) {
  try {

    const staff = await sql`
      SELECT id, name, position, role, is_active, restricted_pages, restricted_values
      FROM staff
      WHERE id = ${staffId}
        AND device_id = ${deviceId}
      LIMIT 1
    `

    if (staff.length === 0) {
      return { success: false, message: "Staff member not found" }
    }

    if (!staff[0].is_active) {
      return { success: false, message: "Staff member is inactive" }
    }

    const staffRow = staff[0]

    const deviceResult = await sql`SELECT company_id FROM devices WHERE id = ${deviceId} LIMIT 1`
    const companyId = deviceResult.length > 0 ? deviceResult[0].company_id : null

    let restricted_pages: string[] = []
    let restricted_values: string[] = []
    try {
      restricted_pages = typeof staffRow.restricted_pages === 'string' 
        ? JSON.parse(staffRow.restricted_pages) : (staffRow.restricted_pages || [])
      restricted_values = typeof staffRow.restricted_values === 'string' 
        ? JSON.parse(staffRow.restricted_values) : (staffRow.restricted_values || [])
    } catch (e) {
      console.warn("Failed to parse staff restrictions during restore", e)
    }

    await setStaffSessionCookie({
      staffId: staffRow.id,
      companyId: companyId,
      deviceId: deviceId,
      branchId: deviceId,
      phoneNumber: staffRow.phone || "",
      role: staffRow.role || "staff",
      permissions: {
        restricted_pages,
        restricted_values,
      },
    })

    const allStaff = await sql`
      SELECT id, name, position, role, is_active, restricted_pages, restricted_values
      FROM staff
      WHERE device_id = ${deviceId} AND is_active = true
      ORDER BY name ASC
    `

    return {
      success: true,
      data: staff[0],
      allStaff,
    }
  } catch (error) {
    console.error("Error restoring staff session:", error)
    return { success: false, message: "Failed to restore staff session" }
  }
}

export async function clearStaffSession(deviceId?: number | null) {
  try {
    await clearStaffSessionCookie()
    return { success: true }
  } catch (error) {
    console.error("Error clearing staff session:", error)
    return { success: false, message: "Failed to clear staff session" }
  }
}


export async function getStaffDashboardStats(deviceId: number, fromDate?: string, toDate?: string) {
  noStore()
  try {
    const session = await getStaffSession()
    if (!session) {
      return { success: false, restricted: true, message: "Entry restricted", data: null }
    }

    // Calculate date boundaries
    // Default to this month if not provided
    const now = new Date()
    const effectiveFrom = fromDate || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
    
    // Calculate exclusive upper bound: day AFTER toDate at 00:00:00
    // This ensures the entire end date is included
    let effectiveToExclusive: string
    if (toDate) {
      const endDate = new Date(toDate + 'T12:00:00')
      endDate.setDate(endDate.getDate() + 1)
      effectiveToExclusive = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, '0')}-${String(endDate.getDate()).padStart(2, '0')}`
    } else {
      // Default: end of current month + 1 day
      const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0)
      lastDay.setDate(lastDay.getDate() + 1)
      effectiveToExclusive = `${lastDay.getFullYear()}-${String(lastDay.getMonth() + 1).padStart(2, '0')}-${String(lastDay.getDate()).padStart(2, '0')}`
    }

    const [
      salesSummaryResult,
      pendingCostsResult,
      staffNameResult
    ] = await Promise.all([
      // Consolidated: Total Orders & Total Sales in date range in a single scan
      sql`
        SELECT 
          COUNT(*)::int as total_orders,
          COALESCE(SUM(received_amount), 0)::numeric as total_sales
        FROM sales
        WHERE device_id = ${deviceId} AND staff_id = ${session.staffId}
          AND LOWER(TRIM(COALESCE(status, ''))) NOT IN ('cancelled', 'returned')
          AND LOWER(TRIM(COALESCE(payment_status, ''))) NOT IN ('cancelled', 'returned')
          AND LOWER(TRIM(COALESCE(delivery_status, ''))) NOT IN ('returned', 'failed')
          AND sale_date >= ${effectiveFrom}::date
          AND sale_date < ${effectiveToExclusive}::date
      `,

      // Pending Costs (filtered by date range where applicable)
      sql`
        SELECT 
          (SELECT COUNT(*) FROM purchases WHERE status != 'Paid' AND status != 'Cancelled' AND device_id = ${deviceId} AND staff_id = ${session.staffId}
            AND created_at >= ${effectiveFrom}::date
            AND created_at < ${effectiveToExclusive}::date)
          +
          (SELECT COUNT(*) FROM financial_transactions WHERE transaction_type = 'expense' AND status = 'Pending' AND device_id = ${deviceId} AND staff_id = ${session.staffId}
            AND created_at >= ${effectiveFrom}::date
            AND created_at < ${effectiveToExclusive}::date)
        as total
      `,

      // Staff Name
      sql`
        SELECT name FROM staff WHERE id = ${session.staffId} LIMIT 1
      `
    ]);

    const totalOrders = Number(salesSummaryResult[0]?.total_orders) || 0;
    const totalSales = Number(salesSummaryResult[0]?.total_sales) || 0;
    const periodSales = totalSales;
    const periodActivity = totalOrders;
    const pendingCosts = Number(pendingCostsResult[0]?.total) || 0;
    const staffName = staffNameResult[0]?.name || session.staffName || session.deviceName || "";

    return {
      success: true,
      data: {
        totalOrders,
        totalSaleAmount: totalSales,
        todaysSales: periodSales,
        todaysActivity: periodActivity,
        pendingCosts,
        staffName
      }
    };

  } catch (error: any) {
    console.error("getStaffDashboardStats Error:", error);
    return { success: false, message: error.message || "Failed to fetch dashboard stats", data: null };
  }
}

// Get active logistics staff phone for a device
export async function getDeviceLogisticPhone(deviceId: number): Promise<string | null> {
  try {
    if (!deviceId) return null
    const staff = await sql`
      SELECT phone FROM staff 
      WHERE device_id = ${deviceId} 
        AND is_active = true 
        AND LOWER(role) = 'logistics'
        AND phone IS NOT NULL
        AND TRIM(phone) != ''
      ORDER BY id ASC 
      LIMIT 1
    `
    if (staff && staff.length > 0 && staff[0].phone) {
      return String(staff[0].phone).trim()
    }
    return null
  } catch (error) {
    console.error("Error fetching device logistic phone:", error)
    return null
  }
}

// Batch get active logistics staff phones for multiple devices
export async function getDevicesLogisticPhones(deviceIds: number[]): Promise<Record<number, string>> {
  try {
    const validIds = Array.from(new Set(deviceIds.filter(id => typeof id === "number" && !isNaN(id) && id > 0)))
    if (validIds.length === 0) return {}
    const staff = await sql`
      SELECT device_id, phone FROM staff 
      WHERE device_id = ANY(${validIds}) 
        AND is_active = true 
        AND LOWER(role) = 'logistics'
        AND phone IS NOT NULL
        AND TRIM(phone) != ''
      ORDER BY id ASC
    `
    const map: Record<number, string> = {}
    for (const s of staff) {
      const dId = Number(s.device_id)
      if (dId && s.phone && !map[dId]) {
        map[dId] = String(s.phone).trim()
      }
    }
    return map
  } catch (error) {
    console.error("Error fetching device logistic phones:", error)
    return {}
  }
}

export async function verifyStaffActiveStatus(staffId: number, deviceId?: number | null) {
  try {
    if (!staffId) return { success: false, active: false, restricted: true, message: "Entry restricted" }
    const staff = deviceId
      ? await sql`SELECT is_active FROM staff WHERE id = ${staffId} AND device_id = ${deviceId} LIMIT 1`
      : await sql`SELECT is_active FROM staff WHERE id = ${staffId} LIMIT 1`
    if (staff.length === 0 || !staff[0].is_active) {
      try {
        await clearStaffSessionCookie()
      } catch {}
      return { success: false, active: false, restricted: true, message: "Entry restricted" }
    }
    return { success: true, active: true }
  } catch {
    return { success: true, active: true }
  }
}

