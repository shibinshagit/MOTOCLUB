"use server"

import { sql } from "@/lib/db"
import { getStaffSession } from "@/lib/staff-session"
import { revalidatePath } from "next/cache"
import { getDeviceProductStock, getDeviceVariantStock } from "@/lib/inventory-service"
import { getEcommerceProductUrl } from "@/lib/product-links"
import { parseToISTDbString, formatIST } from "@/lib/ist-date"

export async function logLeadActivity(tx: any, params: {
  lead_id: number;
  company_id: number | null;
  staff_id: number;
  activity_type: string;
  old_status?: string;
  new_status?: string;
  old_assigned_to?: number;
  new_assigned_to?: number | null;
  note?: string;
}) {
  await tx`
    INSERT INTO crm_lead_activities (
      lead_id, company_id, staff_id, activity_type, old_status, new_status, old_assigned_to, new_assigned_to, note
    ) VALUES (
      ${params.lead_id}, ${params.company_id}, ${params.staff_id}, ${params.activity_type}, 
      ${params.old_status || null}, ${params.new_status || null}, 
      ${params.old_assigned_to || null}, ${params.new_assigned_to || null}, 
      ${params.note || null}
    )
  `
}

export async function getLeads(params: {
  page: number;
  pageSize?: number;
  search?: string;
  status?: string;
  assigned_filter?: string; // 'all', 'mine', 'unassigned'
  follow_up_filter?: string; // 'all', 'today', 'upcoming', 'overdue'
  from?: string;
  to?: string;
}) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized", records: [], total: 0 }

  const companyId = session.companyId
  const deviceId = session.deviceId

  const pageSize = Math.max(1, Math.min(1000, Number(params.pageSize) || 25))
  const offset = (params.page - 1) * pageSize

  const searchObj = params.search ? `%${params.search}%` : null;

  const countResult = await sql`
    SELECT COUNT(l.id)
    FROM crm_leads l
    LEFT JOIN staff s ON l.assigned_to = s.id
    WHERE l.company_id = ${companyId} 
      AND (l.device_id IS NULL OR l.device_id = ${deviceId})
      AND (${searchObj}::text IS NULL OR (
        l.lead_number ILIKE ${searchObj} OR
        l.name ILIKE ${searchObj} OR
        l.phone ILIKE ${searchObj} OR
        l.email ILIKE ${searchObj} OR
        l.external_lead_id ILIKE ${searchObj} OR
        l.campaign ILIKE ${searchObj} OR
        l.source ILIKE ${searchObj} OR
        l.vehicle ILIKE ${searchObj} OR
        l.year ILIKE ${searchObj}
      ))
      AND (${params.status && params.status !== "All" ? params.status : null}::text IS NULL OR l.status = ${params.status})
      AND (${params.assigned_filter === 'mine' ? session.staffId : null}::int IS NULL OR l.assigned_to = ${session.staffId})
      AND (${params.assigned_filter === 'unassigned' ? 1 : null}::int IS NULL OR l.assigned_to IS NULL)
      AND (${params.follow_up_filter === 'today' ? 1 : null}::int IS NULL OR l.next_follow_up_at::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date)
      AND (${params.follow_up_filter === 'upcoming' ? 1 : null}::int IS NULL OR l.next_follow_up_at > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
      AND (${params.follow_up_filter === 'overdue' ? 1 : null}::int IS NULL OR (l.next_follow_up_at < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata') AND l.status NOT IN ('Converted', 'Lost', 'Invalid')))
      AND (${params.from || null}::text IS NULL OR (l.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ${params.from || null}::date)
      AND (${params.to || null}::text IS NULL OR (l.created_at AT TIME ZONE 'Asia/Kolkata')::date <= ${params.to || null}::date)
  `
  const total = Number(countResult[0].count)

  const records = await sql`
    SELECT 
      l.id, l.lead_number, l.name, l.phone, l.email, 
      l.source, l.campaign, l.status, l.created_at,
      to_char(l.next_follow_up_at, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as next_follow_up_at,
      l.assigned_to, s.name as assigned_staff_name,
      l.vehicle, l.year
    FROM crm_leads l
    LEFT JOIN staff s ON l.assigned_to = s.id
    WHERE l.company_id = ${companyId} 
      AND (l.device_id IS NULL OR l.device_id = ${deviceId})
      AND (${searchObj}::text IS NULL OR (
        l.lead_number ILIKE ${searchObj} OR
        l.name ILIKE ${searchObj} OR
        l.phone ILIKE ${searchObj} OR
        l.email ILIKE ${searchObj} OR
        l.external_lead_id ILIKE ${searchObj} OR
        l.campaign ILIKE ${searchObj} OR
        l.source ILIKE ${searchObj} OR
        l.vehicle ILIKE ${searchObj} OR
        l.year ILIKE ${searchObj}
      ))
      AND (${params.status && params.status !== "All" ? params.status : null}::text IS NULL OR l.status = ${params.status})
      AND (${params.assigned_filter === 'mine' ? session.staffId : null}::int IS NULL OR l.assigned_to = ${session.staffId})
      AND (${params.assigned_filter === 'unassigned' ? 1 : null}::int IS NULL OR l.assigned_to IS NULL)
      AND (${params.follow_up_filter === 'today' ? 1 : null}::int IS NULL OR l.next_follow_up_at::date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata')::date)
      AND (${params.follow_up_filter === 'upcoming' ? 1 : null}::int IS NULL OR l.next_follow_up_at > (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata'))
      AND (${params.follow_up_filter === 'overdue' ? 1 : null}::int IS NULL OR (l.next_follow_up_at < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata') AND l.status NOT IN ('Converted', 'Lost', 'Invalid')))
      AND (${params.from || null}::text IS NULL OR (l.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ${params.from || null}::date)
      AND (${params.to || null}::text IS NULL OR (l.created_at AT TIME ZONE 'Asia/Kolkata')::date <= ${params.to || null}::date)
    ORDER BY COALESCE(l.next_follow_up_at, l.created_at) DESC
    LIMIT ${pageSize} OFFSET ${offset}
  `

  return {
    success: true,
    records,
    total,
    page: params.page,
    pageSize,
    totalPages: Math.ceil(total / pageSize)
  }
}

