"use server"

import { sql } from "@/lib/db"
import { revalidatePath, unstable_noStore as noStore } from "next/cache"
import { getStaffSession } from "@/lib/staff-session"
import { emitNotificationToDevice } from "@/lib/socket-server"
import type { NotificationItem } from "@/app/actions/notification-actions"

export interface BreakInterval {
  start: string
  end: string | null
  minutes: number
}

export interface AttendanceRequest {
  id: number
  company_id: number | null
  device_id: number
  staff_id: number
  date: string
  request_type: "check_in" | "check_out"
  requested_time: string
  status: "pending" | "approved" | "rejected"
  approved_time: string | null
  reviewed_by_admin_id: number | null
  reviewed_at: string | null
  created_at: string
  staff_name?: string
  staff_role?: string
}

function getISTDateString(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date)
}

function formatISTTime(date: Date = new Date()): string {
  return date.toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).toUpperCase()
}

async function sendAttendanceNotification(params: {
  deviceId: number
  companyId: number | null
  staffId: number
  staffName: string
  requestType: "check_in" | "check_out"
  requestedTime: Date
}) {
  try {
    const label = params.requestType === "check_in" ? "Check-In" : "Check-Out"
    const timeStr = formatISTTime(params.requestedTime)
    const title = `Attendance ${label} Request`
    const message = `${params.staffName} requested ${label} at ${timeStr} IST`
    const dataPayload = {
      targetRole: "admin",
      requestType: params.requestType,
      staffId: params.staffId,
    }

    const inserted = await sql`
      INSERT INTO notifications (
        device_id, company_id, type, title, message, internal_note, data, status, created_at, created_by_staff_id, created_by_staff_name
      ) VALUES (
        ${params.deviceId},
        ${params.companyId},
        'attendance_request',
        ${title},
        ${message},
        ${null},
        ${JSON.stringify(dataPayload)},
        'unchecked',
        NOW(),
        ${params.staffId},
        ${params.staffName}
      )
      RETURNING *
    `

    if (inserted.length > 0) {
      const row = inserted[0]
      const notification: NotificationItem = {
        id: row.id,
        device_id: row.device_id,
        company_id: row.company_id,
        type: row.type,
        title: row.title,
        message: row.message,
        internal_note: row.internal_note,
        data: dataPayload,
        status: row.status,
        created_at: new Date(row.created_at).toISOString(),
        read_at: null,
        created_by_staff_id: row.created_by_staff_id,
        created_by_staff_name: row.created_by_staff_name,
      }
      emitNotificationToDevice(params.deviceId, notification)
    }
  } catch (err) {
    console.error("Failed to send attendance notification:", err)
  }
}

export interface AttendanceRecord {
  id: number
  company_id: number | null
  device_id: number
  staff_id: number
  date: Date | string
  check_in: Date | string | null
  check_out: Date | string | null
  working_minutes: number
  break_minutes?: number
  breaks?: BreakInterval[]
  late_minutes: number
  early_exit_minutes: number
  overtime_minutes: number
  status: string
  remarks: string | null
  shift_id: number | null
  staff_name?: string
  staff_phone?: string
  staff_role?: string
  branch_name?: string
}

export async function checkIn(staffId: number, deviceId: number, companyId: number | null) {
  try {
    // Check if attendance already exists for today
    const existing = await sql`
      SELECT id, check_in FROM staff_attendance
      WHERE staff_id = ${staffId} AND date = CURRENT_DATE
    `

    if (existing.length > 0) {
      return { success: true, message: "Already checked in today" }
    }

    await sql`
      INSERT INTO staff_attendance (
        company_id, device_id, staff_id, date, check_in, status
      ) VALUES (
        ${companyId}, ${deviceId}, ${staffId}, CURRENT_DATE, CURRENT_TIMESTAMP, 'Present'
      )
    `

    return { success: true, message: "Checked in successfully" }
  } catch (error) {
    console.error("Check-in error:", error)
    return { success: false, message: "Failed to check in" }
  }
}

