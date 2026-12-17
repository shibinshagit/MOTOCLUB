"use server"

import { sql, getLastError, resetConnectionState } from "@/lib/db"
import { revalidatePath } from "next/cache"
import { recordCustomerPayment } from "./simplified-accounting"
import { ensureDateTime } from "@/lib/utils"

export interface CustomerPaymentAllocation {
  saleId: number
  allocatedAmount: number
  newStatus: string
  remainingBalance: number
}

export type StoredAllocation = { saleId: number; allocatedAmount: number }

export type CustomerPaymentListRow = {
  id: number
  amount: number
  payment_method: string
  transaction_date: string
  user_notes: string
  allocations?: StoredAllocation[]
}

type StoredPaymentNotes = {
  v: 1
  userNotes?: string
  allocations: StoredAllocation[]
}

function parseStoredPaymentNotes(raw: string | null | undefined): StoredPaymentNotes | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (parsed?.v === 1 && Array.isArray(parsed.allocations)) {
      return parsed as StoredPaymentNotes
    }
  } catch {
    return { v: 1, userNotes: raw, allocations: [] }
  }
  return null
}

function deriveSaleStatus(totalAmount: number, receivedAmount: number): string {
  const remaining = totalAmount - receivedAmount
  if (remaining <= 0.01) return "Completed"
  if (receivedAmount > 0) return "Partial"
  return "Credit"
}

async function getSaleCogs(saleId: number): Promise<number> {
  const rows = await sql`
    SELECT COALESCE(SUM(si.quantity * COALESCE(si.cost, si.wholesale_price, 0)), 0) AS total_cogs
    FROM sale_items si
    WHERE si.sale_id = ${saleId}
  `
  return Number(rows[0]?.total_cogs || 0)
}

async function reverseSalePayment(saleId: number, reverseAmount: number) {
  const rows = (await sql`
    SELECT
      id,
      COALESCE(total_amount, 0)::numeric AS total_amount,
      COALESCE(received_amount, 0)::numeric AS received_amount
    FROM sales
    WHERE id = ${saleId}
    LIMIT 1
  `) as any[]

  if (rows.length === 0) return

  const totalAmount = Number(rows[0].total_amount || 0)
  const currentReceived = Number(rows[0].received_amount || 0)
  const amountToReverse = Math.min(reverseAmount, currentReceived)
  if (amountToReverse <= 0) return

  const newReceivedAmount = Number(Math.max(0, currentReceived - amountToReverse).toFixed(2))
  const newRemainingBalance = Number((totalAmount - newReceivedAmount).toFixed(2))
  const newStatus = deriveSaleStatus(totalAmount, newReceivedAmount)
  const newPaymentStatus = newRemainingBalance <= 0.01 ? "Paid" : (newReceivedAmount > 0 ? "Partial" : "Credit")
  const newBalanceAmount = Math.max(0, newRemainingBalance)

  await sql`
    UPDATE sales
    SET received_amount = ${newReceivedAmount},
        balance_amount = ${newBalanceAmount},
        payment_status = ${newPaymentStatus},
        status = ${newStatus},
        updated_at = NOW()
    WHERE id = ${saleId}
  `
}