export async function getLeadDetails(leadId: number) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  const lead = await sql`
    SELECT 
      l.*,
      to_char(l.next_follow_up_at, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as next_follow_up_at,
      s.name as assigned_staff_name
    FROM crm_leads l
    LEFT JOIN staff s ON l.assigned_to = s.id
    WHERE l.id = ${leadId}
      AND l.company_id = ${session.companyId}
      AND (l.device_id IS NULL OR l.device_id = ${session.deviceId})
    LIMIT 1
  `

  if (lead.length === 0) return { success: false, message: "Lead not found" }
  return { success: true, data: lead[0] }
}

function firstImage(...sources: unknown[]): string | null {
  for (const src of sources) {
    let value = src
    if (typeof value === "string" && value.trim().startsWith("[")) {
      try { value = JSON.parse(value) } catch { value = null }
    }
    if (Array.isArray(value)) {
      const first = value.find((u) => typeof u === "string" && u.trim())
      if (first) return first
    } else if (typeof value === "string" && value.trim()) {
      return value
    }
  }
  return null
}

// Products the customer enquired about. References only; details come from the live product tables.
export async function getLeadProducts(leadId: number) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized", data: [] as any[] }

  try {
    const rows = await sql`
      SELECT
        lp.id,
        p.id AS product_id,
        p.name AS product_name,
        p.price AS product_price,
        p.image_url AS product_image_url,
        p.image_urls AS product_image_urls,
        v.id AS variant_id,
        v.name AS variant_name,
        v.sku AS variant_sku,
        v.price AS variant_price,
        v.mrp AS variant_mrp,
        v.image_url AS variant_image_url,
        v.image_urls AS variant_image_urls
      FROM crm_lead_products lp
      JOIN crm_leads l ON l.id = lp.lead_id
      JOIN products p ON p.id = lp.product_id
      LEFT JOIN product_variants v ON v.id = lp.product_variant_id
      WHERE lp.lead_id = ${leadId}
        AND l.company_id = ${session.companyId}
        AND (l.device_id IS NULL OR l.device_id = ${session.deviceId})
        AND p.created_by IN (SELECT d.id FROM devices d WHERE d.company_id = ${session.companyId})
      ORDER BY lp.id ASC
    `

    const data = await Promise.all(rows.map(async (r: any) => {
      const hasVariant = r.variant_id !== null
      const price = hasVariant
        ? Number(r.variant_mrp || r.variant_price || 0)
        : Number(r.product_price || 0)
      const stock = hasVariant
        ? await getDeviceVariantStock(Number(r.variant_id), session.deviceId)
        : await getDeviceProductStock(Number(r.product_id), session.deviceId)
      return {
        id: Number(r.id),
        product_id: Number(r.product_id),
        product_name: r.product_name as string,
        variant_id: hasVariant ? Number(r.variant_id) : null,
        variant_name: hasVariant ? (r.variant_name as string) : null,
        sku: hasVariant ? (r.variant_sku as string | null) : null,
        price,
        stock,
        image_url: firstImage(
          r.variant_image_urls, r.variant_image_url, r.product_image_urls, r.product_image_url
        ),
        product_url: getEcommerceProductUrl(Number(r.product_id)),
      }
    }))

    return { success: true, data }
  } catch (error) {
    console.error("getLeadProducts error:", error)
    return { success: false, message: "Failed to load lead products", data: [] as any[] }
  }
}