export async function checkOut(staffId: number, deviceId: number) {
  try {
    const existing = await sql`
      SELECT id, check_in, check_out FROM staff_attendance
      WHERE staff_id = ${staffId} AND date = CURRENT_DATE
    `

    if (existing.length === 0) {
      return { success: false, message: "No check-in record found for today" }
    }

    const attendance = existing[0]

    // If already checked out and we want to just return, uncomment below.
    // However, it's safer to always update check_out time on logout
    // if (attendance.check_out) return { success: true, message: "Already checked out" }

    if (!attendance.check_in) {
      return { success: false, message: "Cannot checkout without check-in time" }
    }

    // Calculate working minutes
    const checkInTime = new Date(attendance.check_in).getTime()
    const checkOutTime = Date.now()
    const workingMinutes = Math.floor((checkOutTime - checkInTime) / (1000 * 60))

    // Note: Future Shift Management will calculate late_minutes, early_exit_minutes, and overtime_minutes here

    await sql`
      UPDATE staff_attendance
      SET 
        check_out = CURRENT_TIMESTAMP,
        working_minutes = ${workingMinutes},
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ${attendance.id}
    `

    return { success: true, message: "Checked out successfully" }
  } catch (error) {
    console.error("Check-out error:", error)
    return { success: false, message: "Failed to check out" }
  }
}

export async function getFilteredAttendance(
  deviceId: number,
  filters: {
    startDate: string
    endDate: string
    staffId?: string
    status?: string
    role?: string
  }
) {
  try {
    noStore() // Fix Issue 2: Ensure fresh data on every request, bypassing Next.js server action caching
    
    // Unified query prioritizing Staff table as base, LEFT JOINing attendance to ensure staff are never hidden
    let attendance = await sql`
      SELECT 
        s.id as staff_id, 
        COALESCE(a.company_id, s.company_id) as company_id, 
        s.device_id, 
        a.id, 
        COALESCE(a.date::text, ${filters.startDate}::text) as date,
        to_char(a.check_in, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as check_in,
        to_char(a.check_out, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as check_out,
        a.working_minutes, COALESCE(a.break_minutes, 0) as break_minutes, a.breaks, a.late_minutes, 
        a.early_exit_minutes, a.overtime_minutes, a.status, a.remarks, a.shift_id,
        s.name as staff_name,
        s.phone as staff_phone,
        s.role as staff_role,
        dev.name as branch_name
      FROM staff s
      LEFT JOIN devices dev ON s.device_id = dev.id
      LEFT JOIN staff_attendance a 
        ON s.id = a.staff_id 
        AND a.date >= ${filters.startDate}::date 
        AND a.date <= ${filters.endDate}::date
      WHERE s.device_id = ${deviceId} 
        AND s.is_active = true
        AND COALESCE(s.user_type, 'staff') = 'staff'
        AND s.role IN ('staff', 'admin', 'purchase_manager', 'logistics', 'media_manager', 'analytics')
      ORDER BY s.name ASC, a.date DESC
    `

    // Apply staffId and role filters in memory
    if (filters.staffId && filters.staffId.toLowerCase() !== "all") {
      attendance = attendance.filter((a: any) => String(a.staff_id) === String(filters.staffId))
    }

    if (filters.role && filters.role.toLowerCase() !== "all") {
      attendance = attendance.filter((a: any) => String(a.staff_role || "").toLowerCase() === filters.role!.toLowerCase())
    }

    // Calculate baseline summary statistics using distinct staff members before filtering by status
    const distinctStaffIds = new Set(attendance.map((a: any) => a.staff_id))
    const totalStaffCount = distinctStaffIds.size
    const isSingleDay = filters.startDate === filters.endDate

    const presentCount = isSingleDay
      ? attendance.filter((a: any) => a.status === 'Present' || (a.check_in && !a.status)).length
      : new Set(attendance.filter((a: any) => a.status === 'Present' || (a.check_in && !a.status)).map((a: any) => a.staff_id)).size

    const notCheckedInCount = isSingleDay
      ? attendance.filter((a: any) => !a.check_in && !a.status).length
      : Math.max(0, totalStaffCount - presentCount)

    const absentCount = isSingleDay
      ? attendance.filter((a: any) => a.status === 'Absent').length
      : new Set(attendance.filter((a: any) => a.status === 'Absent').map((a: any) => a.staff_id)).size

    const leaveCount = isSingleDay
      ? attendance.filter((a: any) => a.status === 'Leave').length
      : new Set(attendance.filter((a: any) => a.status === 'Leave').map((a: any) => a.staff_id)).size

    const lateCount = isSingleDay
      ? attendance.filter((a: any) => a.late_minutes > 0 || a.status === 'Late').length
      : new Set(attendance.filter((a: any) => a.late_minutes > 0 || a.status === 'Late').map((a: any) => a.staff_id)).size

    const summary = {
      total: totalStaffCount,
      present: presentCount,
      notCheckedIn: notCheckedInCount,
      absent: absentCount,
      leave: leaveCount,
      late: lateCount,
      totalRecords: attendance.length,
    }

    // Apply status filter to table records without mutating summary totals
    let displayedRecords = attendance
    if (filters.status && filters.status !== "All") {
      displayedRecords = attendance.filter((a: any) => {
        const currentStatus = a.status || (a.check_in ? 'Present' : 'Absent')
        return currentStatus === filters.status
      })
    }

    return { success: true, data: displayedRecords as AttendanceRecord[], summary }
  } catch (error) {
    console.error("Fetch attendance error:", error)
    return { success: false, message: "Failed to fetch attendance records" }
  }
}