async function applyPaymentToSales(params: {
  customerId: number
  deviceId: number
  userId: number
  paymentAmount: number
  paymentMethod: string
  targetSaleIds?: number[]
  paymentDate?: Date
}): Promise<{ allocations: CustomerPaymentAllocation[]; remainingCredit: number; totalCogs: number; separatedShippingAmount: number }> {
  const saleIds = params.targetSaleIds && params.targetSaleIds.length > 0 ? params.targetSaleIds : undefined

  const creditSales = saleIds
    ? await sql`
        SELECT
          s.id,
          COALESCE(s.total_amount, 0)::numeric AS total_amount,
          COALESCE(s.received_amount, 0)::numeric AS received_amount,
          s.payment_method,
          s.courier_paid_extra,
          s.fulfillment_type,
          s.sale_date
        FROM sales s
        JOIN customers c ON c.id = s.customer_id
        WHERE s.id = ANY(${saleIds})
          AND s.customer_id = ${params.customerId}
          AND s.device_id = ${params.deviceId}
          AND LOWER(COALESCE(s.status, '')) NOT IN ('cancelled', 'returned')
          AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
          AND LOWER(COALESCE(s.delivery_status, '')) NOT IN ('returned', 'cancelled', 'failed')
          AND (COALESCE(s.total_amount, 0) - COALESCE(s.received_amount, 0)) > 0.01
        ORDER BY s.sale_date ASC, s.id ASC
      `
    : await sql`
        SELECT
          s.id,
          COALESCE(s.total_amount, 0)::numeric AS total_amount,
          COALESCE(s.received_amount, 0)::numeric AS received_amount,
          s.payment_method,
          s.courier_paid_extra,
          s.fulfillment_type,
          s.sale_date
        FROM sales s
        JOIN customers c ON c.id = s.customer_id
        WHERE s.customer_id = ${params.customerId}
          AND s.device_id = ${params.deviceId}
          AND LOWER(COALESCE(s.status, '')) NOT IN ('cancelled', 'returned')
          AND LOWER(COALESCE(s.payment_status, '')) NOT IN ('cancelled', 'returned')
          AND LOWER(COALESCE(s.delivery_status, '')) NOT IN ('returned', 'cancelled', 'failed')
          AND (COALESCE(s.total_amount, 0) - COALESCE(s.received_amount, 0)) > 0.01
        ORDER BY s.sale_date ASC, s.id ASC
      `

  const totalOutstanding = creditSales.reduce((sum: number, sale: any) => {
    return sum + (Number(sale.total_amount) - Number(sale.received_amount || 0))
  }, 0)

  if (creditSales.length === 0) {
    if (saleIds && saleIds.length > 0) {
      throw new Error(`Selected order(s) [${saleIds.join(", ")}] not found or already fully paid`)
    }
    throw new Error("No outstanding sales found for this customer")
  }

  if (params.paymentAmount > totalOutstanding + 0.01) {
    if (saleIds && saleIds.length > 0) {
      throw new Error(
        `Payment amount (${params.paymentAmount.toFixed(2)}) exceeds balance for selected order(s) (${totalOutstanding.toFixed(2)})`,
      )
    }
    // Excess above totalOutstanding is stored as Advance Balance in collectCustomerCredit
  }

  let remainingPayment = params.paymentAmount
  const allocations: CustomerPaymentAllocation[] = []
  let totalCogs = 0
  let separatedShippingAmount = 0

  for (const sale of creditSales) {
    if (remainingPayment <= 0) break

    const totalAmount = Number(sale.total_amount || 0)
    const currentReceived = Number(sale.received_amount || 0)
    const currentBalance = totalAmount - currentReceived
    const allocationAmount = Math.min(remainingPayment, currentBalance)
    const newReceivedAmount = Number((currentReceived + allocationAmount).toFixed(2))
    const newRemainingBalance = Number((totalAmount - newReceivedAmount).toFixed(2))
    const newStatus = deriveSaleStatus(totalAmount, newReceivedAmount)

    const newPaymentStatus = newRemainingBalance <= 0.01 ? "Paid" : (newReceivedAmount > 0 ? "Partial" : "Credit")
    const newBalanceAmount = Math.max(0, newRemainingBalance)

    const saleCogs = await getSaleCogs(Number(sale.id))
    if (totalAmount > 0 && allocationAmount > 0) {
      totalCogs += saleCogs * (allocationAmount / totalAmount)
    }

    // Combine payment methods so sale and job card display all methods used
    const existingMethod = (sale.payment_method || "").trim()
    const updatedPaymentMethod = existingMethod
      ? (existingMethod.toLowerCase().includes(params.paymentMethod.toLowerCase())
          ? existingMethod
          : `${existingMethod} + ${params.paymentMethod}`)
      : params.paymentMethod

    // 1. Update sales record with new received, balance, status and payment method
    await sql`
      UPDATE sales
      SET received_amount = ${newReceivedAmount},
          balance_amount = ${newBalanceAmount},
          payment_status = ${newPaymentStatus},
          status = ${newStatus},
          payment_method = ${updatedPaymentMethod},
          updated_at = NOW()
      WHERE id = ${sale.id}
    `

    // 2. Insert into transaction_payments so payment history on the order/job card reflects this payment
    try {
      await sql`
        INSERT INTO transaction_payments (
          sale_id, payment_method, amount, notes, payment_date
        ) VALUES (
          ${sale.id}, ${params.paymentMethod}, ${allocationAmount}, 
          'Customer Payment Settlement', NOW()
        )
      `
    } catch (tpErr) {
      console.warn("Could not insert transaction_payments record:", tpErr)
    }

    // 3. If order is now Paid and has courier charge, sync shipping accounting entry
    if (newPaymentStatus === "Paid" && sale.fulfillment_type === "ship" && Number(sale.courier_paid_extra) > 0) {
      try {
        const { syncSaleShippingTransactions } = await import("./simplified-accounting")
        const courierPaidExtra = Number(sale.courier_paid_extra) || 0
        await syncSaleShippingTransactions({
          saleId: Number(sale.id),
          deviceId: params.deviceId,
          userId: params.userId,
          saleDate: params.paymentDate || new Date(),
          paymentMethod: updatedPaymentMethod,
          status: newStatus,
          paymentStatus: newPaymentStatus,
          fulfillmentType: "ship",
          courierPaidExtra,
          expenseCourier: 0,
          expensePacking: 0,
          receivedAmount: newReceivedAmount,
          totalAmount: totalAmount,
          productCreditAmount: Math.max(0, totalAmount - courierPaidExtra),
        })
        separatedShippingAmount += Math.min(allocationAmount, courierPaidExtra)
      } catch (shipErr) {
        console.warn("Could not sync shipping entry on customer payment settlement:", shipErr)
      }
    }

    allocations.push({
      saleId: Number(sale.id),
      allocatedAmount: allocationAmount,
      newStatus,
      remainingBalance: Math.max(0, newRemainingBalance),
    })

    remainingPayment -= allocationAmount
  }

  return {
    allocations,
    remainingCredit: Number(Math.max(0, params.paymentAmount - totalOutstanding).toFixed(2)),
    totalCogs: Number(totalCogs.toFixed(2)),
    separatedShippingAmount,
  }
}