export async function getLeadSummary(params?: { from?: string; to?: string; onlyMine?: boolean }) {
  const session = await getStaffSession()
  if (!session) return { success: false, data: {} }

  const summary = await sql`
    SELECT 
      COUNT(*) as total,
      SUM(CASE WHEN status = 'New' THEN 1 ELSE 0 END) as new_leads,
      SUM(CASE WHEN assigned_to = ${session.staffId} THEN 1 ELSE 0 END) as my_leads,
      SUM(CASE WHEN status = 'Follow Up' THEN 1 ELSE 0 END) as follow_up,
      SUM(CASE WHEN status = 'Interested' THEN 1 ELSE 0 END) as interested,
      SUM(CASE WHEN status = 'Converted' THEN 1 ELSE 0 END) as converted,
      SUM(CASE WHEN next_follow_up_at < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Kolkata') AND status NOT IN ('Converted', 'Lost', 'Invalid') THEN 1 ELSE 0 END) as overdue
    FROM crm_leads
    WHERE company_id = ${session.companyId}
      AND (device_id IS NULL OR device_id = ${session.deviceId})
      AND (${params?.onlyMine ? session.staffId : null}::int IS NULL OR assigned_to = ${session.staffId})
      AND (${params?.from || null}::text IS NULL OR (created_at AT TIME ZONE 'Asia/Kolkata')::date >= ${params?.from || null}::date)
      AND (${params?.to || null}::text IS NULL OR (created_at AT TIME ZONE 'Asia/Kolkata')::date <= ${params?.to || null}::date)
  `
  return { success: true, data: summary[0] }
}

export async function updateLeadStatus(leadId: number, status: string) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  const allowedStatuses = ['New', 'Assigned', 'Contacted', 'Follow Up', 'Interested', 'Converted', 'Lost', 'Invalid']
  if (!allowedStatuses.includes(status)) return { success: false, message: "Invalid status" }

  try {
    await sql.begin(async (tx: any) => {
      const old = await tx`SELECT status FROM crm_leads WHERE id = ${leadId} AND company_id = ${session.companyId} AND (device_id IS NULL OR device_id = ${session.deviceId})`
      if (old.length === 0) throw new Error("Not found")

      await tx`UPDATE crm_leads SET status = ${status}, updated_at = NOW() WHERE id = ${leadId}`
      await logLeadActivity(tx, {
        lead_id: leadId,
        company_id: session.companyId,
        staff_id: session.staffId,
        activity_type: 'STATUS_CHANGED',
        old_status: old[0].status,
        new_status: status
      })
    })
    revalidatePath("/dashboard")
    return { success: true, message: "Status updated" }
  } catch (e) {
    return { success: false, message: "Lead not found or unauthorized" }
  }
}

export async function updateLeadNotes(leadId: number, notes: string) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  try {
    await sql.begin(async (tx: any) => {
      const old = await tx`SELECT id FROM crm_leads WHERE id = ${leadId} AND company_id = ${session.companyId} AND (device_id IS NULL OR device_id = ${session.deviceId})`
      if (old.length === 0) throw new Error("Not found")

      await tx`UPDATE crm_leads SET notes = ${notes}, updated_at = NOW() WHERE id = ${leadId}`
      await logLeadActivity(tx, {
        lead_id: leadId,
        company_id: session.companyId,
        staff_id: session.staffId,
        activity_type: 'NOTE_ADDED'
      })
    })
    revalidatePath("/dashboard")
    return { success: true, message: "Notes updated" }
  } catch (e) {
    return { success: false, message: "Lead not found or unauthorized" }
  }
}