export async function updateAttendanceStatus(
  id: number,
  staffId: number,
  deviceId: number,
  companyId: number | null,
  date: string,
  updateData: {
    check_in?: string | null
    check_out?: string | null
    break_minutes?: number
    status?: string
    remarks?: string
  }
) {
  try {
    const breakMins = Math.max(0, Number(updateData.break_minutes) || 0)

    // If id exists, update
    if (id) {
      let workingMinutes = 0

      // Calculate working minutes if check_in and check_out are provided
      if (updateData.check_in && updateData.check_out) {
        const checkInTime = new Date(updateData.check_in).getTime()
        const checkOutTime = new Date(updateData.check_out).getTime()
        const totalMinutes = Math.floor((checkOutTime - checkInTime) / (1000 * 60))
        workingMinutes = Math.max(0, totalMinutes - breakMins)
      }

      await sql`
        UPDATE staff_attendance
        SET 
          check_in = CASE WHEN ${updateData.check_in !== undefined} THEN NULLIF(${updateData.check_in || ''}, '')::timestamptz AT TIME ZONE 'Asia/Kolkata' ELSE check_in END,
          check_out = CASE WHEN ${updateData.check_out !== undefined} THEN NULLIF(${updateData.check_out || ''}, '')::timestamptz AT TIME ZONE 'Asia/Kolkata' ELSE check_out END,
          break_minutes = CASE WHEN ${updateData.break_minutes !== undefined} THEN ${breakMins} ELSE break_minutes END,
          status = CASE WHEN ${updateData.status !== undefined} THEN ${updateData.status ?? null} ELSE status END,
          remarks = CASE WHEN ${updateData.remarks !== undefined} THEN ${updateData.remarks ?? null} ELSE remarks END,
          working_minutes = ${workingMinutes},
          marked_by_admin_id = ${deviceId},
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ${id}
      `
    } else {
      // Manual entry where no record exists yet
      let workingMinutes = 0
      if (updateData.check_in && updateData.check_out) {
        const checkInTime = new Date(updateData.check_in).getTime()
        const checkOutTime = new Date(updateData.check_out).getTime()
        const totalMinutes = Math.floor((checkOutTime - checkInTime) / (1000 * 60))
        workingMinutes = Math.max(0, totalMinutes - breakMins)
      }

      await sql`
        INSERT INTO staff_attendance (
          company_id, device_id, staff_id, date, check_in, check_out, working_minutes, break_minutes, status, remarks, marked_by_admin_id
        ) VALUES (
          ${companyId}, ${deviceId}, ${staffId}, ${date}, 
          NULLIF(${updateData.check_in || ''}, '')::timestamptz AT TIME ZONE 'Asia/Kolkata',
          NULLIF(${updateData.check_out || ''}, '')::timestamptz AT TIME ZONE 'Asia/Kolkata', 
          ${workingMinutes}, ${breakMins}, ${updateData.status || 'Present'}, ${updateData.remarks || null}, ${deviceId}
        )
      `
    }

    revalidatePath("/dashboard")
    return { success: true, message: "Attendance updated successfully" }
  } catch (error) {
    console.error("Update attendance error:", error)
    return { success: false, message: "Failed to update attendance" }
  }
}