export async function collectCustomerCredit(
  customerId: number,
  paymentAmount: number,
  userId: number,
  deviceId: number,
  paymentMethod = "Cash",
  notes?: string,
  paymentDate?: Date,
  targetSaleIds?: number[] | number,
  advanceToApply = 0,
) {
  if (!customerId || !userId || !deviceId) {
    return { success: false, message: "Missing required parameters" }
  }

  const safePayment = Math.max(0, Number(paymentAmount) || 0)
  const safeAdvance = Math.max(0, Number(advanceToApply) || 0)

  if (safePayment <= 0 && safeAdvance <= 0) {
    return { success: false, message: "Payment amount or Advance Balance to apply must be greater than zero" }
  }

  resetConnectionState()

  try {
    await ensureCustomerAdvanceTable()

    if (safeAdvance > 0) {
      const advSummary = await getCustomerAdvanceSummary(customerId, deviceId)
      if (!advSummary.success || !advSummary.data) {
        return { success: false, message: "Failed to verify customer Advance Balance" }
      }
      if (safeAdvance > advSummary.data.advanceBalance + 0.001) {
        return {
          success: false,
          message: `Requested Advance Balance (${safeAdvance.toFixed(2)}) exceeds available Advance Balance (${advSummary.data.advanceBalance.toFixed(2)})`,
        }
      }
    }
    // await sql`BEGIN`

    const customerRows = await sql`
      SELECT id, name FROM customers
      WHERE id = ${customerId}
      LIMIT 1
    `

    if (customerRows.length === 0) {
      // await sql`ROLLBACK`
      return { success: false, message: "Customer not found" }
    }

    const customerName = String(customerRows[0].name || `Customer #${customerId}`)

    const saleIds = Array.isArray(targetSaleIds)
      ? targetSaleIds
      : targetSaleIds
        ? [targetSaleIds]
        : undefined

    const finalPaymentDate = ensureDateTime(paymentDate)

    const totalToAllocate = safePayment + safeAdvance

    const { allocations, remainingCredit, totalCogs, separatedShippingAmount } = await applyPaymentToSales({
      customerId,
      deviceId,
      userId,
      paymentAmount: totalToAllocate,
      paymentMethod,
      targetSaleIds: saleIds,
      paymentDate: finalPaymentDate,
    })

    const userNotes = notes?.trim() || ""

    // Deduct any courier/shipping amount that was separated into a dedicated shipping entry
    const netPaymentForProducts = Math.max(0, safePayment - (separatedShippingAmount || 0))
    let recordedTransactionId: number | undefined

    if (netPaymentForProducts > 0) {
      const transactionResult = await recordCustomerPayment({
        customerId,
        customerName,
        paymentAmount: netPaymentForProducts,
        costAmount: totalCogs,
        paymentMethod,
        allocations,
        deviceId,
        userId,
        paymentDate: finalPaymentDate,
        notes: userNotes || undefined,
      })

      if (!transactionResult.success) {
        console.error("Failed to record customer payment transaction:", transactionResult.error)
      } else {
        recordedTransactionId = transactionResult.transactionId
      }
    }

    if (safeAdvance > 0) {
      await sql`
        INSERT INTO customer_advance_ledger (customer_id, device_id, user_id, entry_type, amount, payment_method, notes)
        VALUES (${customerId}, ${deviceId}, ${userId}, 'used', ${safeAdvance}, ${paymentMethod}, ${userNotes || "Applied Advance Balance to due"})
      `
    }

    if (remainingCredit > 0) {
      await sql`
        INSERT INTO customer_advance_ledger (customer_id, device_id, user_id, entry_type, amount, payment_method, notes)
        VALUES (${customerId}, ${deviceId}, ${userId}, 'advance', ${remainingCredit}, ${paymentMethod}, ${userNotes || "Overpayment stored as Advance Balance"})
      `
    }

    // await sql`COMMIT`
    revalidatePath("/dashboard")

    return {
      success: true,
      message: "Payment collected successfully",
      data: {
        totalPaid: safePayment,
        advanceApplied: safeAdvance,
        allocations,
        remainingCredit,
        transactionId: recordedTransactionId,
        customerName,
      },
    }
  } catch (error) {
    // await sql`ROLLBACK`
    console.error("collectCustomerCredit error:", error)
    return {
      success: false,
      message: error instanceof Error ? error.message : `Payment processing failed: ${getLastError()?.message || "Unknown error"}`,
    }
  }
}