export async function saveLeadFollowUpAndVehicle(leadId: number, params: {
  date: string | null;
  vehicle?: string | null;
  year?: string | null;
}) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  const cleanVehicle = params.vehicle !== undefined ? (params.vehicle?.trim() || null) : null
  const cleanYear = params.year !== undefined ? (params.year?.trim() || null) : null
  const cleanDate = parseToISTDbString(params.date)

  try {
    await sql.begin(async (tx: any) => {
      const old = await tx`
        SELECT id, next_follow_up_at, vehicle, year 
        FROM crm_leads 
        WHERE id = ${leadId} 
          AND company_id = ${session.companyId} 
          AND (device_id IS NULL OR device_id = ${session.deviceId})
      `
      if (old.length === 0) throw new Error("Not found")

      await tx`
        UPDATE crm_leads 
        SET 
          next_follow_up_at = CASE WHEN ${cleanDate}::text IS NULL THEN NULL ELSE to_timestamp(${cleanDate}, 'YYYY-MM-DD HH24:MI:SS') END, 
          vehicle = ${cleanVehicle}, 
          year = ${cleanYear}, 
          updated_at = NOW() 
        WHERE id = ${leadId}
      `

      const changes: string[] = []
      const oldDateStr = old[0].next_follow_up_at ? parseToISTDbString(old[0].next_follow_up_at) : null
      if (cleanDate !== oldDateStr) {
        changes.push(params.date ? `Follow-up set for ${formatIST(params.date, "short")}` : "Follow-up removed")
      }
      if (cleanVehicle !== (old[0].vehicle || null) || cleanYear !== (old[0].year || null)) {
        changes.push(`Vehicle: ${cleanVehicle || "None"}${cleanYear ? ` (${cleanYear})` : ""}`)
      }

      await logLeadActivity(tx, {
        lead_id: leadId,
        company_id: session.companyId,
        staff_id: session.staffId,
        activity_type: params.date ? 'FOLLOW_UP_SET' : 'DETAILS_UPDATED',
        note: changes.length > 0 ? changes.join(" | ") : "Lead details updated"
      })
    })
    revalidatePath("/dashboard")
    return { success: true, message: "Follow-up & vehicle details saved" }
  } catch (e) {
    return { success: false, message: "Lead not found or unauthorized" }
  }
}

export async function setLeadFollowUp(leadId: number, date: string | null) {
  return saveLeadFollowUpAndVehicle(leadId, { date })
}

export type LeadFollowUpRecord = {
  id: number
  lead_id: number
  company_id: number
  device_id: number | null
  scheduled_at: string
  status: 'scheduled' | 'completed' | 'missed' | 'cancelled'
  note: string | null
  outcome_note: string | null
  created_by: number | null
  completed_by: number | null
  completed_at: string | null
  created_at: string
  updated_at: string
  created_by_name?: string | null
  completed_by_name?: string | null
}

export async function getLeadFollowUps(leadId: number): Promise<{ success: boolean; data: LeadFollowUpRecord[]; message?: string }> {
  const session = await getStaffSession()
  if (!session) return { success: false, data: [], message: "Unauthorized" }

  try {
    const records = await sql`
      SELECT 
        fu.id,
        fu.lead_id,
        fu.company_id,
        fu.device_id,
        to_char(fu.scheduled_at, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as scheduled_at,
        fu.status,
        fu.note,
        fu.outcome_note,
        fu.created_by,
        fu.completed_by,
        to_char(fu.completed_at, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as completed_at,
        to_char(fu.created_at, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as created_at,
        to_char(fu.updated_at, 'YYYY-MM-DD"T"HH24:MI:SS"+05:30"') as updated_at,
        s1.name as created_by_name,
        s2.name as completed_by_name
      FROM crm_lead_follow_ups fu
      LEFT JOIN staff s1 ON fu.created_by = s1.id
      LEFT JOIN staff s2 ON fu.completed_by = s2.id
      WHERE fu.lead_id = ${leadId}
        AND fu.company_id = ${session.companyId}
      ORDER BY 
        CASE WHEN fu.status = 'scheduled' THEN 0 ELSE 1 END ASC,
        fu.scheduled_at DESC,
        fu.created_at DESC
    `
    return { success: true, data: records as any }
  } catch (error: any) {
    console.error("getLeadFollowUps error:", error)
    return { success: false, data: [], message: error?.message || "Failed to load follow-ups" }
  }
}