export async function getStaffAttendanceHistory(staffId: number, startDate: string, endDate: string) {
  try {
    noStore()
    const attendance = await sql`
      SELECT
        id, company_id, device_id, staff_id, date,
        to_char(check_in, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as check_in,
        to_char(check_out, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as check_out,
        working_minutes, COALESCE(break_minutes, 0) as break_minutes, breaks,
        late_minutes, early_exit_minutes, overtime_minutes, status, remarks, shift_id
      FROM staff_attendance
      WHERE staff_id = ${staffId} 
      AND date >= ${startDate}::date AND date <= ${endDate}::date
      ORDER BY date DESC
    `
    return { success: true, data: attendance as AttendanceRecord[] }
  } catch (error) {
    console.error("Fetch staff attendance history error:", error)
    return { success: false, message: "Failed to fetch attendance history" }
  }
}

export async function getMyAttendance(month: number, year: number) {
  try {
    noStore()
    const session = await getStaffSession()
    if (!session) return { success: false, message: "Unauthorized" }

    const startDate = `${year}-${String(month).padStart(2, '0')}-01`
    const endDate = `${year}-${String(month).padStart(2, '0')}-31`

    const history = await sql`
      SELECT
        id, company_id, device_id, staff_id, date,
        to_char(check_in, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as check_in,
        to_char(check_out, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as check_out,
        working_minutes, COALESCE(break_minutes, 0) as break_minutes, breaks,
        late_minutes, early_exit_minutes, overtime_minutes, status, remarks, shift_id
      FROM staff_attendance
      WHERE staff_id = ${session.staffId} 
      AND date >= ${startDate} AND date <= ${endDate}
      ORDER BY date DESC
    `

    const normalizedHistory = history.map((r: any) => ({
      ...r,
      breaks: typeof r.breaks === "string" ? JSON.parse(r.breaks) : (Array.isArray(r.breaks) ? r.breaks : []),
    }))

    const todayStr = getISTDateString()
    const todayRecord = normalizedHistory.find((r: any) => {
      const d = typeof r.date === 'string' ? r.date.split("T")[0] : getISTDateString(new Date(r.date))
      return d === todayStr
    })

    let pendingRequests: AttendanceRequest[] = []
    try {
      const reqs = await sql`
        SELECT * FROM attendance_requests
        WHERE staff_id = ${session.staffId}
          AND date = ${todayStr}::date
          AND status = 'pending'
        ORDER BY created_at DESC
      `
      pendingRequests = reqs as AttendanceRequest[]
    } catch (_) {}

    return {
      success: true,
      data: normalizedHistory as AttendanceRecord[],
      today: todayRecord as AttendanceRecord,
      pendingRequests,
    }
  } catch (error) {
    console.error("Fetch my attendance error:", error)
    return { success: false, message: "Failed to fetch attendance" }
  }
}

export async function saveAttendanceNote(dateStr: string, remarks: string) {
  try {
    const session = await getStaffSession()
    if (!session) return { success: false, message: "Unauthorized" }

    const existing = await sql`
      SELECT id FROM staff_attendance
      WHERE staff_id = ${session.staffId} AND date = ${dateStr}::date
    `

    if (existing.length > 0) {
      await sql`
        UPDATE staff_attendance
        SET remarks = ${remarks}, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${existing[0].id}
      `
    } else {
      await sql`
        INSERT INTO staff_attendance (
          company_id, device_id, staff_id, date, remarks, status
        ) VALUES (
          ${session.companyId || null}, ${session.deviceId}, ${session.staffId}, ${dateStr}::date, ${remarks}, 'Note'
        )
      `
    }

    revalidatePath("/dashboard")
    return { success: true, message: "Note saved successfully" }
  } catch (error: any) {
    console.error("Save attendance note error:", error)
    return { success: false, message: error.message || "Failed to save note" }
  }
}