export async function ensureCustomerAdvanceTable() {
  await sql`
    CREATE TABLE IF NOT EXISTS customer_advance_ledger (
      id SERIAL PRIMARY KEY,
      customer_id INTEGER NOT NULL,
      device_id INTEGER NOT NULL,
      user_id INTEGER,
      entry_type VARCHAR(20) NOT NULL,
      amount NUMERIC(12, 2) NOT NULL,
      payment_method VARCHAR(50),
      sale_id INTEGER,
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `
}

export async function getCustomerAdvanceSummary(customerId: number, deviceId?: number) {
  resetConnectionState()
  try {
    await ensureCustomerAdvanceTable()
    const rows = deviceId
      ? await sql`
          SELECT
            COALESCE(SUM(CASE WHEN entry_type = 'advance' THEN amount ELSE 0 END), 0) AS original_advance,
            COALESCE(SUM(CASE WHEN entry_type = 'used' THEN amount ELSE 0 END), 0) AS advance_used,
            COALESCE(SUM(CASE WHEN entry_type = 'refund' THEN amount ELSE 0 END), 0) AS refunded_advance
          FROM customer_advance_ledger
          WHERE customer_id = ${customerId} AND device_id = ${deviceId}
        `
      : await sql`
          SELECT
            COALESCE(SUM(CASE WHEN entry_type = 'advance' THEN amount ELSE 0 END), 0) AS original_advance,
            COALESCE(SUM(CASE WHEN entry_type = 'used' THEN amount ELSE 0 END), 0) AS advance_used,
            COALESCE(SUM(CASE WHEN entry_type = 'refund' THEN amount ELSE 0 END), 0) AS refunded_advance
          FROM customer_advance_ledger
          WHERE customer_id = ${customerId}
        `

    const row = rows[0] || {}
    const originalAdvance = Number(row.original_advance || 0)
    const advanceUsed = Number(row.advance_used || 0)
    const refundedAdvance = Number(row.refunded_advance || 0)
    const advanceBalance = Math.max(originalAdvance - refundedAdvance - advanceUsed, 0)

    return {
      success: true as const,
      data: {
        originalAdvance,
        advanceUsed,
        refundedAdvance,
        advanceBalance,
      },
    }
  } catch (error) {
    console.error("getCustomerAdvanceSummary error:", error)
    return {
      success: false as const,
      message: "Failed to load customer Advance Balance",
      data: { originalAdvance: 0, advanceUsed: 0, refundedAdvance: 0, advanceBalance: 0 },
    }
  }
}