export async function createLeadFollowUp(params: {
  leadId: number
  scheduledAt: string
  note?: string | null
}) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  const cleanNote = params.note?.trim() || null
  const scheduledDb = parseToISTDbString(params.scheduledAt)

  try {
    await sql.begin(async (tx: any) => {
      // 1. Verify lead ownership
      const leadCheck = await tx`
        SELECT id, next_follow_up_at 
        FROM crm_leads 
        WHERE id = ${params.leadId} 
          AND company_id = ${session.companyId}
          AND (device_id IS NULL OR device_id = ${session.deviceId})
      `
      if (leadCheck.length === 0) throw new Error("Lead not found or unauthorized")

      // 2. Insert new follow-up
      await tx`
        INSERT INTO crm_lead_follow_ups (
          lead_id, company_id, device_id, scheduled_at, status, note, created_by
        ) VALUES (
          ${params.leadId}, ${session.companyId}, ${session.deviceId},
          to_timestamp(${scheduledDb}, 'YYYY-MM-DD HH24:MI:SS'), 'scheduled', ${cleanNote}, ${session.staffId}
        )
      `

      // 3. Keep crm_leads.next_follow_up_at in sync with earliest scheduled follow-up
      await tx`
        UPDATE crm_leads
        SET next_follow_up_at = (
          SELECT MIN(scheduled_at)
          FROM crm_lead_follow_ups
          WHERE lead_id = ${params.leadId} AND status = 'scheduled'
        ),
        updated_at = NOW()
        WHERE id = ${params.leadId}
      `

      // 4. Log activity
      await logLeadActivity(tx, {
        lead_id: params.leadId,
        company_id: session.companyId,
        staff_id: session.staffId,
        activity_type: 'FOLLOW_UP_SET',
        note: cleanNote 
          ? `Follow-up scheduled for ${formatIST(params.scheduledAt, 'short')}: "${cleanNote}"`
          : `Follow-up scheduled for ${formatIST(params.scheduledAt, 'short')}`
      })
    })

    revalidatePath("/dashboard")
    return { success: true, message: "Follow-up scheduled successfully" }
  } catch (error: any) {
    console.error("createLeadFollowUp error:", error)
    return { success: false, message: error?.message || "Failed to schedule follow-up" }
  }
}

export async function completeLeadFollowUp(params: {
  followUpId: number
  outcomeNote: string
  status?: 'completed' | 'missed' | 'cancelled'
  nextScheduledAt?: string | null
  nextNote?: string | null
}) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  const status = params.status || 'completed'
  const cleanOutcomeNote = params.outcomeNote?.trim() || null

  try {
    await sql.begin(async (tx: any) => {
      // 1. Verify follow-up exists and belongs to company
      const fuRows = await tx`
        SELECT fu.id, fu.lead_id, fu.scheduled_at, fu.note
        FROM crm_lead_follow_ups fu
        WHERE fu.id = ${params.followUpId}
          AND fu.company_id = ${session.companyId}
      `
      if (fuRows.length === 0) throw new Error("Follow-up not found or unauthorized")

      const leadId = fuRows[0].lead_id

      // 2. Mark follow-up as completed/missed
      await tx`
        UPDATE crm_lead_follow_ups
        SET status = ${status},
            outcome_note = ${cleanOutcomeNote},
            completed_by = ${session.staffId},
            completed_at = NOW(),
            updated_at = NOW()
        WHERE id = ${params.followUpId}
      `

      // 3. If staff also provided next follow-up date, insert it directly
      if (params.nextScheduledAt) {
        const nextDb = parseToISTDbString(params.nextScheduledAt)
        const nextCleanNote = params.nextNote?.trim() || null
        await tx`
          INSERT INTO crm_lead_follow_ups (
            lead_id, company_id, device_id, scheduled_at, status, note, created_by
          ) VALUES (
            ${leadId}, ${session.companyId}, ${session.deviceId},
            to_timestamp(${nextDb}, 'YYYY-MM-DD HH24:MI:SS'), 'scheduled', ${nextCleanNote}, ${session.staffId}
          )
        `
      }

      // 4. Sync crm_leads.next_follow_up_at
      await tx`
        UPDATE crm_leads
        SET next_follow_up_at = (
          SELECT MIN(scheduled_at)
          FROM crm_lead_follow_ups
          WHERE lead_id = ${leadId} AND status = 'scheduled'
        ),
        updated_at = NOW()
        WHERE id = ${leadId}
      `

      // 5. Log activity
      const activityLabel = status === 'completed' ? 'FOLLOW_UP_COMPLETED' : status === 'missed' ? 'FOLLOW_UP_MISSED' : 'FOLLOW_UP_CANCELLED'
      const statusText = status === 'completed' ? 'completed / took' : status
      await logLeadActivity(tx, {
        lead_id: leadId,
        company_id: session.companyId,
        staff_id: session.staffId,
        activity_type: activityLabel,
        note: cleanOutcomeNote 
          ? `Follow-up ${statusText}: "${cleanOutcomeNote}"`
          : `Follow-up marked as ${statusText}`
      })
    })

    revalidatePath("/dashboard")
    return { success: true, message: "Follow-up updated successfully" }
  } catch (error: any) {
    console.error("completeLeadFollowUp error:", error)
    return { success: false, message: error?.message || "Failed to update follow-up" }
  }
}