export async function requestCheckIn() {
  try {
    const session = await getStaffSession()
    if (!session) return { success: false, message: "Unauthorized" }

    const todayStr = getISTDateString()
    const now = new Date()

    const existing = await sql`
      SELECT id, check_in, status FROM staff_attendance
      WHERE staff_id = ${session.staffId} AND date = ${todayStr}::date
    `
    if (existing.length > 0 && existing[0].status === 'Leave') {
      return { success: false, message: "You are on approved leave today" }
    }
    if (existing.length > 0 && existing[0].check_in) {
      return { success: false, message: "Already checked in today" }
    }

    const pending = await sql`
      SELECT id FROM attendance_requests
      WHERE staff_id = ${session.staffId} AND date = ${todayStr}::date
        AND request_type = 'check_in' AND status = 'pending'
    `
    if (pending.length > 0) {
      return { success: false, message: "Check-in request is already pending approval" }
    }

    await sql`
      INSERT INTO attendance_requests (
        company_id, device_id, staff_id, date, request_type, requested_time, status
      ) VALUES (
        ${session.companyId || null}, ${session.deviceId}, ${session.staffId},
        ${todayStr}::date, 'check_in', ${now.toISOString()}, 'pending'
      )
    `

    let staffName = String(session.name || "")
    if (!staffName) {
      const staffRows = await sql`SELECT name FROM staff WHERE id = ${session.staffId} LIMIT 1`
      staffName = staffRows[0]?.name || "Staff"
    }

    await sendAttendanceNotification({
      deviceId: session.deviceId,
      companyId: session.companyId || null,
      staffId: session.staffId,
      staffName,
      requestType: "check_in",
      requestedTime: now,
    })

    revalidatePath("/dashboard")
    return { success: true, message: "Check-in request sent for admin approval" }
  } catch (error: any) {
    console.error("Request check-in error:", error)
    return { success: false, message: error?.message || "Failed to request check-in" }
  }
}

export async function takeBreak() {
  try {
    const session = await getStaffSession()
    if (!session) return { success: false, message: "Unauthorized" }

    const todayStr = getISTDateString()
    const now = new Date().toISOString()

    const existing = await sql`
      SELECT id, check_in, check_out, breaks FROM staff_attendance
      WHERE staff_id = ${session.staffId} AND date = ${todayStr}::date
    `
    if (existing.length === 0 || !existing[0].check_in) {
      return { success: false, message: "Please check in first" }
    }
    if (existing[0].check_out) {
      return { success: false, message: "Already checked out today" }
    }

    const rawBreaks = existing[0].breaks
    const breaks: BreakInterval[] = typeof rawBreaks === "string" ? JSON.parse(rawBreaks) : (Array.isArray(rawBreaks) ? rawBreaks : [])
    if (breaks.length > 0 && breaks[breaks.length - 1].end === null) {
      return { success: false, message: "You are already on a break" }
    }

    breaks.push({ start: now, end: null, minutes: 0 })

    await sql`
      UPDATE staff_attendance
      SET breaks = ${JSON.stringify(breaks)}::jsonb, updated_at = CURRENT_TIMESTAMP
      WHERE id = ${existing[0].id}
    `

    revalidatePath("/dashboard")
    return { success: true, message: "Break started" }
  } catch (error: any) {
    console.error("Take break error:", error)
    return { success: false, message: error?.message || "Failed to start break" }
  }
}

export async function resumeWork() {
  try {
    const session = await getStaffSession()
    if (!session) return { success: false, message: "Unauthorized" }

    const todayStr = getISTDateString()
    const now = new Date()

    const existing = await sql`
      SELECT id, breaks FROM staff_attendance
      WHERE staff_id = ${session.staffId} AND date = ${todayStr}::date
    `
    if (existing.length === 0) {
      return { success: false, message: "No attendance record found for today" }
    }

    const rawBreaks = existing[0].breaks
    const breaks: BreakInterval[] = typeof rawBreaks === "string" ? JSON.parse(rawBreaks) : (Array.isArray(rawBreaks) ? rawBreaks : [])
    const lastBreak = breaks[breaks.length - 1]
    if (!lastBreak || lastBreak.end !== null) {
      return { success: false, message: "No active break to resume from" }
    }

    const startMs = new Date(lastBreak.start).getTime()
    const mins = Math.max(0, Math.floor((now.getTime() - startMs) / (1000 * 60)))
    lastBreak.end = now.toISOString()
    lastBreak.minutes = mins

    const totalBreakMinutes = breaks.reduce((sum, b) => sum + (Number(b.minutes) || 0), 0)

    await sql`
      UPDATE staff_attendance
      SET
        breaks = ${JSON.stringify(breaks)}::jsonb,
        break_minutes = ${totalBreakMinutes},
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ${existing[0].id}
    `

    revalidatePath("/dashboard")
    return { success: true, message: "Work resumed" }
  } catch (error: any) {
    console.error("Resume work error:", error)
    return { success: false, message: error?.message || "Failed to resume work" }
  }
}