export async function recordCustomerAdvanceUsage(
  customerId: number,
  deviceId: number,
  userId: number,
  amount: number,
  saleId?: number,
  notes?: string,
) {
  if (!customerId || !deviceId || amount <= 0) {
    return { success: false as const, message: "Invalid Advance Balance usage parameters" }
  }
  resetConnectionState()
  try {
    await ensureCustomerAdvanceTable()
    const summaryRes = await getCustomerAdvanceSummary(customerId)
    if (!summaryRes.success || !summaryRes.data) {
      return { success: false as const, message: "Failed to verify Advance Balance" }
    }
    if (amount > summaryRes.data.advanceBalance + 0.001) {
      return {
        success: false as const,
        message: `Requested Advance Balance (${amount.toFixed(2)}) exceeds available Advance Balance (${summaryRes.data.advanceBalance.toFixed(2)})`,
      }
    }

    await sql`
      INSERT INTO customer_advance_ledger (customer_id, device_id, user_id, entry_type, amount, sale_id, notes)
      VALUES (${customerId}, ${deviceId}, ${userId}, 'used', ${amount}, ${saleId ?? null}, ${notes || "Applied Advance Balance to sale"})
    `
    return {
      success: true as const,
      remainingAdvanceBalance: Math.max(summaryRes.data.advanceBalance - amount, 0),
    }
  } catch (error) {
    console.error("recordCustomerAdvanceUsage error:", error)
    return { success: false as const, message: "Failed to apply Advance Balance" }
  }
}

export async function refundCustomerAdvance(
  customerId: number,
  refundAmount: number,
  userId: number,
  deviceId: number,
  paymentMethod = "Cash",
  notes?: string,
) {
  if (!customerId || !userId || !deviceId || refundAmount <= 0) {
    return { success: false as const, message: "Invalid refund parameters" }
  }
  resetConnectionState()
  try {
    await ensureCustomerAdvanceTable()
    const summaryRes = await getCustomerAdvanceSummary(customerId)
    if (!summaryRes.success || !summaryRes.data) {
      return { success: false as const, message: "Failed to verify Advance Balance" }
    }
    const { advanceBalance } = summaryRes.data
    if (refundAmount > advanceBalance + 0.001) {
      return {
        success: false as const,
        message: `Refund amount (${refundAmount.toFixed(2)}) cannot exceed available Advance Balance (${advanceBalance.toFixed(2)})`,
      }
    }

    await sql`
      INSERT INTO customer_advance_ledger (customer_id, device_id, user_id, entry_type, amount, payment_method, notes)
      VALUES (${customerId}, ${deviceId}, ${userId}, 'refund', ${refundAmount}, ${paymentMethod}, ${notes?.trim() || "Refunded Advance Balance to customer"})
    `

    const customerRows = await sql`SELECT name FROM customers WHERE id = ${customerId} LIMIT 1`
    const customerName = String(customerRows[0]?.name || `Customer #${customerId}`)
    const companyRows = await sql`SELECT COALESCE(company_id, id) AS company_id FROM devices WHERE id = ${deviceId} LIMIT 1`
    const companyId = Number(companyRows[0]?.company_id || deviceId)
    const description = `Customer Refund - ${customerName} - ${paymentMethod}`
    await sql`
      INSERT INTO financial_transactions (
        transaction_type, reference_type, reference_id,
        amount, received_amount, cost_amount, debit_amount, credit_amount,
        status, payment_method, description, notes, device_id, company_id, created_by, transaction_date
      ) VALUES (
        'customer_refund', 'customer', ${customerId},
        ${refundAmount}, 0, 0, ${refundAmount}, 0,
        'Completed', ${paymentMethod}, ${description}, ${notes?.trim() || "Refunded Advance Balance to customer"},
        ${deviceId}, ${companyId}, ${userId}, NOW()
      )
    `

    revalidatePath("/dashboard")
    return {
      success: true as const,
      message: "Advance Balance refunded successfully",
      data: {
        refundedAmount: refundAmount,
        remainingAdvanceBalance: Math.max(advanceBalance - refundAmount, 0),
      },
    }
  } catch (error) {
    console.error("refundCustomerAdvance error:", error)
    return { success: false as const, message: "Failed to refund Advance Balance" }
  }
}