export async function rescheduleLeadFollowUp(params: {
  followUpId: number
  newScheduledAt: string
  note?: string | null
}) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  const newDb = parseToISTDbString(params.newScheduledAt)
  const cleanNote = params.note?.trim() || null

  try {
    await sql.begin(async (tx: any) => {
      const fuRows = await tx`
        SELECT fu.id, fu.lead_id, fu.scheduled_at, fu.note
        FROM crm_lead_follow_ups fu
        WHERE fu.id = ${params.followUpId}
          AND fu.company_id = ${session.companyId}
      `
      if (fuRows.length === 0) throw new Error("Follow-up not found or unauthorized")

      const leadId = fuRows[0].lead_id

      await tx`
        UPDATE crm_lead_follow_ups
        SET scheduled_at = to_timestamp(${newDb}, 'YYYY-MM-DD HH24:MI:SS'),
            note = COALESCE(${cleanNote}, note),
            reminder_sent = false,
            reminder_sent_at = NULL,
            updated_at = NOW()
        WHERE id = ${params.followUpId}
      `

      await tx`
        UPDATE crm_leads
        SET next_follow_up_at = (
          SELECT MIN(scheduled_at)
          FROM crm_lead_follow_ups
          WHERE lead_id = ${leadId} AND status = 'scheduled'
        ),
        updated_at = NOW()
        WHERE id = ${leadId}
      `

      await logLeadActivity(tx, {
        lead_id: leadId,
        company_id: session.companyId,
        staff_id: session.staffId,
        activity_type: 'FOLLOW_UP_UPDATED',
        note: `Rescheduled to ${formatIST(params.newScheduledAt, 'short')}`
      })
    })

    revalidatePath("/dashboard")
    return { success: true, message: "Follow-up rescheduled successfully" }
  } catch (error: any) {
    console.error("rescheduleLeadFollowUp error:", error)
    return { success: false, message: error?.message || "Failed to reschedule follow-up" }
  }
}

export async function saveLeadVehicleDetails(leadId: number, params: {
  vehicle?: string | null
  year?: string | null
}) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  const cleanVehicle = params.vehicle !== undefined ? (params.vehicle?.trim() || null) : null
  const cleanYear = params.year !== undefined ? (params.year?.trim() || null) : null

  try {
    await sql.begin(async (tx: any) => {
      const old = await tx`
        SELECT id, vehicle, year 
        FROM crm_leads 
        WHERE id = ${leadId} 
          AND company_id = ${session.companyId} 
          AND (device_id IS NULL OR device_id = ${session.deviceId})
      `
      if (old.length === 0) throw new Error("Not found")

      await tx`
        UPDATE crm_leads 
        SET 
          vehicle = ${cleanVehicle}, 
          year = ${cleanYear}, 
          updated_at = NOW() 
        WHERE id = ${leadId}
      `

      await logLeadActivity(tx, {
        lead_id: leadId,
        company_id: session.companyId,
        staff_id: session.staffId,
        activity_type: 'DETAILS_UPDATED',
        note: `Vehicle updated: ${cleanVehicle || "None"}${cleanYear ? ` (${cleanYear})` : ""}`
      })
    })
    revalidatePath("/dashboard")
    return { success: true, message: "Vehicle details saved" }
  } catch (e: any) {
    return { success: false, message: e?.message || "Failed to save vehicle details" }
  }
}

export async function getCompanyStaff() {
  const session = await getStaffSession()
  if (!session) return { success: false, data: [] }

  const staff = await sql`
    SELECT id, name, role
    FROM staff
    WHERE company_id = ${session.companyId}
      AND (device_id = ${session.deviceId} OR device_id IS NULL OR id = ${session.staffId})
      AND is_active = true
    ORDER BY name ASC
  `
  return { success: true, data: staff }
}

export async function assignLead(leadId: number, staffId: number | null) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  if (staffId !== null) {
    const checkStaff = await sql`
      SELECT id FROM staff 
      WHERE id = ${staffId} 
        AND company_id = ${session.companyId} 
        AND (device_id = ${session.deviceId} OR device_id IS NULL OR id = ${session.staffId})
    `
    if (checkStaff.length === 0) return { success: false, message: "Invalid staff assignment" }
  }

  try {
    await sql.begin(async (tx: any) => {
      const old = await tx`SELECT assigned_to, status FROM crm_leads WHERE id = ${leadId} AND company_id = ${session.companyId} AND (device_id IS NULL OR device_id = ${session.deviceId})`
      if (old.length === 0) throw new Error("Not found")

      const newStatus = (old[0].status === 'New' && staffId !== null) ? 'Assigned' : old[0].status

      await tx`UPDATE crm_leads SET assigned_to = ${staffId}, status = ${newStatus}, updated_at = NOW() WHERE id = ${leadId}`
      await logLeadActivity(tx, {
        lead_id: leadId,
        company_id: session.companyId,
        staff_id: session.staffId,
        activity_type: staffId === null ? 'UNASSIGNED' : 'ASSIGNED',
        old_assigned_to: old[0].assigned_to,
        new_assigned_to: staffId,
        old_status: old[0].status,
        new_status: newStatus
      })
    })
    revalidatePath("/dashboard")
    return { success: true, message: staffId === null ? "Lead unassigned" : "Lead assigned successfully" }
  } catch (e) {
    return { success: false, message: "Lead not found or unauthorized" }
  }
}