export async function requestCheckOut() {
  try {
    const session = await getStaffSession()
    if (!session) return { success: false, message: "Unauthorized" }

    const todayStr = getISTDateString()
    const now = new Date()

    const existing = await sql`
      SELECT id, check_in, check_out, breaks FROM staff_attendance
      WHERE staff_id = ${session.staffId} AND date = ${todayStr}::date
    `
    if (existing.length === 0 || !existing[0].check_in) {
      return { success: false, message: "Please check in first" }
    }
    if (existing[0].check_out) {
      return { success: false, message: "Already checked out today" }
    }

    const pending = await sql`
      SELECT id FROM attendance_requests
      WHERE staff_id = ${session.staffId} AND date = ${todayStr}::date
        AND request_type = 'check_out' AND status = 'pending'
    `
    if (pending.length > 0) {
      return { success: false, message: "Check-out request is already pending approval" }
    }

    // If a break is currently open, close it automatically
    const rawBreaks = existing[0].breaks
    const breaks: BreakInterval[] = typeof rawBreaks === "string" ? JSON.parse(rawBreaks) : (Array.isArray(rawBreaks) ? rawBreaks : [])
    if (breaks.length > 0 && breaks[breaks.length - 1].end === null) {
      const lastBreak = breaks[breaks.length - 1]
      const mins = Math.max(0, Math.floor((now.getTime() - new Date(lastBreak.start).getTime()) / (1000 * 60)))
      lastBreak.end = now.toISOString()
      lastBreak.minutes = mins
      const totalBreakMinutes = breaks.reduce((sum, b) => sum + (Number(b.minutes) || 0), 0)

      await sql`
        UPDATE staff_attendance
        SET
          breaks = ${JSON.stringify(breaks)}::jsonb,
          break_minutes = ${totalBreakMinutes},
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ${existing[0].id}
      `
    }

    await sql`
      INSERT INTO attendance_requests (
        company_id, device_id, staff_id, date, request_type, requested_time, status
      ) VALUES (
        ${session.companyId || null}, ${session.deviceId}, ${session.staffId},
        ${todayStr}::date, 'check_out', ${now.toISOString()}, 'pending'
      )
    `

    let staffName = String(session.name || "")
    if (!staffName) {
      const staffRows = await sql`SELECT name FROM staff WHERE id = ${session.staffId} LIMIT 1`
      staffName = staffRows[0]?.name || "Staff"
    }

    await sendAttendanceNotification({
      deviceId: session.deviceId,
      companyId: session.companyId || null,
      staffId: session.staffId,
      staffName,
      requestType: "check_out",
      requestedTime: now,
    })

    revalidatePath("/dashboard")
    return { success: true, message: "Check-out request sent for admin approval" }
  } catch (error: any) {
    console.error("Request check-out error:", error)
    return { success: false, message: error?.message || "Failed to request check-out" }
  }
}

export async function getPendingAttendanceRequests(deviceId: number) {
  try {
    noStore()
    const rows = await sql`
      SELECT
        r.*,
        s.name as staff_name,
        s.role as staff_role
      FROM attendance_requests r
      JOIN staff s ON r.staff_id = s.id
      WHERE r.device_id = ${deviceId}
        AND r.status = 'pending'
      ORDER BY r.created_at DESC
    `
    return { success: true, data: rows as AttendanceRequest[] }
  } catch (error: any) {
    console.error("Fetch pending attendance requests error:", error)
    return { success: false, data: [] as AttendanceRequest[], message: error?.message || "Failed to fetch requests" }
  }
}