export async function listCustomerPaymentsForCustomer(
  customerId: number,
  deviceId: number,
  userId: number,
): Promise<{ success: boolean; message?: string; data: CustomerPaymentListRow[] }> {
  if (!customerId || !deviceId || !userId) {
    return { success: false, message: "Missing required parameters", data: [] }
  }

  resetConnectionState()

  try {
    const rows = await sql`
      SELECT id, amount, payment_method, transaction_date, notes
      FROM financial_transactions
      WHERE transaction_type IN ('customer_payment', 'customer_refund')
        AND reference_id = ${customerId}
        AND device_id = ${deviceId}
        AND created_by = ${userId}
      ORDER BY transaction_date DESC, id DESC
    `

    const data: CustomerPaymentListRow[] = rows.map((row: any) => {
      const stored = parseStoredPaymentNotes(row.notes)
      let allocations: StoredAllocation[] = stored?.allocations || []

      // Fallback: Parse allocations from description if notes JSON wasn't available
      if (allocations.length === 0 && row.description) {
        const match = row.description.match(/\[(.*?)\]/)
        if (match && match[1]) {
          for (const part of match[1].split(",")) {
            const sMatch = part.match(/Sale\s*#(\d+)(?::\s*([0-9.]+))?/i)
            if (sMatch) {
              allocations.push({
                saleId: parseInt(sMatch[1], 10),
                allocatedAmount: sMatch[2] ? parseFloat(sMatch[2]) : 0,
              })
            }
          }
        }
      }

      return {
        id: row.id,
        amount: Number(row.amount) || 0,
        payment_method: row.payment_method || "Cash",
        transaction_date: row.transaction_date,
        user_notes: stored?.userNotes || "",
        allocations,
      }
    })

    return { success: true, data }
  } catch (error) {
    console.error("Error listing customer payments:", error)
    return {
      success: false,
      message: getLastError()?.message || "Failed to list customer payments",
      data: [],
    }
  }
}

export async function getCustomerPaymentById(paymentId: number) {
  try {
    const payment = await sql`
      SELECT *
      FROM financial_transactions
      WHERE id = ${paymentId}
        AND transaction_type = 'customer_payment'
      LIMIT 1
    `

    if (payment.length === 0) {
      return { success: false, message: "Payment not found", data: null }
    }

    const paymentRecord = payment[0]
    const stored = parseStoredPaymentNotes(paymentRecord.notes)
    const customerId = Number(paymentRecord.reference_id)

    let customerName = `Customer #${customerId}`
    const customerRows = await sql`SELECT name FROM customers WHERE id = ${customerId} LIMIT 1`
    if (customerRows.length > 0) {
      customerName = customerRows[0].name
    }

    return {
      success: true,
      data: {
        id: paymentRecord.id,
        customer_id: customerId,
        customer_name: customerName,
        amount: Number(paymentRecord.amount),
        payment_method: paymentRecord.payment_method || "Cash",
        payment_date: paymentRecord.transaction_date,
        user_notes: stored?.userNotes || "",
        allocations: stored?.allocations || [],
        device_id: paymentRecord.device_id,
        user_id: paymentRecord.created_by,
      },
    }
  } catch (error) {
    console.error("Error fetching customer payment:", error)
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to fetch customer payment",
      data: null,
    }
  }
}

async function reverseCustomerPaymentOnSales(params: {
  storedAllocations?: StoredAllocation[]
  paymentAmount: number
}) {
  if (params.storedAllocations?.length) {
    for (let i = params.storedAllocations.length - 1; i >= 0; i--) {
      const alloc = params.storedAllocations[i]
      await reverseSalePayment(alloc.saleId, alloc.allocatedAmount)
    }
    return
  }

  throw new Error("Cannot undo payment without stored sale allocations")
}

