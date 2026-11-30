"use server"

import { sql } from "@/lib/db"
import { getStaffSession } from "@/lib/staff-session"
import { revalidatePath, unstable_noStore as noStore } from "next/cache"
import { getDeviceCompanyId } from "@/lib/device-company"

// Ensure necessary database tables exist
export async function ensureSalaryTables() {
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS salary_payments (
        id SERIAL PRIMARY KEY,
        staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
        device_id INTEGER NOT NULL,
        company_id INTEGER DEFAULT 1,
        payment_month VARCHAR(20) NOT NULL,
        payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
        base_salary DECIMAL(12,2) NOT NULL DEFAULT 0,
        bonus DECIMAL(12,2) DEFAULT 0,
        advance_deduction DECIMAL(12,2) DEFAULT 0,
        other_deductions DECIMAL(12,2) DEFAULT 0,
        staff_purchase_deduction DECIMAL(12,2) DEFAULT 0,
        net_salary DECIMAL(12,2) NOT NULL DEFAULT 0,
        payment_method VARCHAR(50) DEFAULT 'Bank Transfer',
        status VARCHAR(50) DEFAULT 'Approved',
        reference_number VARCHAR(100),
        notes TEXT,
        approved_by INTEGER,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `

    // Ensure staff_purchase_deduction column exists if table was created previously
    await sql`
      ALTER TABLE salary_payments 
      ADD COLUMN IF NOT EXISTS staff_purchase_deduction DECIMAL(12,2) DEFAULT 0
    `

    await sql`
      CREATE TABLE IF NOT EXISTS staff_requests (
        id SERIAL PRIMARY KEY,
        staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
        device_id INTEGER NOT NULL,
        company_id INTEGER DEFAULT 1,
        request_type VARCHAR(50) NOT NULL,
        amount DECIMAL(12,2) DEFAULT 0,
        start_date DATE,
        end_date DATE,
        leave_type VARCHAR(50),
        reason TEXT,
        status VARCHAR(50) DEFAULT 'Pending',
        admin_remarks TEXT,
        approved_by INTEGER,
        approved_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `

    await sql`
      ALTER TABLE staff_requests 
      ADD COLUMN IF NOT EXISTS is_direct BOOLEAN DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50) DEFAULT 'Cash',
      ADD COLUMN IF NOT EXISTS payment_date DATE
    `

    // Backfill any prior direct advances so they are flagged as direct
    await sql`
      UPDATE staff_requests
      SET is_direct = TRUE
      WHERE (reason ILIKE '%direct advance%' OR admin_remarks ILIKE '%direct advance%')
        AND (is_direct IS NULL OR is_direct = FALSE)
    `

    await sql`
      CREATE TABLE IF NOT EXISTS staff_purchase_settlements (
        id SERIAL PRIMARY KEY,
        sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
        salary_payment_id INTEGER REFERENCES salary_payments(id) ON DELETE SET NULL,
        settlement_type VARCHAR(50) NOT NULL,
        amount DECIMAL(12,2) NOT NULL,
        payment_method VARCHAR(50) DEFAULT 'Salary Deduction',
        payment_month VARCHAR(20),
        reference_number VARCHAR(100),
        notes TEXT,
        created_by INTEGER,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `
  } catch (error) {
    console.error("Error initializing salary and request tables:", error)
  }
}

// Get payroll summary for all staff members of a device for a given month or custom date range
export async function getStaffPayrollSummary(
  deviceId: number,
  month?: string,
  startDate?: string,
  endDate?: string
) {
  noStore()
  await ensureSalaryTables()
  try {
    let effectiveStartDate: string
    let effectiveEndDate: string
    let targetMonth: string

    if (startDate && endDate) {
      effectiveStartDate = startDate
      effectiveEndDate = endDate
      targetMonth = month || startDate.slice(0, 7)
    } else {
      targetMonth = month || new Date().toISOString().slice(0, 7) // 'YYYY-MM'
      const parts = targetMonth.split("-").map(Number)
      const year = parts[0] || new Date().getFullYear()
      const m = parts[1] || (new Date().getMonth() + 1)
      const sDate = new Date(Date.UTC(year, m - 1, 1))
      const eDate = new Date(Date.UTC(year, m, 0))
      effectiveStartDate = sDate.toISOString().slice(0, 10)
      effectiveEndDate = eDate.toISOString().slice(0, 10)
    }

    // Fetch active staff for device
    const staffMembers = await sql`
      SELECT id, name, phone, email, role, position, salary, salary_date, joined_on, is_active
      FROM staff
      WHERE device_id = ${deviceId} AND is_active = true
      ORDER BY name ASC
    `

    // Fetch existing salary payments for this period or month
    const existingPayments = await sql`
      SELECT sp.*, s.name as staff_name
      FROM salary_payments sp
      JOIN staff s ON sp.staff_id = s.id
      WHERE sp.device_id = ${deviceId} 
        AND (
          sp.payment_month = ${targetMonth}
          OR (sp.payment_date IS NOT NULL AND sp.payment_date::date BETWEEN ${effectiveStartDate}::date AND ${effectiveEndDate}::date)
        )
    `

    // Fetch pending/approved advances for each staff member within date range
    const advances = await sql`
      SELECT staff_id, SUM(amount) as total_advance
      FROM staff_requests
      WHERE device_id = ${deviceId} 
        AND request_type = 'salary_advance' 
        AND status IN ('Approved', 'Paid')
        AND COALESCE(start_date, approved_at::date, created_at::date) BETWEEN ${effectiveStartDate}::date AND ${effectiveEndDate}::date
      GROUP BY staff_id
    `

    // Fetch genuine staff purchase sales & settlements for device
    const staffSales = await sql`
      SELECT s.id, s.staff_id, s.created_by, s.total_amount
      FROM sales s
      WHERE s.device_id = ${deviceId} 
        AND s.status != 'Cancelled'
        AND (
          s.sale_type = 'staff_purchase' 
          OR s.payment_method IN ('Staff Account', 'Staff Credit', 'Staff Purchase')
        )
    `

    // Fetch approved credit / staff purchase requests
    const creditRequests = await sql`
      SELECT staff_id, SUM(amount) as total_credit
      FROM staff_requests
      WHERE device_id = ${deviceId} 
        AND request_type IN ('credit_request', 'staff_purchase') 
        AND status = 'Approved'
      GROUP BY staff_id
    `

    const creditReqMap: Record<number, number> = {}
    creditRequests.forEach((cr: any) => {
      creditReqMap[cr.staff_id] = Number(cr.total_credit) || 0
    })

    const settlements = await sql`
      SELECT sale_id, SUM(amount) as total_settled
      FROM staff_purchase_settlements
      GROUP BY sale_id
    `

    const settledMap: Record<number, number> = {}
    settlements.forEach((st: any) => {
      settledMap[st.sale_id] = Number(st.total_settled) || 0
    })

    const purchaseOutstandingMap: Record<number, number> = {}
    staffMembers.forEach((stf: any) => {
      let totalOut = creditReqMap[stf.id] || 0

      staffSales.forEach((sale: any) => {
        const matchesStaff = (sale.staff_id === stf.id) || (sale.created_by === stf.id)

        if (matchesStaff) {
          const tot = Number(sale.total_amount) || 0
          const set = settledMap[sale.id] || 0
          const out = Math.max(0, tot - set)
          totalOut += out
        }
      })
      purchaseOutstandingMap[stf.id] = totalOut
    })

    const advanceMap: Record<number, number> = {}
    advances.forEach((adv: any) => {
      advanceMap[adv.staff_id] = Number(adv.total_advance) || 0
    })

    const paymentMap: Record<number, any> = {}
    existingPayments.forEach((pmt: any) => {
      paymentMap[pmt.staff_id] = pmt
    })

    const summary = staffMembers.map((member: any) => {
      const pmt = paymentMap[member.id]
      const advanceTaken = advanceMap[member.id] || 0
      const staffPurchaseOutstanding = purchaseOutstandingMap[member.id] || 0
      const baseSalary = Number(member.salary) || 0

      return {
        staffId: member.id,
        name: member.name,
        position: member.position,
        phone: member.phone,
        baseSalary,
        salaryDate: member.salary_date ? (member.salary_date instanceof Date ? member.salary_date.toISOString().split("T")[0] : String(member.salary_date)) : "",
        advanceTaken,
        staffPurchaseOutstanding,
        paymentStatus: pmt ? pmt.status : "Unpaid",
        paidAmount: pmt ? Number(pmt.net_salary) : 0,
        paymentDetails: pmt || null
      }
    })

    return {
      success: true,
      data: {
        month: targetMonth,
        startDate: effectiveStartDate,
        endDate: effectiveEndDate,
        summary,
        totalBaseSalary: summary.reduce((acc: number, item: any) => acc + item.baseSalary, 0),
        totalPaid: summary.reduce((acc: number, item: any) => acc + item.paidAmount, 0),
        totalAdvances: summary.reduce((acc: number, item: any) => acc + item.advanceTaken, 0)
      }
    }
  } catch (error: any) {
    console.error("getStaffPayrollSummary error:", error)
    return { success: false, message: error.message || "Failed to fetch payroll summary", data: null }
  }
}

// Create or record a salary payment
export async function createSalaryPayment(data: {
  staffId: number
  deviceId: number
  companyId?: number
  paymentMonth: string
  paymentDate: string
  baseSalary: number
  bonus: number
  advanceDeduction: number
  otherDeductions: number
  staffPurchaseDeduction?: number
  netSalary: number
  paymentMethod: string
  referenceNumber?: string
  notes?: string
  status?: string
}) {
  await ensureSalaryTables()
  try {
    const status = data.status || "Approved"
    const companyId = await getDeviceCompanyId(data.deviceId)
    const staffPurchaseDed = Math.max(0, Number(data.staffPurchaseDeduction) || 0)

    // Check if staff member exists
    const staffQuery = await sql`SELECT id, name, phone FROM staff WHERE id = ${data.staffId} LIMIT 1`
    if (staffQuery.length === 0) {
      return { success: false, message: "Staff member not found" }
    }
    const staffName = staffQuery[0].name
    const staffPhone = staffQuery[0].phone?.trim()

    // 1. Validate staff purchase deduction limit against active outstanding purchases
    const staffSales = await sql`
      SELECT s.id, s.total_amount, c.phone as customer_phone, c.name as customer_name
      FROM sales s
      LEFT JOIN customers c ON s.customer_id = c.id
      WHERE s.device_id = ${data.deviceId} AND s.status != 'Cancelled' AND (
        s.staff_id = ${data.staffId} OR s.created_by = ${data.staffId}
        OR (${staffPhone}::text IS NOT NULL AND c.phone = ${staffPhone})
        OR (${staffName}::text IS NOT NULL AND LOWER(c.name) = LOWER(${staffName}))
      )
      ORDER BY s.sale_date ASC
    `

    const saleIds = staffSales.map((s: any) => s.id)
    let totalAvailableOutstanding = 0
    const saleOutstandingMap: Record<number, { total: number; settled: number; outstanding: number }> = {}

    if (saleIds.length > 0) {
      const existingSettlements = await sql`
        SELECT sale_id, COALESCE(SUM(amount), 0) as settled
        FROM staff_purchase_settlements
        WHERE sale_id = ANY(${saleIds})
        GROUP BY sale_id
      `
      const settledLookup: Record<number, number> = {}
      existingSettlements.forEach((st: any) => {
        settledLookup[st.sale_id] = Number(st.settled) || 0
      })

      staffSales.forEach((s: any) => {
        const tot = Number(s.total_amount) || 0
        const set = settledLookup[s.id] || 0
        const out = Math.max(0, tot - set)
        saleOutstandingMap[s.id] = { total: tot, settled: set, outstanding: out }
        totalAvailableOutstanding += out
      })
    }

    if (staffPurchaseDed > 0 && staffPurchaseDed > totalAvailableOutstanding + 0.01) {
      return {
        success: false,
        message: `Maximum available staff purchase deduction is ${totalAvailableOutstanding.toFixed(2)}`
      }
    }

    // 2. Check if payment already exists for this staff and month
    const existing = await sql`
      SELECT id FROM salary_payments
      WHERE staff_id = ${data.staffId} AND payment_month = ${data.paymentMonth}
      LIMIT 1
    `

    let paymentId: number
    const calculatedNetSalary = Math.max(
      0,
      Number(data.baseSalary || 0) +
        Number(data.bonus || 0) -
        Number(data.advanceDeduction || 0) -
        staffPurchaseDed -
        Number(data.otherDeductions || 0)
    )

    if (existing.length > 0) {
      paymentId = existing[0].id
      await sql`
        UPDATE salary_payments
        SET 
          payment_date = ${data.paymentDate},
          base_salary = ${data.baseSalary},
          bonus = ${data.bonus},
          advance_deduction = ${data.advanceDeduction},
          other_deductions = ${data.otherDeductions},
          staff_purchase_deduction = ${staffPurchaseDed},
          net_salary = ${calculatedNetSalary},
          payment_method = ${data.paymentMethod},
          status = ${status},
          reference_number = ${data.referenceNumber || null},
          notes = ${data.notes || null},
          updated_at = NOW()
        WHERE id = ${paymentId}
      `

      // Remove existing salary deduction settlements for this payment to re-allocate cleanly
      await sql`
        DELETE FROM staff_purchase_settlements
        WHERE salary_payment_id = ${paymentId} AND settlement_type = 'salary_deduction'
      `
    } else {
      const result = await sql`
        INSERT INTO salary_payments (
          staff_id, device_id, company_id, payment_month, payment_date,
          base_salary, bonus, advance_deduction, other_deductions, staff_purchase_deduction, net_salary,
          payment_method, status, reference_number, notes, created_by
        )
        VALUES (
          ${data.staffId}, ${data.deviceId}, ${companyId}, ${data.paymentMonth}, ${data.paymentDate},
          ${data.baseSalary}, ${data.bonus}, ${data.advanceDeduction}, ${data.otherDeductions}, ${staffPurchaseDed}, ${calculatedNetSalary},
          ${data.paymentMethod}, ${status}, ${data.referenceNumber || null}, ${data.notes || null}, ${data.staffId}
        )
        RETURNING id
      `
      paymentId = result[0].id
    }

    // 3. Allocate staff purchase deduction to sales (oldest first)
    if (staffPurchaseDed > 0 && (status === "Approved" || status === "Paid")) {
      let remainingDeduction = staffPurchaseDed

      for (const sale of staffSales) {
        if (remainingDeduction <= 0) break

        // Re-check settled excluding current salary_payment_id
        const saleSettlements = await sql`
          SELECT COALESCE(SUM(amount), 0) as settled
          FROM staff_purchase_settlements
          WHERE sale_id = ${sale.id}
        `
        const alreadySettled = Number(saleSettlements[0]?.settled) || 0
        const saleTotal = Number(sale.total_amount) || 0
        const currentOutstanding = Math.max(0, saleTotal - alreadySettled)

        if (currentOutstanding > 0) {
          const allocAmount = Math.min(remainingDeduction, currentOutstanding)

          await sql`
            INSERT INTO staff_purchase_settlements (
              sale_id, staff_id, salary_payment_id, settlement_type,
              amount, payment_method, payment_month, reference_number, notes, created_by
            )
            VALUES (
              ${sale.id}, ${data.staffId}, ${paymentId}, 'salary_deduction',
              ${allocAmount}, 'Salary Deduction', ${data.paymentMonth}, ${`SALARY-${data.paymentMonth}`},
              ${`Deducted during ${data.paymentMonth} payroll`}, ${data.staffId}
            )
          `

          const newTotalSettled = alreadySettled + allocAmount
          const newStatus = newTotalSettled >= saleTotal - 0.01 ? "Paid" : (newTotalSettled > 0 ? "Partially Paid" : "Pending")

          await sql`
            UPDATE sales
            SET received_amount = ${newTotalSettled}, status = ${newStatus}, updated_at = NOW()
            WHERE id = ${sale.id}
          `

          remainingDeduction -= allocAmount
        }
      }
    }

    // 4. Log financial transaction
    if (status === "Approved" || status === "Paid") {
      const txName = `Salary Payout - ${staffName} (${data.paymentMonth})`
      await sql`
        INSERT INTO financial_transactions (
          transaction_date, transaction_type, transaction_name, category_name,
          reference_type, reference_id, amount, debit_amount, status, payment_method,
          description, notes, device_id, company_id, created_by
        )
        VALUES (
          ${data.paymentDate}, 'expense', ${txName}, 'Salary & Wages',
          'salary_payment', ${paymentId}, ${calculatedNetSalary}, ${calculatedNetSalary}, 'Completed', ${data.paymentMethod},
          ${`Base: ${data.baseSalary}, Bonus: ${data.bonus}, Advance Deduction: ${data.advanceDeduction}, Staff Purchase Deduction: ${staffPurchaseDed}, Other Deductions: ${data.otherDeductions}`},
          ${data.notes || null}, ${data.deviceId}, ${companyId}, ${data.staffId}
        )
      `
    }

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")
    return { success: true, message: `Salary payment recorded successfully for ${staffName}`, paymentId }
  } catch (error: any) {
    console.error("createSalaryPayment error:", error)
    return { success: false, message: error.message || "Failed to record salary payment" }
  }
}

// Update payment status (Approve / Verify / Reject)
export async function updateSalaryPaymentStatus(
  paymentId: number,
  status: "Pending Verification" | "Approved" | "Paid" | "Rejected",
  adminRemarks?: string
) {
  await ensureSalaryTables()
  try {
    const result = await sql`
      UPDATE salary_payments
      SET status = ${status}, notes = COALESCE(notes, '') || ${adminRemarks ? `\n[Admin Note]: ${adminRemarks}` : ''}, updated_at = NOW()
      WHERE id = ${paymentId}
      RETURNING *
    `

    if (result.length === 0) {
      return { success: false, message: "Salary payment record not found" }
    }

    const pmt = result[0]
    // Update linked financial transaction if exists
    if (status === "Approved" || status === "Paid") {
      await sql`
        UPDATE financial_transactions
        SET status = 'Completed'
        WHERE reference_type = 'salary_payment' AND reference_id = ${paymentId}
      `
    } else if (status === "Rejected") {
      await sql`
        UPDATE financial_transactions
        SET status = 'Cancelled'
        WHERE reference_type = 'salary_payment' AND reference_id = ${paymentId}
      `
    }

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")
    return { success: true, message: `Salary status updated to ${status}` }
  } catch (error: any) {
    console.error("updateSalaryPaymentStatus error:", error)
    return { success: false, message: error.message || "Failed to update salary status" }
  }
}

// Get salary payment history
export async function getSalaryPaymentHistory(deviceId: number, staffId?: number) {
  noStore()
  await ensureSalaryTables()
  try {
    let targetStaffId = staffId
    if (!targetStaffId) {
      const session = await getStaffSession()
      // Only lock to session staffId if logged in as a normal staff or media manager member viewing their own profile
      if ((session?.role === 'staff' || session?.role === 'media_manager') && session?.staffId) {
        targetStaffId = session.staffId
      }
    }

    let payments: any[] = []
    let advancePaidRequests: any[] = []

    if (targetStaffId) {
      payments = await sql`
        SELECT sp.*, s.name as staff_name, s.position
        FROM salary_payments sp
        JOIN staff s ON sp.staff_id = s.id
        WHERE sp.device_id = ${deviceId} AND sp.staff_id = ${targetStaffId}
        ORDER BY sp.payment_month DESC, sp.created_at DESC
      `
      advancePaidRequests = await sql`
        SELECT sr.id, sr.staff_id, sr.device_id, sr.amount, sr.status, sr.request_type,
               sr.reason as remarks, sr.created_at, sr.approved_at,
               COALESCE(sr.payment_date, sr.approved_at::date, sr.created_at::date) as payment_date,
               sr.is_direct, COALESCE(sr.payment_method, 'Cash') as payment_method,
               s.name as staff_name, s.position
        FROM staff_requests sr
        JOIN staff s ON sr.staff_id = s.id
        WHERE sr.device_id = ${deviceId} AND sr.staff_id = ${targetStaffId}
        AND sr.request_type IN ('salary_advance', 'credit_request')
        AND sr.status IN ('Paid', 'Approved')
        ORDER BY sr.created_at DESC
      `
    } else {
      payments = await sql`
        SELECT sp.*, s.name as staff_name, s.position
        FROM salary_payments sp
        JOIN staff s ON sp.staff_id = s.id
        WHERE sp.device_id = ${deviceId}
        ORDER BY sp.payment_month DESC, sp.created_at DESC
      `
      advancePaidRequests = await sql`
        SELECT sr.id, sr.staff_id, sr.device_id, sr.amount, sr.status, sr.request_type,
               sr.reason as remarks, sr.created_at, sr.approved_at,
               COALESCE(sr.payment_date, sr.approved_at::date, sr.created_at::date) as payment_date,
               sr.is_direct, COALESCE(sr.payment_method, 'Cash') as payment_method,
               s.name as staff_name, s.position
        FROM staff_requests sr
        JOIN staff s ON sr.staff_id = s.id
        WHERE sr.device_id = ${deviceId}
        AND sr.request_type IN ('salary_advance', 'credit_request')
        AND sr.status IN ('Paid', 'Approved')
        ORDER BY sr.created_at DESC
      `
    }

    const formattedPayments = payments.map((pmt: any) => {
      const netPaid = Number(pmt.net_salary ?? pmt.amount ?? 0)
      return {
        ...pmt,
        raw_id: pmt.id,
        source_type: "salary_payment",
        amount: netPaid,
        paid_amount: netPaid,
        net_salary: netPaid,
        payment_type: pmt.payment_type || "Regular Salary",
        payment_date: pmt.payment_date ? (pmt.payment_date instanceof Date ? pmt.payment_date.toISOString().split("T")[0] : String(pmt.payment_date).split("T")[0]) : "",
        created_at: pmt.created_at ? (pmt.created_at instanceof Date ? pmt.created_at.toISOString() : String(pmt.created_at)) : "",
        updated_at: pmt.updated_at ? (pmt.updated_at instanceof Date ? pmt.updated_at.toISOString() : String(pmt.updated_at)) : ""
      }
    })

    const formattedAdvances = advancePaidRequests.map((req: any) => {
      const payDate = req.payment_date
        ? (req.payment_date instanceof Date ? req.payment_date.toISOString().split("T")[0] : String(req.payment_date).split("T")[0])
        : (req.created_at ? (req.created_at instanceof Date ? req.created_at.toISOString().split("T")[0] : String(req.created_at).split("T")[0]) : "")
      const payMonth = payDate ? payDate.slice(0, 7) : "-"

      return {
        id: `req_${req.id}`,
        raw_id: req.id,
        source_type: "salary_advance",
        staff_id: req.staff_id,
        device_id: req.device_id,
        staff_name: req.staff_name,
        position: req.position,
        payment_month: payMonth,
        base_salary: Number(req.amount) || 0,
        bonus: 0,
        advance_deduction: 0,
        other_deductions: 0,
        net_salary: Number(req.amount) || 0,
        amount: Number(req.amount) || 0,
        status: req.status || "Paid",
        payment_method: req.payment_method || "Cash",
        payment_type: req.is_direct
          ? "Salary Advance (Direct)"
          : (req.request_type === "salary_advance" ? "Salary Advance (Request)" : "Staff Purchase Credit"),
        payment_date: payDate,
        created_at: req.created_at ? (req.created_at instanceof Date ? req.created_at.toISOString() : String(req.created_at)) : "",
        approved_at: req.approved_at ? (req.approved_at instanceof Date ? req.approved_at.toISOString() : String(req.approved_at)) : "",
        remarks: req.remarks || (req.request_type === "salary_advance" ? "Salary advance payout" : "Approved credit request")
      }
    })

    const getSortTimestamp = (item: any) => {
      // 1. Primary: explicit payment_date
      if (item.payment_date) {
        const t = new Date(item.payment_date).getTime()
        if (!isNaN(t) && t > 0) return t
      }
      // 2. Fallback: approved_at or created_at
      const fallbackStr = item.approved_at || item.created_at
      if (fallbackStr) {
        const t = new Date(fallbackStr).getTime()
        if (!isNaN(t) && t > 0) return t
      }
      return 0
    }

    const combinedHistory = [...formattedPayments, ...formattedAdvances].sort((a, b) => {
      // Primary: latest payment date first (DESCENDING)
      const timeA = getSortTimestamp(a)
      const timeB = getSortTimestamp(b)
      if (timeA !== timeB) {
        return timeB - timeA
      }

      // Secondary: creation timestamp descending (newest logged first)
      const createdA = new Date(a.created_at || 0).getTime()
      const createdB = new Date(b.created_at || 0).getTime()
      if (createdA !== createdB) {
        return createdB - createdA
      }

      // Fallback: ID descending
      return String(b.id).localeCompare(String(a.id))
    })

    return { success: true, data: combinedHistory }
  } catch (error: any) {
    console.error("getSalaryPaymentHistory error:", error)
    return { success: false, message: error.message || "Failed to fetch salary history", data: [] }
  }
}

// Pay salary advance directly to a staff member (without prior request)
export async function paySalaryAdvanceDirectly(data: {
  staffId: number
  deviceId: number
  amount: number
  paymentDate?: string
  paymentMethod?: string
  notes?: string
}) {
  await ensureSalaryTables()
  try {
    if (!data.staffId || !data.deviceId) {
      return { success: false, message: "Staff ID and Device ID are required" }
    }

    const amount = Number(data.amount)
    if (isNaN(amount) || amount <= 0) {
      return { success: false, message: "Please specify a valid advance amount" }
    }

    const session = await getStaffSession()
    const approvedBy = session?.staffId || null
    const companyId = await getDeviceCompanyId(data.deviceId)

    const staffInfo = await sql`SELECT name, position FROM staff WHERE id = ${data.staffId} LIMIT 1`
    if (staffInfo.length === 0) {
      return { success: false, message: "Staff member not found" }
    }
    const staffName = staffInfo[0].name

    const paymentDateStr = data.paymentDate || new Date().toISOString().split("T")[0]
    const paymentMethod = data.paymentMethod || "Cash"
    const notes = data.notes?.trim() || "Direct advance payout by admin"

    const requestResult = await sql`
      INSERT INTO staff_requests (
        staff_id, device_id, company_id, request_type, amount,
        reason, status, admin_remarks, approved_by, approved_at,
        created_at, updated_at, is_direct, payment_method, payment_date
      )
      VALUES (
        ${data.staffId}, ${data.deviceId}, ${companyId}, 'salary_advance', ${amount},
        ${notes}, 'Paid', ${notes}, ${approvedBy}, NOW(),
        NOW(), NOW(), true, ${paymentMethod}, ${paymentDateStr}::date
      )
      RETURNING id
    `

    const requestId = requestResult[0].id

    await sql`
      INSERT INTO financial_transactions (
        transaction_date, transaction_type, transaction_name, category_name,
        reference_type, reference_id, amount, debit_amount, status, payment_method,
        description, notes, device_id, company_id, created_by
      )
      VALUES (
        ${paymentDateStr}::date, 'expense', ${`Salary Advance Paid - ${staffName}`}, 'Salary & Wages',
        'salary_advance', ${requestId}, ${amount}, ${amount}, 'Completed', ${paymentMethod},
        ${`Salary advance paid on ${paymentDateStr}`},
        ${notes}, ${data.deviceId}, ${companyId}, ${approvedBy || data.staffId}
      )
    `

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")
    return {
      success: true,
      message: `Successfully paid salary advance of ${amount} to ${staffName}.`,
      requestId
    }
  } catch (error: any) {
    console.error("paySalaryAdvanceDirectly error:", error)
    return { success: false, message: error.message || "Failed to process salary advance" }
  }
}

export interface UpdateSalaryTransactionData {
  id: string | number
  deviceId: number
  paymentDate: string
  amount: number
  paymentMethod: string
  notes?: string
  referenceNumber?: string
}

// Update payment transaction (salary payment or salary advance) and synchronize with financial_transactions (accounts)
export async function updateSalaryTransaction(data: UpdateSalaryTransactionData) {
  await ensureSalaryTables()
  try {
    const rawIdStr = String(data.id)
    const isRequest = rawIdStr.startsWith("req_")
    const numericId = parseInt(rawIdStr.replace("req_", ""), 10)

    if (isNaN(numericId) || numericId <= 0) {
      return { success: false, message: "Invalid transaction identifier" }
    }

    const amt = Number(data.amount)
    if (isNaN(amt) || amt <= 0) {
      return { success: false, message: "Amount must be a positive number" }
    }

    const paymentDateStr = data.paymentDate
      ? String(data.paymentDate).slice(0, 10)
      : new Date().toISOString().slice(0, 10)
    const paymentMethod = data.paymentMethod || "Cash"
    const notes = data.notes || ""
    const refNum = data.referenceNumber || null

    if (isRequest) {
      // Advance or credit request in staff_requests
      await sql.begin(async (tx: any) => {
        const updated = await tx`
          UPDATE staff_requests
          SET amount = ${amt},
              payment_date = ${paymentDateStr}::date,
              approved_at = ${paymentDateStr}::timestamp,
              payment_method = ${paymentMethod},
              reason = ${notes},
              admin_remarks = ${notes},
              updated_at = NOW()
          WHERE id = ${numericId}
          RETURNING *
        `

        if (updated.length === 0) {
          throw new Error("Advance request record not found")
        }

        // Update financial_transactions entry linked to this salary advance
        await tx`
          UPDATE financial_transactions
          SET amount = ${amt},
              debit_amount = ${amt},
              transaction_date = ${paymentDateStr}::date,
              payment_method = ${paymentMethod},
              notes = ${notes},
              updated_at = NOW()
          WHERE reference_type = 'salary_advance' AND reference_id = ${numericId}
        `
      })
    } else {
      // Regular salary payment in salary_payments
      await sql.begin(async (tx: any) => {
        const updated = await tx`
          UPDATE salary_payments
          SET net_salary = ${amt},
              payment_date = ${paymentDateStr}::date,
              payment_method = ${paymentMethod},
              reference_number = ${refNum},
              notes = ${notes},
              updated_at = NOW()
          WHERE id = ${numericId}
          RETURNING *
        `

        if (updated.length === 0) {
          throw new Error("Salary payment record not found")
        }

        // Update financial_transactions entry linked to this salary payment
        await tx`
          UPDATE financial_transactions
          SET amount = ${amt},
              debit_amount = ${amt},
              transaction_date = ${paymentDateStr}::date,
              payment_method = ${paymentMethod},
              notes = ${notes},
              updated_at = NOW()
          WHERE reference_type = 'salary_payment' AND reference_id = ${numericId}
        `
      })
    }

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")
    return { success: true, message: "Transaction updated and synchronized with accounts successfully" }
  } catch (error: any) {
    console.error("updateSalaryTransaction error:", error)
    return { success: false, message: error.message || "Failed to update transaction" }
  }
}

// Delete payment transaction (salary payment or salary advance) and remove from financial_transactions (accounts)
export async function deleteSalaryTransaction(transactionId: string | number, deviceId: number) {
  await ensureSalaryTables()
  try {
    const rawIdStr = String(transactionId)
    const isRequest = rawIdStr.startsWith("req_")
    const numericId = parseInt(rawIdStr.replace("req_", ""), 10)

    if (isNaN(numericId) || numericId <= 0) {
      return { success: false, message: "Invalid transaction identifier" }
    }

    if (isRequest) {
      // Delete staff_requests AND linked financial_transactions
      await sql.begin(async (tx: any) => {
        // 1. Delete linked financial transaction if exists
        await tx`
          DELETE FROM financial_transactions
          WHERE reference_type = 'salary_advance' AND reference_id = ${numericId}
        `

        // 2. Delete staff_requests record
        const deleted = await tx`
          DELETE FROM staff_requests
          WHERE id = ${numericId}
          RETURNING id
        `

        if (deleted.length === 0) {
          throw new Error("Advance request record not found or already deleted")
        }
      })
    } else {
      // Delete salary_payments AND linked financial_transactions
      await sql.begin(async (tx: any) => {
        // 1. Delete linked financial transaction if exists
        await tx`
          DELETE FROM financial_transactions
          WHERE reference_type = 'salary_payment' AND reference_id = ${numericId}
        `

        // 2. Delete salary_payments record
        const deleted = await tx`
          DELETE FROM salary_payments
          WHERE id = ${numericId}
          RETURNING id
        `

        if (deleted.length === 0) {
          throw new Error("Salary payment record not found or already deleted")
        }
      })
    }

    revalidatePath("/dashboard")
    revalidatePath("/staff/dashboard")
    return { success: true, message: "Transaction deleted and removed from accounts successfully" }
  } catch (error: any) {
    console.error("deleteSalaryTransaction error:", error)
    return { success: false, message: error.message || "Failed to delete transaction" }
  }
}