export async function getLeadActivities(leadId: number) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  const activities = await sql`
    SELECT 
      a.*,
      s1.name as staff_name,
      s2.name as old_assigned_name,
      s3.name as new_assigned_name
    FROM crm_lead_activities a
    LEFT JOIN staff s1 ON a.staff_id = s1.id
    LEFT JOIN staff s2 ON a.old_assigned_to = s2.id
    LEFT JOIN staff s3 ON a.new_assigned_to = s3.id
    WHERE a.lead_id = ${leadId}
      AND a.company_id = ${session.companyId}
    ORDER BY a.created_at DESC
  `
  return { success: true, data: activities }
}

export async function convertLeadToCustomer(leadId: number) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  try {
    let resultCustomerId: number | null = null;
    let isAlreadyConverted = false;

    await sql.begin(async (tx: any) => {
      // 1. Lock and load lead
      const leads = await tx`
        SELECT id, name, phone, email, status, converted_customer_id
        FROM crm_leads 
        WHERE id = ${leadId} 
          AND company_id = ${session.companyId} 
          AND (device_id IS NULL OR device_id = ${session.deviceId})
        FOR UPDATE
      `
      if (leads.length === 0) throw new Error("Lead not found or unauthorized")

      const lead = leads[0];

      if (lead.converted_customer_id) {
        resultCustomerId = lead.converted_customer_id;
        isAlreadyConverted = true;
        return; // already converted
      }

      // 2. Try to match existing customer
      let customerId: number | null = null;

      if (lead.phone || lead.email) {
        const matches = await tx`
          SELECT id FROM customers 
          WHERE (created_by = ${session.companyId} OR created_by IN (SELECT id FROM devices WHERE company_id = ${session.companyId}))
            AND (
              (phone IS NOT NULL AND phone != '' AND phone = ${lead.phone}) 
              OR 
              (email IS NOT NULL AND email != '' AND email = ${lead.email})
            )
          ORDER BY created_at DESC 
          LIMIT 1
        `;
        if (matches.length > 0) {
          customerId = matches[0].id;
        }
      }

      // 3. Create customer if not found
      if (!customerId) {
        const newCust = await tx`
          INSERT INTO customers (name, email, phone, created_by)
          VALUES (${lead.name}, ${lead.email || null}, ${lead.phone || null}, ${session.companyId})
          RETURNING id
        `;
        customerId = newCust[0].id;
      }

      resultCustomerId = customerId;

      // 4. Update lead
      await tx`
        UPDATE crm_leads 
        SET 
          converted_customer_id = ${customerId},
          status = 'Converted',
          converted_at = NOW(),
          updated_at = NOW()
        WHERE id = ${leadId}
      `;

      // 5. Activity log
      await logLeadActivity(tx, {
        lead_id: leadId,
        company_id: session.companyId,
        staff_id: session.staffId,
        activity_type: 'CUSTOMER_CONVERTED',
        old_status: lead.status,
        new_status: 'Converted',
        note: `Converted to Customer #${customerId}`
      });
    });

    revalidatePath("/dashboard");

    if (isAlreadyConverted) {
      return { success: true, alreadyConverted: true, customerId: resultCustomerId };
    }
    return { success: true, customerId: resultCustomerId };

  } catch (error: any) {
    console.error("convertLeadToCustomer error:", error)
    return { success: false, message: error.message || "Failed to convert lead" }
  }
}

export type CreateManualLeadInput = {
  name: string
  phone?: string | null
  email?: string | null
  source?: string | null
  campaign?: string | null
  vehicle?: string | null
  year?: string | null
  message?: string | null
  notes?: string | null
  status?: string
  assigned_to?: number | null
  next_follow_up_at?: string | null
  products?: { product_id: number; product_variant_id?: number | null }[]
}