export async function deleteCustomerPayment(paymentId: number, deviceId: number, userId: number) {
  resetConnectionState()

  try {
    const paymentRows = await sql`
      SELECT *
      FROM financial_transactions
      WHERE id = ${paymentId}
        AND device_id = ${deviceId}
        AND transaction_type = 'customer_payment'
      LIMIT 1
    `

    if (paymentRows.length === 0) {
      return { success: false, message: "Payment not found" }
    }

    const payment = paymentRows[0]
    const stored = parseStoredPaymentNotes(payment.notes)
    const paymentAmount = Number(payment.amount || 0)

    // await sql`BEGIN`

    await reverseCustomerPaymentOnSales({
      storedAllocations: stored?.allocations,
      paymentAmount,
    })

    await sql`
      DELETE FROM financial_transactions
      WHERE id = ${paymentId} AND device_id = ${deviceId}
    `

    // await sql`COMMIT`
    revalidatePath("/dashboard")

    return { success: true, message: "Payment undone successfully" }
  } catch (error) {
    // await sql`ROLLBACK`
    console.error("Error deleting customer payment:", error)
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to undo payment",
    }
  }
}

export async function updateCustomerPayment(data: {
  paymentId: number
  amount: number
  paymentMethod: string
  paymentDate: Date
  notes?: string
  deviceId: number
  userId: number
}) {
  if (!data.paymentId || !data.deviceId || !data.userId) {
    return { success: false, message: "Missing required parameters" }
  }

  if (data.amount <= 0) {
    return { success: false, message: "Payment amount must be greater than zero" }
  }

  resetConnectionState()

  try {
    // await sql`BEGIN`

    const paymentRows = await sql`
      SELECT *
      FROM financial_transactions
      WHERE id = ${data.paymentId}
        AND device_id = ${data.deviceId}
        AND transaction_type = 'customer_payment'
      LIMIT 1
    `

    if (paymentRows.length === 0) {
      // await sql`ROLLBACK`
      return { success: false, message: "Payment not found" }
    }

    const payment = paymentRows[0]
    const stored = parseStoredPaymentNotes(payment.notes)
    const originalAmount = Number(payment.amount || 0)
    const customerId = Number(payment.reference_id)
    const amountDiff = Number((data.amount - originalAmount).toFixed(2))

    const customerRows = await sql`SELECT name FROM customers WHERE id = ${customerId} LIMIT 1`
    const customerName =
      customerRows.length > 0 ? customerRows[0].name : `Customer #${customerId}`

    let allocations: CustomerPaymentAllocation[] = stored?.allocations
      ? stored.allocations.map((allocation) => ({
          saleId: allocation.saleId,
          allocatedAmount: allocation.allocatedAmount,
          newStatus: "Completed",
          remainingBalance: 0,
        }))
      : []
    let totalCogs = Number(payment.cost_amount || 0)

    if (Math.abs(amountDiff) > 0.01) {
      if (!stored?.allocations?.length) {
        // await sql`ROLLBACK`
        return { success: false, message: "Cannot edit payment without stored sale allocations" }
      }

      await reverseCustomerPaymentOnSales({
        storedAllocations: stored.allocations,
        paymentAmount: originalAmount,
      })

      const applied = await applyPaymentToSales({
        customerId,
        deviceId: data.deviceId,
        userId: data.userId,
        paymentAmount: data.amount,
        paymentMethod: data.paymentMethod,
      })
      allocations = applied.allocations
      totalCogs = applied.totalCogs
    }

    const finalPaymentDate = new Date(
      data.paymentDate.getTime() - data.paymentDate.getTimezoneOffset() * 60000,
    )

    const storedNotes = JSON.stringify({
      v: 1,
      userNotes: data.notes?.trim() || "",
      allocations: allocations.map((a) => ({
        saleId: a.saleId,
        allocatedAmount: a.allocatedAmount,
      })),
    })

    const description = `Customer Payment - ${customerName} - ${data.paymentMethod} - ${allocations.length} sale(s) affected`

    await sql`
      UPDATE financial_transactions
      SET
        amount = ${data.amount},
        received_amount = ${data.amount},
        cost_amount = ${totalCogs},
        debit_amount = 0,
        credit_amount = ${data.amount},
        payment_method = ${data.paymentMethod},
        transaction_date = ${finalPaymentDate.toISOString()},
        notes = ${storedNotes},
        description = ${description},
        updated_at = NOW()
      WHERE id = ${data.paymentId}
        AND device_id = ${data.deviceId}
    `

    // await sql`COMMIT`
    revalidatePath("/dashboard")

    return { success: true, message: "Payment updated successfully" }
  } catch (error) {
    // await sql`ROLLBACK`
    console.error("Error updating customer payment:", error)
    return {
      success: false,
      message: error instanceof Error ? error.message : "Failed to update payment",
    }
  }
}