export async function approveAttendanceRequest(requestId: number, adminDeviceId: number, editedTime?: string) {
  try {
    const reqs = await sql`
      SELECT * FROM attendance_requests WHERE id = ${requestId} AND status = 'pending'
    `
    if (reqs.length === 0) {
      return { success: false, message: "Request not found or already processed" }
    }

    const req = reqs[0]
    const finalTime = editedTime ? new Date(editedTime).toISOString() : new Date(req.requested_time).toISOString()

    await sql`
      UPDATE attendance_requests
      SET
        status = 'approved',
        approved_time = ${finalTime},
        reviewed_by_admin_id = ${adminDeviceId},
        reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ${requestId}
    `

    const dateStr = typeof req.date === "string" ? req.date.split("T")[0] : getISTDateString(new Date(req.date))
    const existing = await sql`
      SELECT id,
        to_char(check_in, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as check_in,
        to_char(check_out, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as check_out,
        COALESCE(break_minutes, 0) as break_minutes
      FROM staff_attendance
      WHERE staff_id = ${req.staff_id} AND date = ${dateStr}::date
    `

    if (req.request_type === "check_in") {
      if (existing.length > 0) {
        const rec = existing[0]
        let workingMinutes = 0
        if (rec.check_out) {
          const totalMins = Math.floor((new Date(rec.check_out).getTime() - new Date(finalTime).getTime()) / (1000 * 60))
          workingMinutes = Math.max(0, totalMins - (Number(rec.break_minutes) || 0))
        }
        await sql`
          UPDATE staff_attendance
          SET check_in = ${finalTime}::timestamptz AT TIME ZONE 'Asia/Kolkata', status = 'Present', working_minutes = ${workingMinutes},
              marked_by_admin_id = ${adminDeviceId}, updated_at = CURRENT_TIMESTAMP
          WHERE id = ${rec.id}
        `
      } else {
        await sql`
          INSERT INTO staff_attendance (
            company_id, device_id, staff_id, date, check_in, status, break_minutes, working_minutes, marked_by_admin_id
          ) VALUES (
            ${req.company_id || null}, ${req.device_id}, ${req.staff_id}, ${dateStr}::date,
            ${finalTime}::timestamptz AT TIME ZONE 'Asia/Kolkata', 'Present', 0, 0, ${adminDeviceId}
          )
        `
      }
    } else if (req.request_type === "check_out") {
      if (existing.length > 0) {
        const rec = existing[0]
        let workingMinutes = 0
        if (rec.check_in) {
          const totalMins = Math.floor((new Date(finalTime).getTime() - new Date(rec.check_in).getTime()) / (1000 * 60))
          workingMinutes = Math.max(0, totalMins - (Number(rec.break_minutes) || 0))
        }
        await sql`
          UPDATE staff_attendance
          SET check_out = ${finalTime}::timestamptz AT TIME ZONE 'Asia/Kolkata', working_minutes = ${workingMinutes},
              marked_by_admin_id = ${adminDeviceId}, updated_at = CURRENT_TIMESTAMP
          WHERE id = ${rec.id}
        `
      } else {
        await sql`
          INSERT INTO staff_attendance (
            company_id, device_id, staff_id, date, check_out, status, break_minutes, working_minutes, marked_by_admin_id
          ) VALUES (
            ${req.company_id || null}, ${req.device_id}, ${req.staff_id}, ${dateStr}::date,
            ${finalTime}::timestamptz AT TIME ZONE 'Asia/Kolkata', 'Present', 0, 0, ${adminDeviceId}
          )
        `
      }
    }

    revalidatePath("/dashboard")
    return { success: true, message: "Request approved" }
  } catch (error: any) {
    console.error("Approve attendance request error:", error)
    return { success: false, message: error?.message || "Failed to approve request" }
  }
}

export interface LeaveRequestItem {
  id: number
  staff_id: number
  device_id: number
  staff_name: string
  staff_role: string
  leave_type: string | null
  start_date: string
  end_date: string
  reason: string
  status: string
  created_at: string
}

export async function getPendingLeaveRequests(deviceId: number) {
  try {
    noStore()
    const rows = await sql`
      SELECT
        sr.id, sr.staff_id, sr.device_id,
        s.name as staff_name, s.role as staff_role,
        sr.leave_type, sr.start_date::text as start_date, sr.end_date::text as end_date,
        sr.reason, sr.status, sr.created_at::text as created_at
      FROM staff_requests sr
      JOIN staff s ON sr.staff_id = s.id
      WHERE sr.device_id = ${deviceId}
        AND sr.request_type = 'leave_request'
        AND sr.status = 'Pending'
        AND COALESCE(sr.is_direct, false) = false
      ORDER BY sr.created_at DESC
    `
    return { success: true, data: rows as LeaveRequestItem[] }
  } catch (error: any) {
    console.error("Fetch pending leave requests error:", error)
    return { success: false, data: [] as LeaveRequestItem[], message: error?.message || "Failed to fetch leave requests" }
  }
}

export async function rejectAttendanceRequest(requestId: number, adminDeviceId: number) {
  try {
    await sql`
      UPDATE attendance_requests
      SET
        status = 'rejected',
        reviewed_by_admin_id = ${adminDeviceId},
        reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ${requestId} AND status = 'pending'
    `
    revalidatePath("/dashboard")
    return { success: true, message: "Request rejected" }
  } catch (error: any) {
    console.error("Reject attendance request error:", error)
    return { success: false, message: error?.message || "Failed to reject request" }
  }
}