export async function createManualLead(input: CreateManualLeadInput) {
  const session = await getStaffSession()
  if (!session) return { success: false, message: "Unauthorized" }

  const companyId = session.companyId
  const deviceId = session.deviceId

  const cleanName = input.name?.trim()
  if (!cleanName) {
    return { success: false, message: "Customer name is required" }
  }

  const cleanPhone = input.phone?.trim() || null
  const cleanEmail = input.email?.trim() || null
  const cleanSource = input.source?.trim() || "Walk-in"
  const cleanCampaign = input.campaign?.trim() || null
  const cleanVehicle = input.vehicle?.trim() || null
  const cleanYear = input.year?.trim() || null
  const cleanMessage = input.message?.trim() || null
  const cleanNotes = input.notes?.trim() || null
  const cleanStatus = input.status?.trim() || "New"
  const assignedTo = input.assigned_to ? Number(input.assigned_to) : (session.staffId || null)
  const nextFollowUpAt = parseToISTDbString(input.next_follow_up_at)
  const products = Array.isArray(input.products) ? input.products : []

  const leadNumber = `LD-${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 1000)}`
  const externalLeadId = `MANUAL-${Date.now()}-${Math.floor(Math.random() * 10000)}`

  try {
    const leadRow = await sql.begin(async (tx: any) => {
      // 1. Get or create internal manual agency for this company
      let agencyRows = await tx`
        SELECT id FROM crm_agencies 
        WHERE company_id = ${companyId} AND code = 'MANUAL'
        LIMIT 1
      `
      let agencyId: number
      if (agencyRows.length === 0) {
        const newAgency = await tx`
          INSERT INTO crm_agencies (
            company_id, device_id, name, code, status, api_key_hash, created_at, updated_at
          )
          VALUES (
            ${companyId}, ${deviceId}, 'Direct / In-Store Manual Entry', 'MANUAL', 'active', NULL, NOW(), NOW()
          )
          RETURNING id
        `
        agencyId = Number(newAgency[0].id)
      } else {
        agencyId = Number(agencyRows[0].id)
      }

      // 2. Validate product references if any
      for (const ref of products) {
        const productRows = await tx`
          SELECT p.id FROM products p
          WHERE p.id = ${ref.product_id}
            AND p.created_by IN (SELECT d.id FROM devices d WHERE d.company_id = ${companyId})
        `
        if (productRows.length === 0) {
          throw new Error(`Product #${ref.product_id} not found in this company's catalog`)
        }
      }

      // 3. Insert lead into crm_leads
      const result = await tx`
        INSERT INTO crm_leads (
          lead_number, agency_id, company_id, device_id, external_lead_id,
          name, phone, email, source, campaign, ad_name, message, notes,
          vehicle, year, status, assigned_to, next_follow_up_at,
          created_at, updated_at
        )
        VALUES (
          ${leadNumber}, ${agencyId}, ${companyId}, ${deviceId}, ${externalLeadId},
          ${cleanName}, ${cleanPhone}, ${cleanEmail}, ${cleanSource}, ${cleanCampaign},
          'Direct / Manual Entry', ${cleanMessage}, ${cleanNotes},
          ${cleanVehicle}, ${cleanYear}, ${cleanStatus}, ${assignedTo},
          CASE WHEN ${nextFollowUpAt}::text IS NULL THEN NULL ELSE to_timestamp(${nextFollowUpAt}, 'YYYY-MM-DD HH24:MI:SS') END,
          NOW(), NOW()
        )
        RETURNING id, lead_number
      `
      const insertedLead = result[0]

      // 4. Attach interested products
      for (const ref of products) {
        await tx`
          INSERT INTO crm_lead_products (lead_id, product_id, product_variant_id)
          VALUES (${insertedLead.id}, ${ref.product_id}, ${ref.product_variant_id || null})
          ON CONFLICT DO NOTHING
        `
      }

      // 5. Initial follow-up if scheduled
      if (nextFollowUpAt) {
        await tx`
          INSERT INTO crm_lead_follow_ups (
            lead_id, company_id, device_id, scheduled_at, status, note, created_by
          ) VALUES (
            ${insertedLead.id}, ${companyId}, ${deviceId},
            to_timestamp(${nextFollowUpAt}, 'YYYY-MM-DD HH24:MI:SS'), 'scheduled',
            ${cleanNotes || 'Initial Follow-up'}, ${session.staffId}
          )
        `
      }

      // 6. Activity log
      await logLeadActivity(tx, {
        lead_id: insertedLead.id,
        company_id: companyId,
        staff_id: session.staffId,
        activity_type: 'LEAD_CREATED',
        new_status: cleanStatus,
        new_assigned_to: assignedTo,
        note: `Lead manually entered by staff.`
      })

      return insertedLead
    })

    revalidatePath("/dashboard")
    return {
      success: true,
      message: "Lead created successfully",
      leadId: Number(leadRow.id),
      leadNumber: String(leadRow.lead_number)
    }
  } catch (error: any) {
    console.error("createManualLead error:", error)
    return { success: false, message: error.message || "Failed to create manual lead" }
  }
}

