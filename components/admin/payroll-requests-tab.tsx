"use client"

import React, { useState, useEffect } from "react"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import {
  Banknote,
  CheckCircle2,
  XCircle,
  Clock,
  DollarSign,
  UserCheck,
  Calendar,
  FileText,
  CreditCard,
  Plus,
  Loader2,
  Search,
  Filter,
  Check,
  X,
  AlertCircle,
  TrendingUp,
  Briefcase,
  Trash2,
  Phone,
  Pencil
} from "lucide-react"
import { useToast } from "@/components/ui/use-toast"
import { useConfirm } from "@/hooks/use-confirm"
import { notifyError, notifySuccess } from "@/lib/notifications"
import {
  getStaffPayrollSummary,
  createSalaryPayment,
  updateSalaryPaymentStatus,
  getSalaryPaymentHistory,
  paySalaryAdvanceDirectly,
  updateSalaryTransaction,
  deleteSalaryTransaction,
  getStaffAdvancesForMonth
} from "@/app/actions/salary-actions"
import {
  getStaffRequests,
  updateStaffRequestStatus,
  deleteSalaryAdvanceRequest
} from "@/app/actions/staff-request-actions"

interface PayrollRequestsTabProps {
  deviceId: number
  currency?: string
  initialSubTab?: "payroll" | "requests" | "history"
  globalMonth?: string
  globalStartDate?: string
  globalEndDate?: string
}

export default function PayrollRequestsTab({
  deviceId,
  currency = "INR",
  initialSubTab = "payroll",
  globalMonth,
  globalStartDate,
  globalEndDate,
}: PayrollRequestsTabProps) {
  const [activeSubTab, setActiveSubTab] = useState<"payroll" | "requests" | "history">(initialSubTab)
  const [filterMode, setFilterMode] = useState<"month" | "custom">(globalStartDate && globalEndDate ? "custom" : "month")
  const [selectedMonth, setSelectedMonth] = useState<string>(globalMonth || new Date().toISOString().slice(0, 7))
  const [startDate, setStartDate] = useState<string>(globalStartDate || "")
  const [endDate, setEndDate] = useState<string>(globalEndDate || "")
  
  // Sync if global props change (e.g. from global date filter or accounting tab)
  useEffect(() => {
    if (globalStartDate && globalEndDate) {
      setFilterMode("custom")
      setStartDate(globalStartDate)
      setEndDate(globalEndDate)
      if (globalMonth) setSelectedMonth(globalMonth)
    } else if (globalMonth) {
      setSelectedMonth(globalMonth)
    }
  }, [globalMonth, globalStartDate, globalEndDate])

  const [payrollSummary, setPayrollSummary] = useState<any>(null)
  const [isLoadingPayroll, setIsLoadingPayroll] = useState(true)

  // Salary Payment Modal state
  const [isPaySalaryOpen, setIsPaySalaryOpen] = useState(false)
  const [selectedStaffForPay, setSelectedStaffForPay] = useState<any>(null)
  const [payForm, setPayForm] = useState<{
    existingPaymentId?: number | null
    paymentMonth: string
    paymentDate: string
    baseSalary: number | string
    bonus: number | string
    advanceDeduction: number | string
    staffPurchaseDeduction: number | string
    otherDeductions: number | string
    paymentMethod: string
    referenceNumber: string
    notes: string
    status: string
  }>({
    existingPaymentId: null,
    paymentMonth: "",
    paymentDate: new Date().toISOString().split("T")[0],
    baseSalary: "",
    bonus: "",
    advanceDeduction: "",
    staffPurchaseDeduction: "",
    otherDeductions: "",
    paymentMethod: "Bank Transfer",
    referenceNumber: "",
    notes: "",
    status: "Approved"
  })
  const [isSubmittingPay, setIsSubmittingPay] = useState(false)

  // Transaction Details Edit & Delete Modal state
  const [selectedTransactionForEdit, setSelectedTransactionForEdit] = useState<any | null>(null)
  const [editTxForm, setEditTxForm] = useState<{
    paymentMonth: string
    paymentDate: string
    amount: number | string
    paymentMethod: string
    notes: string
    referenceNumber: string
  }>({
    paymentMonth: "",
    paymentDate: new Date().toISOString().split("T")[0],
    amount: "",
    paymentMethod: "Cash",
    notes: "",
    referenceNumber: ""
  })
  const [isSubmittingEditTx, setIsSubmittingEditTx] = useState(false)
  const [isDeletingTx, setIsDeletingTx] = useState(false)

  // Direct Pay Advance Modal state
  const [isPayAdvanceOpen, setIsPayAdvanceOpen] = useState(false)
  const [selectedStaffForAdvance, setSelectedStaffForAdvance] = useState<any>(null)
  const [advanceForm, setAdvanceForm] = useState({
    amount: "",
    paymentDate: new Date().toISOString().split("T")[0],
    paymentMonth: selectedMonth,
    paymentMethod: "Cash",
    notes: ""
  })
  const [isSubmittingAdvance, setIsSubmittingAdvance] = useState(false)

  // Requests state
  const [requests, setRequests] = useState<any[]>([])
  const [isLoadingRequests, setIsLoadingRequests] = useState(true)
  const [requestFilterType, setRequestFilterType] = useState<string>("all")
  const [requestFilterStatus, setRequestFilterStatus] = useState<string>("all")

  // Action Modal State for Requests
  const [actionModal, setActionModal] = useState<{
    isOpen: boolean
    request: any
    action: "Approved" | "Rejected" | "Paid"
    remarks: string
    paymentMethod?: string
    paymentMonth?: string
  }>({
    isOpen: false,
    request: null,
    action: "Approved",
    remarks: "",
    paymentMethod: "Cash",
    paymentMonth: selectedMonth
  })
  const [isSubmittingRequestAction, setIsSubmittingRequestAction] = useState(false)

  // History state
  const [history, setHistory] = useState<any[]>([])
  const [isLoadingHistory, setIsLoadingHistory] = useState(false)

  // Staff Payroll Details & History Modal state
  const [selectedStaffForDetails, setSelectedStaffForDetails] = useState<any | null>(null)
  const [staffHistory, setStaffHistory] = useState<any[]>([])
  const [isLoadingStaffHistory, setIsLoadingStaffHistory] = useState(false)

  const { toast } = useToast()
  const { confirm, ConfirmDialog } = useConfirm()

  // Load Payroll Summary
  const fetchPayroll = async (overrideMonth?: string, overrideStart?: string, overrideEnd?: string) => {
    if (!deviceId) return
    setIsLoadingPayroll(true)
    try {
      const activeMode = (overrideStart && overrideEnd) ? "custom" : filterMode
      const m = overrideMonth !== undefined ? overrideMonth : selectedMonth
      const s = overrideStart !== undefined ? overrideStart : (activeMode === "custom" ? startDate : undefined)
      const e = overrideEnd !== undefined ? overrideEnd : (activeMode === "custom" ? endDate : undefined)

      if (activeMode === "custom" && (!s || !e)) {
        setIsLoadingPayroll(false)
        return
      }

      const res = await getStaffPayrollSummary(deviceId, m, s, e)
      if (res.success) {
        setPayrollSummary(res.data)
      } else {
        notifyError(toast, res.message || "Failed to load payroll", "Error")
      }
    } catch (err: any) {
      notifyError(toast, err.message || "An error occurred", "Error")
    } finally {
      setIsLoadingPayroll(false)
    }
  }

  // Load Staff Requests
  const fetchRequests = async () => {
    if (!deviceId) return
    setIsLoadingRequests(true)
    try {
      const typeParam = requestFilterType === "all" ? undefined : requestFilterType
      const statusParam = requestFilterStatus === "all" ? undefined : requestFilterStatus
      const res = await getStaffRequests({ deviceId, requestType: typeParam, status: statusParam })
      if (res.success) {
        setRequests(res.data)
      }
    } catch (err) {
      console.error("Error loading requests:", err)
    } finally {
      setIsLoadingRequests(false)
    }
  }

  // Load History
  const fetchHistory = async () => {
    if (!deviceId) return
    setIsLoadingHistory(true)
    try {
      const res = await getSalaryPaymentHistory(deviceId)
      if (res.success) {
        setHistory(res.data)
      }
    } catch (err) {
      console.error("Error loading salary history:", err)
    } finally {
      setIsLoadingHistory(false)
    }
  }

  useEffect(() => {
    if (activeSubTab === "payroll") fetchPayroll()
    if (activeSubTab === "requests") fetchRequests()
    if (activeSubTab === "history") fetchHistory()
  }, [deviceId, selectedMonth, filterMode, startDate, endDate, activeSubTab, requestFilterType, requestFilterStatus])

  // Fetch individual staff transaction history
  const fetchStaffHistory = async (staffId: number) => {
    if (!deviceId || !staffId) return
    setIsLoadingStaffHistory(true)
    try {
      const res = await getSalaryPaymentHistory(deviceId, staffId)
      if (res.success) {
        setStaffHistory(res.data)
      } else {
        setStaffHistory([])
      }
    } catch (err) {
      console.error("Error loading staff salary history:", err)
      setStaffHistory([])
    } finally {
      setIsLoadingStaffHistory(false)
    }
  }

  // Open Staff Details Modal
  const handleOpenStaffDetails = (staff: any) => {
    setSelectedStaffForDetails(staff)
    fetchStaffHistory(staff.staffId)
  }

  // Keep selectedStaffForDetails updated when payroll summary updates
  useEffect(() => {
    if (selectedStaffForDetails && payrollSummary?.summary) {
      const updated = payrollSummary.summary.find((s: any) => s.staffId === selectedStaffForDetails.staffId)
      if (updated) {
        setSelectedStaffForDetails(updated)
      }
    }
  }, [payrollSummary])

  // Open Pay Modal for a staff member
  const handleOpenPayModal = (staff: any) => {
    setSelectedStaffForPay(staff)
    const initialMonth = staff.paymentDetails?.payment_month || (filterMode === "custom" && startDate ? startDate.slice(0, 7) : selectedMonth)
    setPayForm({
      existingPaymentId: staff.paymentDetails?.id || null,
      paymentMonth: initialMonth,
      paymentDate: staff.paymentDetails?.payment_date ? (staff.paymentDetails.payment_date instanceof Date ? staff.paymentDetails.payment_date.toISOString().split("T")[0] : String(staff.paymentDetails.payment_date).split("T")[0]) : new Date().toISOString().split("T")[0],
      baseSalary: Number(staff.baseSalary || 0) > 0 ? staff.baseSalary : "",
      bonus: staff.paymentDetails?.bonus && Number(staff.paymentDetails.bonus) > 0 ? staff.paymentDetails.bonus : "",
      advanceDeduction: Number(staff.advanceTaken || 0) > 0 ? staff.advanceTaken : (staff.paymentDetails?.advance_deduction && Number(staff.paymentDetails.advance_deduction) > 0 ? staff.paymentDetails.advance_deduction : ""),
      staffPurchaseDeduction: staff.paymentDetails?.staff_purchase_deduction && Number(staff.paymentDetails.staff_purchase_deduction) > 0 ? staff.paymentDetails.staff_purchase_deduction : "",
      otherDeductions: staff.paymentDetails?.other_deductions && Number(staff.paymentDetails.other_deductions) > 0 ? staff.paymentDetails.other_deductions : "",
      paymentMethod: staff.paymentDetails?.payment_method || "Bank Transfer",
      referenceNumber: staff.paymentDetails?.reference_number || "",
      notes: staff.paymentDetails?.notes || "",
      status: staff.paymentDetails?.status || "Approved"
    })
    setIsPaySalaryOpen(true)
  }

  // Handle Salary Month Change in Pay Salary Modal
  const handleSalaryMonthChange = async (newMonth: string) => {
    setPayForm(prev => ({ ...prev, paymentMonth: newMonth }))
    if (!selectedStaffForPay || !deviceId || !newMonth) return
    try {
      const res = await getStaffAdvancesForMonth(deviceId, selectedStaffForPay.staffId, newMonth)
      if (res.success) {
        setPayForm(prev => ({
          ...prev,
          advanceDeduction: res.totalAdvance > 0 ? res.totalAdvance : ""
        }))
      }
    } catch (err) {
      console.error("Failed to load advances for month:", err)
    }
  }

  // Open Transaction Details Edit & Delete Modal
  const handleOpenEditTransaction = (tx: any) => {
    setSelectedTransactionForEdit(tx)
    setEditTxForm({
      paymentMonth: tx.payment_month || (tx.payment_date ? tx.payment_date.slice(0, 7) : ""),
      paymentDate: tx.payment_date || new Date().toISOString().split("T")[0],
      amount: Number(tx.net_salary ?? tx.amount ?? 0) > 0 ? Number(tx.net_salary ?? tx.amount ?? 0) : "",
      paymentMethod: tx.payment_method || "Cash",
      notes: tx.remarks || tx.notes || "",
      referenceNumber: tx.reference_number || ""
    })
  }

  // Save edited transaction
  const handleSaveEditTransaction = async () => {
    if (!selectedTransactionForEdit || !deviceId) return
    const amt = Number(editTxForm.amount)
    if (isNaN(amt) || amt <= 0) {
      notifyError(toast, "Please enter a valid positive amount")
      return
    }

    setIsSubmittingEditTx(true)
    try {
      const res = await updateSalaryTransaction({
        id: selectedTransactionForEdit.id,
        deviceId,
        paymentDate: editTxForm.paymentDate,
        paymentMonth: editTxForm.paymentMonth || undefined,
        amount: amt,
        paymentMethod: editTxForm.paymentMethod,
        notes: editTxForm.notes,
        referenceNumber: editTxForm.referenceNumber
      })

      if (res.success) {
        notifySuccess(toast, res.message || "Transaction updated successfully", "Success")
        setSelectedTransactionForEdit(null)
        fetchPayroll()
        fetchHistory()
        fetchRequests()
        if (selectedStaffForDetails) {
          fetchStaffHistory(selectedStaffForDetails.staffId)
        }
      } else {
        notifyError(toast, res.message || "Failed to update transaction", "Error")
      }
    } catch (err: any) {
      notifyError(toast, err.message || "Failed to update transaction", "Error")
    } finally {
      setIsSubmittingEditTx(false)
    }
  }

  // Delete transaction with confirmation
  const handleDeleteTransaction = async () => {
    if (!selectedTransactionForEdit || !deviceId || isDeletingTx) return

    const tx = selectedTransactionForEdit
    const amtFormatted = formatCurr(Number(tx.net_salary ?? tx.amount ?? 0))
    const staffName = tx.staff_name || "Staff Member"

    const ok = await confirm({
      title: "Delete Payment Transaction?",
      description: `Are you sure you want to delete this ${tx.payment_type || "payment"} of ${amtFormatted} for ${staffName}? This will permanently remove the record from both Payroll history and the Accounts ledger. This cannot be undone.`,
      confirmLabel: "Delete Permanently",
      cancelLabel: "Cancel",
      destructive: true,
    })

    if (!ok) return

    setIsDeletingTx(true)
    try {
      const res = await deleteSalaryTransaction(tx.id, deviceId)
      if (res.success) {
        notifySuccess(toast, res.message || "Transaction deleted successfully", "Deleted")
        setSelectedTransactionForEdit(null)
        fetchPayroll()
        fetchHistory()
        fetchRequests()
        if (selectedStaffForDetails) {
          fetchStaffHistory(selectedStaffForDetails.staffId)
        }
      } else {
        notifyError(toast, res.message || "Failed to delete transaction", "Error")
      }
    } catch (err: any) {
      notifyError(toast, err.message || "Failed to delete transaction", "Error")
    } finally {
      setIsDeletingTx(false)
    }
  }

  // Open Pay Advance Modal for a staff member
  const handleOpenAdvanceModal = (staff: any) => {
    setSelectedStaffForAdvance(staff)
    setAdvanceForm({
      amount: "",
      paymentDate: new Date().toISOString().split("T")[0],
      paymentMonth: selectedMonth,
      paymentMethod: "Cash",
      notes: ""
    })
    setIsPayAdvanceOpen(true)
  }

  // Submit Direct Pay Advance
  const handlePayAdvanceSubmit = async () => {
    if (!selectedStaffForAdvance || !deviceId) return
    const amt = Number(advanceForm.amount)
    if (isNaN(amt) || amt <= 0) {
      notifyError(toast, "Please enter a valid advance amount")
      return
    }

    setIsSubmittingAdvance(true)
    try {
      const res = await paySalaryAdvanceDirectly({
        staffId: selectedStaffForAdvance.staffId,
        deviceId,
        amount: amt,
        paymentDate: advanceForm.paymentDate,
        paymentMonth: advanceForm.paymentMonth,
        paymentMethod: advanceForm.paymentMethod,
        notes: advanceForm.notes
      })

      if (res.success) {
        notifySuccess(toast, res.message || "Salary advance paid successfully", "Success")
        setIsPayAdvanceOpen(false)
        fetchPayroll()
        fetchRequests()
        fetchHistory()
        if (selectedStaffForDetails) {
          fetchStaffHistory(selectedStaffForDetails.staffId)
        }
      } else {
        notifyError(toast, res.message || "Failed to pay advance", "Error")
      }
    } catch (err: any) {
      notifyError(toast, err.message || "Failed to submit advance payment", "Error")
    } finally {
      setIsSubmittingAdvance(false)
    }
  }

  // Calculate Net Salary
  const netSalary = Math.max(
    0,
    Number(payForm.baseSalary || 0) +
      Number(payForm.bonus || 0) -
      Number(payForm.advanceDeduction || 0) -
      Number(payForm.staffPurchaseDeduction || 0) -
      Number(payForm.otherDeductions || 0)
  )

  // Submit Salary Payment
  const handlePaySalarySubmit = async () => {
    if (!selectedStaffForPay || !deviceId) return
    setIsSubmittingPay(true)
    try {
      const res = await createSalaryPayment({
        existingPaymentId: payForm.existingPaymentId || undefined,
        staffId: selectedStaffForPay.staffId,
        deviceId,
        paymentMonth: payForm.paymentMonth || (filterMode === "custom" && startDate ? startDate.slice(0, 7) : selectedMonth),
        paymentDate: payForm.paymentDate,
        baseSalary: Number(payForm.baseSalary),
        bonus: Number(payForm.bonus),
        advanceDeduction: Number(payForm.advanceDeduction),
        staffPurchaseDeduction: Number(payForm.staffPurchaseDeduction || 0),
        otherDeductions: Number(payForm.otherDeductions),
        netSalary,
        paymentMethod: payForm.paymentMethod,
        referenceNumber: payForm.referenceNumber,
        notes: payForm.notes,
        status: payForm.status
      })

      if (res.success) {
        notifySuccess(toast, res.message, "Success")
        setIsPaySalaryOpen(false)
        fetchPayroll()
        if (selectedStaffForDetails) {
          fetchStaffHistory(selectedStaffForDetails.staffId)
        }
      } else {
        notifyError(toast, res.message, "Error")
      }
    } catch (err: any) {
      notifyError(toast, err.message || "Failed to submit salary payment", "Error")
    } finally {
      setIsSubmittingPay(false)
    }
  }

  const [deletingRequestId, setDeletingRequestId] = useState<number | null>(null)

  const handleDeleteAdvance = async (req: any) => {
    if (deletingRequestId !== null) return
    const ok = await confirm({
      title: "Delete Salary Advance?",
      description: `${req.staff_name} - ${currency} ${Number(req.amount || 0).toFixed(2)} - Reason: ${req.reason || "-"} - Status: ${req.status}. Are you sure you want to delete this Salary Advance request? This cannot be undone.`,
      confirmLabel: "Delete",
      cancelLabel: "Cancel",
      destructive: true,
    })
    if (!ok) return
    setDeletingRequestId(req.id)
    try {
      const res = await deleteSalaryAdvanceRequest(req.id)
      if (res.success) {
        notifySuccess(toast, res.message, "Deleted")
      } else {
        notifyError(toast, res.message, "Cannot delete")
      }
      fetchRequests()
      fetchPayroll()
      if (selectedStaffForDetails) {
        fetchStaffHistory(selectedStaffForDetails.staffId)
      }
    } catch (err: any) {
      notifyError(toast, err.message || "Failed to delete request", "Error")
    } finally {
      setDeletingRequestId(null)
    }
  }

  // Submit Request Approval/Rejection
  const handleRequestActionSubmit = async () => {
    if (!actionModal.request) return
    setIsSubmittingRequestAction(true)
    try {
      const res = await updateStaffRequestStatus(
        actionModal.request.id,
        actionModal.action,
        actionModal.remarks,
        actionModal.action === "Paid" ? (actionModal.paymentMethod || "Cash") : undefined,
        actionModal.action === "Paid" && actionModal.request?.request_type === "salary_advance"
          ? (actionModal.paymentMonth || selectedMonth)
          : undefined
      )
      if (res.success) {
        notifySuccess(toast, res.message, "Success")
        setActionModal({ isOpen: false, request: null, action: "Approved", remarks: "", paymentMethod: "Cash" })
        fetchRequests()
        fetchPayroll()
        if (selectedStaffForDetails) {
          fetchStaffHistory(selectedStaffForDetails.staffId)
        }
      } else {
        notifyError(toast, res.message, "Error")
      }
    } catch (err: any) {
      notifyError(toast, err.message || "Failed to update request", "Error")
    } finally {
      setIsSubmittingRequestAction(false)
    }
  }

  const formatDateVal = (val: any): string => {
    if (!val) return "-"
    if (val instanceof Date) {
      return isNaN(val.getTime()) ? "-" : val.toLocaleDateString()
    }
    if (typeof val === "string") {
      const d = new Date(val)
      return isNaN(d.getTime()) ? val.split("T")[0] : d.toLocaleDateString()
    }
    return String(val)
  }

  const formatCurr = (amount: number) => {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "INR",
      maximumFractionDigits: 0
    }).format(amount).replace(/^[a-zA-Z]+/, (match) => match + " ")
  }

  return (
    <div className="space-y-6">
      {ConfirmDialog}
      {/* Top Header Controls */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-4 rounded-xl shadow-sm border">
        <div>
          <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
            <Briefcase className="h-5 w-5 text-blue-600" />
            Salary & Staff Requests Management
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage staff payroll, verify salary payments, approve advances, credit, and leave requests
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Tabs value={activeSubTab} onValueChange={(val: any) => setActiveSubTab(val)} className="w-auto">
            <TabsList className="bg-slate-100 p-1">
              <TabsTrigger value="payroll" className="text-xs font-semibold">
                <Banknote className="h-3.5 w-3.5 mr-1.5" />
                Payroll & Salaries
              </TabsTrigger>
              <TabsTrigger value="requests" className="text-xs font-semibold">
                <FileText className="h-3.5 w-3.5 mr-1.5" />
                Staff Requests
              </TabsTrigger>
              <TabsTrigger value="history" className="text-xs font-semibold">
                <Clock className="h-3.5 w-3.5 mr-1.5" />
                Payment History
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>

      {/* Subtab 1: Payroll & Salaries */}
      {activeSubTab === "payroll" && (
        <div className="space-y-6">
          {/* Controls & Summary Cards */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg border">
                <Button
                  type="button"
                  size="sm"
                  variant={filterMode === "month" ? "default" : "ghost"}
                  onClick={() => setFilterMode("month")}
                  className="h-7 text-xs font-semibold px-3"
                >
                  By Month
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={filterMode === "custom" ? "default" : "ghost"}
                  onClick={() => {
                    setFilterMode("custom")
                    if (!startDate || !endDate) {
                      const now = new Date()
                      const y = now.getFullYear()
                      const m = String(now.getMonth() + 1).padStart(2, "0")
                      setStartDate(`${y}-${m}-01`)
                      setEndDate(now.toISOString().split("T")[0])
                    }
                  }}
                  className="h-7 text-xs font-semibold px-3"
                >
                  Custom Range
                </Button>
              </div>

              {filterMode === "month" ? (
                <div className="flex items-center gap-2">
                  <Label className="text-xs font-bold text-slate-700">Select Month:</Label>
                  <Input
                    type="month"
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(e.target.value)}
                    className="w-44 text-xs font-medium h-8 bg-white"
                  />
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <Label className="text-xs font-bold text-slate-700">Date Range:</Label>
                  <Input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-36 text-xs font-medium h-8 bg-white"
                  />
                  <span className="text-xs text-slate-500 font-medium">to</span>
                  <Input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-36 text-xs font-medium h-8 bg-white"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card className="bg-gradient-to-br from-blue-500 to-indigo-600 text-white border-0 shadow-sm">
              <CardContent className="p-4">
                <div className="flex justify-between items-center">
                  <div>
                    <p className="text-xs text-blue-100 uppercase tracking-wider font-semibold">Total Base Salary Budget</p>
                    <h3 className="text-2xl font-extrabold mt-1">
                      {formatCurr(payrollSummary?.totalBaseSalary || 0)}
                    </h3>
                  </div>
                  <DollarSign className="h-8 w-8 text-blue-200 opacity-80" />
                </div>
              </CardContent>
            </Card>

            <Card className="bg-gradient-to-br from-emerald-500 to-teal-600 text-white border-0 shadow-sm">
              <CardContent className="p-4">
                <div className="flex justify-between items-center">
                  <div>
                    <p className="text-xs text-emerald-100 uppercase tracking-wider font-semibold">
                      Total Salary Paid ({filterMode === "custom" && startDate && endDate ? `${startDate} to ${endDate}` : selectedMonth})
                    </p>
                    <h3 className="text-2xl font-extrabold mt-1">
                      {formatCurr(payrollSummary?.totalPaid || 0)}
                    </h3>
                  </div>
                  <CheckCircle2 className="h-8 w-8 text-emerald-200 opacity-80" />
                </div>
              </CardContent>
            </Card>

            <Card className="bg-gradient-to-br from-amber-500 to-orange-600 text-white border-0 shadow-sm">
              <CardContent className="p-4">
                <div className="flex justify-between items-center">
                  <div>
                    <p className="text-xs text-amber-100 uppercase tracking-wider font-semibold">
                      Advances Taken ({filterMode === "custom" && startDate && endDate ? `${startDate} to ${endDate}` : selectedMonth})
                    </p>
                    <h3 className="text-2xl font-extrabold mt-1">
                      {formatCurr(payrollSummary?.totalAdvances || 0)}
                    </h3>
                  </div>
                  <CreditCard className="h-8 w-8 text-amber-200 opacity-80" />
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Payroll Table */}
          <Card>
            <CardHeader className="py-4 border-b">
              <CardTitle className="text-base font-semibold">
                Staff Payroll for {filterMode === "custom" && startDate && endDate ? `${startDate} to ${endDate}` : selectedMonth}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              {isLoadingPayroll ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="h-6 w-6 animate-spin text-blue-600 mr-2" />
                  <span className="text-sm font-medium text-slate-600">Loading payroll details...</span>
                </div>
              ) : payrollSummary?.summary?.length === 0 ? (
                <div className="text-center py-12 text-slate-500 text-sm">No active staff found for this branch.</div>
              ) : (
                <table className="w-full text-left text-sm border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b text-xs uppercase text-slate-500 font-semibold">
                      <th className="p-3">Staff Name</th>
                      <th className="p-3">Position</th>
                      <th className="p-3">Base Salary</th>
                      <th className="p-3">Advance Taken</th>
                      <th className="p-3">Status</th>
                      <th className="p-3">Paid Net Salary</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {payrollSummary?.summary?.map((staff: any) => (
                      <tr
                        key={staff.staffId}
                        onClick={() => handleOpenStaffDetails(staff)}
                        className="cursor-pointer hover:bg-slate-50 transition-colors group"
                      >
                        <td className="p-3">
                          <p className="font-semibold text-slate-900 group-hover:text-blue-600 transition-colors">{staff.name}</p>
                          <p className="text-xs text-slate-500">{staff.phone}</p>
                        </td>
                        <td className="p-3 text-slate-700 font-medium">{staff.position}</td>
                        <td className="p-3 font-semibold text-slate-900">{formatCurr(staff.baseSalary)}</td>
                        <td className="p-3 text-amber-700 font-medium">{formatCurr(staff.advanceTaken)}</td>
                        <td className="p-3">
                          {staff.paymentStatus === "Approved" || staff.paymentStatus === "Paid" ? (
                            <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">
                              <CheckCircle2 className="h-3 w-3 mr-1" /> Paid / Approved
                            </Badge>
                          ) : staff.paymentStatus === "Pending Verification" ? (
                            <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">
                              <Clock className="h-3 w-3 mr-1" /> Pending Approval
                            </Badge>
                          ) : (
                            <Badge className="bg-slate-100 text-slate-700 hover:bg-slate-100">Unpaid</Badge>
                          )}
                        </td>
                        <td className="p-3 font-bold text-slate-900">
                          {staff.paidAmount > 0 ? formatCurr(staff.paidAmount) : "-"}
                        </td>
                        <td className="p-3 text-right">
                          <div className="flex items-center justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleOpenAdvanceModal(staff)
                              }}
                              className="h-8 text-xs border-amber-300 text-amber-800 hover:bg-amber-50"
                            >
                              <CreditCard className="h-3.5 w-3.5 mr-1 text-amber-600" />
                              Pay Advance
                            </Button>
                            <Button
                              size="sm"
                              variant={staff.paymentStatus === "Unpaid" ? "default" : "outline"}
                              onClick={(e) => {
                                e.stopPropagation()
                                handleOpenPayModal(staff)
                              }}
                              className="h-8 text-xs"
                            >
                              <Banknote className="h-3.5 w-3.5 mr-1" />
                              {staff.paymentStatus === "Unpaid" ? "Pay Salary" : "Edit / Manage"}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Subtab 2: Staff Requests */}
      {activeSubTab === "requests" && (
        <div className="space-y-6">
          {/* Filters */}
          <div className="flex flex-wrap gap-4 items-center justify-between bg-white p-4 rounded-xl border">
            <div className="flex items-center gap-3">
              <Filter className="h-4 w-4 text-slate-500" />
              <div className="flex items-center gap-2">
                <Label className="text-xs font-semibold">Type:</Label>
                <Select value={requestFilterType} onValueChange={setRequestFilterType}>
                  <SelectTrigger className="w-40 text-xs">
                    <SelectValue placeholder="All Types" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Types</SelectItem>
                    <SelectItem value="salary_advance">Salary Advance</SelectItem>
                    <SelectItem value="credit_request">Credit Request</SelectItem>
                    <SelectItem value="leave_request">Leave Request</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center gap-2">
                <Label className="text-xs font-semibold">Status:</Label>
                <Select value={requestFilterStatus} onValueChange={setRequestFilterStatus}>
                  <SelectTrigger className="w-36 text-xs">
                    <SelectValue placeholder="All Statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Statuses</SelectItem>
                    <SelectItem value="Pending">Pending</SelectItem>
                    <SelectItem value="Approved">Approved</SelectItem>
                    <SelectItem value="Paid">Paid</SelectItem>
                    <SelectItem value="Rejected">Rejected</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={fetchRequests} className="text-xs">
              Refresh Requests
            </Button>
          </div>

          {/* Requests Table */}
          <Card>
            <CardContent className="p-0 overflow-x-auto">
              {isLoadingRequests ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="h-6 w-6 animate-spin text-blue-600 mr-2" />
                  <span className="text-sm font-medium text-slate-600">Loading staff requests...</span>
                </div>
              ) : requests.length === 0 ? (
                <div className="text-center py-12 text-slate-500 text-sm">No staff requests found matching filters.</div>
              ) : (
                <table className="w-full text-left text-sm border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b text-xs uppercase text-slate-500 font-semibold">
                      <th className="p-3">Date</th>
                      <th className="p-3">Staff Name</th>
                      <th className="p-3">Request Type</th>
                      <th className="p-3">Details / Amount</th>
                      <th className="p-3">Reason</th>
                      <th className="p-3">Status</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {requests.map((req: any) => (
                      <tr key={req.id} className="hover:bg-slate-50 transition-colors">
                        <td className="p-3 text-xs text-slate-500">
                          {formatDateVal(req.created_at)}
                        </td>
                        <td className="p-3">
                          <p className="font-semibold text-slate-900">{req.staff_name}</p>
                          <p className="text-xs text-slate-500">{req.position}</p>
                        </td>
                        <td className="p-3">
                          {req.request_type === "salary_advance" && (
                            <Badge variant="outline" className="border-amber-300 text-amber-800 bg-amber-50">
                              💵 Salary Advance
                            </Badge>
                          )}
                          {req.request_type === "credit_request" && (
                            <Badge variant="outline" className="border-purple-300 text-purple-800 bg-purple-50">
                              💳 Credit Request
                            </Badge>
                          )}
                          {req.request_type === "leave_request" && (
                            <Badge variant="outline" className="border-blue-300 text-blue-800 bg-blue-50">
                              📅 Leave ({req.leave_type || "Leave"})
                            </Badge>
                          )}
                        </td>
                        <td className="p-3 font-semibold text-slate-900">
                          {req.request_type === "leave_request" ? (
                            <span className="text-xs font-medium text-slate-700">
                              {formatDateVal(req.start_date)} to {formatDateVal(req.end_date)}
                            </span>
                          ) : (
                            formatCurr(req.amount || 0)
                          )}
                        </td>
                        <td className="p-3 text-slate-600 text-xs max-w-xs truncate" title={req.reason}>
                          {req.reason}
                        </td>
                        <td className="p-3">
                          {req.status === "Approved" && (
                            <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100">Approved</Badge>
                          )}
                          {req.status === "Paid" && (
                            <Badge className="bg-blue-100 text-blue-800 hover:bg-blue-100">Paid</Badge>
                          )}
                          {req.status === "Pending" && (
                            <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">Pending</Badge>
                          )}
                          {req.status === "Rejected" && (
                            <Badge className="bg-red-100 text-red-800 hover:bg-red-100">Rejected</Badge>
                          )}
                        </td>
                        <td className="p-3 text-right">
                          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:flex-nowrap">
                          {req.status === "Pending" && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs border-emerald-500 text-emerald-700 hover:bg-emerald-50"
                                onClick={() => setActionModal({ isOpen: true, request: req, action: "Approved", remarks: "" })}
                              >
                                <Check className="h-3.5 w-3.5 mr-1" /> Approve
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs border-red-300 text-red-700 hover:bg-red-50"
                                onClick={() => setActionModal({ isOpen: true, request: req, action: "Rejected", remarks: "" })}
                              >
                                <X className="h-3.5 w-3.5 mr-1" /> Reject
                              </Button>
                            </>
                          )}
                          {req.status === "Approved" && req.request_type === "salary_advance" && (
                            <Button
                              size="sm"
                              className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                              onClick={() => setActionModal({ isOpen: true, request: req, action: "Paid", remarks: "", paymentMethod: "Cash", paymentMonth: req.payment_month || selectedMonth })}
                            >
                              <Banknote className="h-3.5 w-3.5 mr-1" /> Mark Paid
                            </Button>
                          )}
                          {req.request_type === "salary_advance" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={deletingRequestId === req.id || !["Pending", "Rejected"].includes(req.status)}
                              title={
                                ["Pending", "Rejected"].includes(req.status)
                                  ? "Delete this Salary Advance request"
                                  : `A ${req.status} Salary Advance has accounting records and cannot be deleted`
                              }
                              className="h-7 text-xs border-red-300 text-red-700 hover:bg-red-50"
                              onClick={() => handleDeleteAdvance(req)}
                            >
                              <Trash2 className="h-3.5 w-3.5 mr-1" /> Delete
                            </Button>
                          )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Subtab 3: Payment History */}
      {activeSubTab === "history" && (
        <Card>
          <CardHeader className="py-4 border-b">
            <CardTitle className="text-base font-semibold">Historical Salary Payments</CardTitle>
          </CardHeader>
          <CardContent className="p-0 overflow-x-auto">
            {isLoadingHistory ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-blue-600 mr-2" />
                <span className="text-sm font-medium text-slate-600">Loading history...</span>
              </div>
            ) : history.length === 0 ? (
              <div className="text-center py-12 text-slate-500 text-sm">No payment history found.</div>
            ) : (
              <table className="w-full text-left text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b text-xs uppercase text-slate-500 font-semibold">
                    <th className="p-3">Payment Date</th>
                    <th className="p-3">Payment Type</th>
                    <th className="p-3">Staff Name</th>
                    <th className="p-3">Month</th>
                    <th className="p-3">Details / Notes</th>
                    <th className="p-3">Net Paid</th>
                    <th className="p-3">Method</th>
                    <th className="p-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {history.map((pmt: any) => {
                    const isAdvance = pmt.payment_type?.includes("Advance") || pmt.id?.toString().startsWith("req_")
                    return (
                      <tr
                        key={pmt.id}
                        onClick={() => handleOpenEditTransaction(pmt)}
                        className="cursor-pointer hover:bg-slate-50 transition-colors group"
                      >
                        <td className="p-3 text-xs text-slate-600">
                          {formatDateVal(pmt.payment_date)}
                        </td>
                        <td className="p-3">
                          {isAdvance ? (
                            <Badge variant="outline" className="border-amber-300 text-amber-800 bg-amber-50 text-[11px] font-semibold">
                              💵 {pmt.payment_type || "Salary Advance"}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="border-emerald-300 text-emerald-800 bg-emerald-50 text-[11px] font-semibold">
                              💼 Regular Salary
                            </Badge>
                          )}
                        </td>
                        <td className="p-3">
                          <p className="font-semibold text-slate-900 group-hover:text-blue-600 transition-colors">{pmt.staff_name}</p>
                          {pmt.position && <p className="text-xs text-slate-500">{pmt.position}</p>}
                        </td>
                        <td className="p-3 text-xs font-medium text-slate-700">{pmt.payment_month || "-"}</td>
                        <td className="p-3 text-xs text-slate-600 max-w-[220px] truncate" title={pmt.remarks || pmt.notes || ""}>
                          {isAdvance ? (
                            <span>{pmt.remarks || pmt.notes || "Salary advance payout"}</span>
                          ) : (
                            <span>
                              Base: {formatCurr(pmt.base_salary)}
                              {Number(pmt.bonus || 0) > 0 && ` | +Bonus: ${formatCurr(pmt.bonus)}`}
                              {(Number(pmt.advance_deduction || 0) > 0 || Number(pmt.other_deductions || 0) > 0) &&
                                ` | -Ded: ${formatCurr(Number(pmt.advance_deduction || 0) + Number(pmt.other_deductions || 0))}`}
                            </span>
                          )}
                        </td>
                        <td className="p-3 font-bold text-slate-900">
                          {formatCurr(Number(pmt.net_salary ?? pmt.amount ?? 0))}
                        </td>
                        <td className="p-3 text-xs text-slate-600">{pmt.payment_method || "Cash"}</td>
                        <td className="p-3">
                          <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200">
                            {pmt.status || "Paid"}
                          </Badge>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      )}

      {/* Pay Salary Modal */}
      <Dialog open={isPaySalaryOpen} onOpenChange={setIsPaySalaryOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-slate-900">
              <Banknote className="h-5 w-5 text-emerald-600" />
              Pay Salary - {selectedStaffForPay?.name}
            </DialogTitle>
            <DialogDescription>
              Process salary payment for {payForm.paymentMonth || selectedMonth}. An expense entry under &apos;Salary &amp; Wages&apos; will be logged.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs font-semibold">Salary Month *</Label>
                <Input
                  type="month"
                  value={payForm.paymentMonth}
                  onChange={(e) => handleSalaryMonthChange(e.target.value)}
                  className="text-xs"
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">Payment Date *</Label>
                <Input
                  type="date"
                  value={payForm.paymentDate}
                  onChange={(e) => setPayForm({ ...payForm, paymentDate: e.target.value })}
                  className="text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs font-semibold">Base Salary ({currency})</Label>
                <Input
                  type="number"
                  value={payForm.baseSalary}
                  onChange={(e) => setPayForm({ ...payForm, baseSalary: e.target.value })}
                  placeholder="0"
                  className="text-xs font-semibold"
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">Bonus ({currency})</Label>
                <Input
                  type="number"
                  value={payForm.bonus}
                  onChange={(e) => setPayForm({ ...payForm, bonus: e.target.value })}
                  placeholder="0"
                  className="text-xs text-emerald-700"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <Label className="text-xs font-semibold">Advance Deduction ({currency})</Label>
                <Input
                  type="number"
                  value={payForm.advanceDeduction}
                  onChange={(e) => setPayForm({ ...payForm, advanceDeduction: e.target.value })}
                  placeholder="0"
                  className="text-xs text-amber-700 font-semibold"
                />
              </div>
              <div>
                <div className="flex justify-between items-center">
                  <Label className="text-xs font-semibold">Staff Purchase ({currency})</Label>
                </div>
                <Input
                  type="number"
                  value={payForm.staffPurchaseDeduction}
                  onChange={(e) => {
                    const val = Number(e.target.value) || 0
                    const maxVal = Number(selectedStaffForPay?.staffPurchaseOutstanding || 0)
                    if (maxVal > 0 && val > maxVal) {
                      notifyError(toast, `Maximum available staff purchase deduction is ${formatCurr(maxVal)}`)
                      setPayForm({ ...payForm, staffPurchaseDeduction: maxVal })
                    } else {
                      setPayForm({ ...payForm, staffPurchaseDeduction: e.target.value })
                    }
                  }}
                  placeholder={selectedStaffForPay?.staffPurchaseOutstanding ? `Max ${selectedStaffForPay.staffPurchaseOutstanding}` : "0"}
                  className="text-xs text-purple-700 font-semibold"
                />
                {Number(selectedStaffForPay?.staffPurchaseOutstanding || 0) > 0 && (
                  <p className="text-[10px] text-purple-600 mt-0.5 font-medium truncate" title={`Max: ${formatCurr(selectedStaffForPay.staffPurchaseOutstanding)}`}>
                    Max: {formatCurr(selectedStaffForPay.staffPurchaseOutstanding)}
                  </p>
                )}
              </div>
              <div>
                <Label className="text-xs font-semibold">Other Deductions ({currency})</Label>
                <Input
                  type="number"
                  value={payForm.otherDeductions}
                  onChange={(e) => setPayForm({ ...payForm, otherDeductions: e.target.value })}
                  placeholder="0"
                  className="text-xs text-red-700 font-semibold"
                />
              </div>
            </div>

            <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-lg flex justify-between items-center">
              <span className="text-xs font-bold text-emerald-800">Calculated Net Payable Salary:</span>
              <span className="text-xl font-extrabold text-emerald-900">{formatCurr(netSalary)}</span>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs font-semibold">Payment Method</Label>
                <Select
                  value={payForm.paymentMethod}
                  onValueChange={(val) => setPayForm({ ...payForm, paymentMethod: val })}
                >
                  <SelectTrigger className="text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Bank Transfer">Bank Transfer</SelectItem>
                    <SelectItem value="Cash">Cash</SelectItem>
                    <SelectItem value="UPI">UPI</SelectItem>
                    <SelectItem value="Cheque">Cheque</SelectItem>
                    <SelectItem value="Online Transfer">Online Transfer</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs font-semibold">Ref / Trans #</Label>
                <Input
                  placeholder="Optional reference #"
                  value={payForm.referenceNumber}
                  onChange={(e) => setPayForm({ ...payForm, referenceNumber: e.target.value })}
                  className="text-xs"
                />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold">Notes / Remarks</Label>
              <Textarea
                placeholder="Add any notes regarding this salary payout..."
                value={payForm.notes}
                onChange={(e) => setPayForm({ ...payForm, notes: e.target.value })}
                className="text-xs h-16"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setIsPaySalaryOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={handlePaySalarySubmit} disabled={isSubmittingPay}>
              {isSubmittingPay && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Confirm Salary Payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Direct Pay Advance Modal */}
      <Dialog open={isPayAdvanceOpen} onOpenChange={setIsPayAdvanceOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-slate-900">
              <CreditCard className="h-5 w-5 text-amber-600" />
              Pay Advance - {selectedStaffForAdvance?.name}
            </DialogTitle>
            <DialogDescription>
              Directly pay a salary advance. This payout will be logged as an expense under 'Salary & Wages' and tracked for monthly salary deduction.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="bg-slate-50 p-3 rounded-lg text-xs space-y-1.5 border border-slate-200">
              <div className="flex justify-between items-center">
                <span className="font-semibold text-slate-600">Staff Position:</span>
                <span className="font-medium text-slate-900">{selectedStaffForAdvance?.position || "Staff"}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="font-semibold text-slate-600">Base Salary:</span>
                <span className="font-bold text-slate-900">{formatCurr(selectedStaffForAdvance?.baseSalary || 0)}</span>
              </div>
              {Number(selectedStaffForAdvance?.advanceTaken || 0) > 0 && (
                <div className="flex justify-between items-center pt-1 border-t border-slate-200">
                  <span className="font-semibold text-amber-700">Current Advances Taken:</span>
                  <span className="font-bold text-amber-800">{formatCurr(selectedStaffForAdvance?.advanceTaken || 0)}</span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs font-semibold">Advance Amount ({currency}) *</Label>
                <Input
                  type="number"
                  placeholder="e.g. 500"
                  value={advanceForm.amount}
                  onChange={(e) => setAdvanceForm({ ...advanceForm, amount: e.target.value })}
                  className="text-xs font-bold text-slate-900 mt-1"
                  autoFocus
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">Payment Date *</Label>
                <Input
                  type="date"
                  value={advanceForm.paymentDate}
                  onChange={(e) => setAdvanceForm({ ...advanceForm, paymentDate: e.target.value })}
                  className="text-xs mt-1"
                />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold">Salary Month *</Label>
              <Input
                type="month"
                value={advanceForm.paymentMonth}
                onChange={(e) => setAdvanceForm({ ...advanceForm, paymentMonth: e.target.value })}
                className="text-xs mt-1"
              />
            </div>

            <div>
              <Label className="text-xs font-semibold">Payment Method</Label>
              <Select
                value={advanceForm.paymentMethod}
                onValueChange={(val) => setAdvanceForm({ ...advanceForm, paymentMethod: val })}
              >
                <SelectTrigger className="text-xs mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Cash">Cash</SelectItem>
                  <SelectItem value="Bank Transfer">Bank Transfer</SelectItem>
                  <SelectItem value="UPI">UPI</SelectItem>
                  <SelectItem value="Cheque">Cheque</SelectItem>
                  <SelectItem value="Online Transfer">Online Transfer</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="text-xs font-semibold">Note / Remarks</Label>
              <Textarea
                placeholder="Enter note or reason for advance payment (e.g. Festival advance, emergency medical...)"
                value={advanceForm.notes}
                onChange={(e) => setAdvanceForm({ ...advanceForm, notes: e.target.value })}
                className="text-xs h-20 mt-1"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setIsPayAdvanceOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              className="bg-amber-600 hover:bg-amber-700 text-white"
              onClick={handlePayAdvanceSubmit}
              disabled={isSubmittingAdvance || !advanceForm.amount || Number(advanceForm.amount) <= 0}
            >
              {isSubmittingAdvance && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              <Banknote className="h-3.5 w-3.5 mr-1" />
              Confirm Pay Advance
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Staff Request Action Modal */}
      <Dialog open={actionModal.isOpen} onOpenChange={(open) => setActionModal({ ...actionModal, isOpen: open })}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {actionModal.action} Request - {actionModal.request?.staff_name}
            </DialogTitle>
            <DialogDescription>
              {actionModal.action === "Approved" && "Approve this request. If leave, attendance will be updated automatically."}
              {actionModal.action === "Paid" && "Mark salary advance as paid and log cash out."}
              {actionModal.action === "Rejected" && "Reject this staff request."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="bg-slate-50 p-3 rounded-lg text-xs space-y-1 border">
              <p>
                <span className="font-semibold text-slate-700">Type:</span>{" "}
                <span className="font-medium text-slate-900">
                  {actionModal.request?.request_type === "credit_request"
                    ? "Staff Purchase Request"
                    : actionModal.request?.request_type === "salary_advance"
                    ? "Salary Advance"
                    : actionModal.request?.request_type === "leave_request"
                    ? `Leave Request (${actionModal.request?.leave_type || "Casual"})`
                    : (actionModal.request?.request_type || "")
                        .replace(/_/g, " ")
                        .replace(/\b\w/g, (c: string) => c.toUpperCase())}
                </span>
              </p>
              <p>
                <span className="font-semibold text-slate-700">Reason:</span>{" "}
                <span className="text-slate-900">{actionModal.request?.reason || "-"}</span>
              </p>
              {Number(actionModal.request?.amount || 0) > 0 && (
                <p>
                  <span className="font-semibold text-slate-700">Amount:</span>{" "}
                  <span className="font-bold text-slate-900">{formatCurr(actionModal.request?.amount)}</span>
                </p>
              )}
            </div>

            {actionModal.action === "Paid" && (
              <>
                {actionModal.request?.request_type === "salary_advance" && (
                  <div>
                    <Label className="text-xs font-semibold">Salary Month *</Label>
                    <Input
                      type="month"
                      value={actionModal.paymentMonth || selectedMonth}
                      onChange={(e) => setActionModal({ ...actionModal, paymentMonth: e.target.value })}
                      className="text-xs h-8 mt-1"
                    />
                  </div>
                )}
                <div>
                  <Label className="text-xs font-semibold">Payment Method</Label>
                  <Select
                    value={actionModal.paymentMethod || "Cash"}
                    onValueChange={(val) => setActionModal({ ...actionModal, paymentMethod: val })}
                  >
                    <SelectTrigger className="text-xs h-8 mt-1">
                      <SelectValue placeholder="Select payment method" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Cash">Cash</SelectItem>
                      <SelectItem value="Bank Transfer">Bank Transfer</SelectItem>
                      <SelectItem value="Card">Card</SelectItem>
                      <SelectItem value="UPI">UPI</SelectItem>
                      <SelectItem value="Cheque">Cheque</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </>
            )}

            <div>
              <Label className="text-xs font-semibold">Admin Remarks / Notes</Label>
              <Textarea
                placeholder="Enter remarks for the staff member..."
                value={actionModal.remarks}
                onChange={(e) => setActionModal({ ...actionModal, remarks: e.target.value })}
                className="text-xs h-20"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setActionModal({ ...actionModal, isOpen: false })}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant={actionModal.action === "Rejected" ? "destructive" : "default"}
              onClick={handleRequestActionSubmit}
              disabled={isSubmittingRequestAction}
            >
              {isSubmittingRequestAction && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Confirm {actionModal.action}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Staff Payroll Details & Transaction History Modal */}
      <Dialog
        open={!!selectedStaffForDetails}
        onOpenChange={(open) => {
          if (!open) setSelectedStaffForDetails(null)
        }}
      >
        <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col p-0 overflow-hidden">
          {/* Header */}
          <DialogHeader className="p-6 pb-4 border-b bg-slate-50/50">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <DialogTitle className="flex items-center gap-2 text-lg font-bold text-slate-900">
                  <UserCheck className="h-5 w-5 text-blue-600" />
                  <span>{selectedStaffForDetails?.name}</span>
                  <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-slate-200 text-slate-700">
                    {selectedStaffForDetails?.position || "Staff"}
                  </span>
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
                  {selectedStaffForDetails?.phone && (
                    <span className="flex items-center gap-1">
                      <Phone className="h-3 w-3 text-slate-400" />
                      {selectedStaffForDetails.phone}
                    </span>
                  )}
                  <span>
                    Period:{" "}
                    <strong className="text-slate-700">
                      {filterMode === "custom" && startDate && endDate
                        ? `${startDate} to ${endDate}`
                        : selectedMonth}
                    </strong>
                  </span>
                </DialogDescription>
              </div>

              {/* Action Buttons inside Modal */}
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => handleOpenAdvanceModal(selectedStaffForDetails)}
                  className="h-8 text-xs border-amber-300 text-amber-800 hover:bg-amber-50"
                >
                  <CreditCard className="h-3.5 w-3.5 mr-1.5 text-amber-600" />
                  Pay Advance
                </Button>
                <Button
                  size="sm"
                  variant={selectedStaffForDetails?.paymentStatus === "Unpaid" ? "default" : "outline"}
                  onClick={() => handleOpenPayModal(selectedStaffForDetails)}
                  className="h-8 text-xs"
                >
                  <Banknote className="h-3.5 w-3.5 mr-1.5" />
                  {selectedStaffForDetails?.paymentStatus === "Unpaid" ? "Pay Salary" : "Edit / Manage"}
                </Button>
              </div>
            </div>
          </DialogHeader>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto p-6 space-y-6">
            {/* 1. Current Period Salary Details */}
            <div>
              <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2.5">
                Salary & Deductions ({filterMode === "custom" ? "Selected Range" : selectedMonth})
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200">
                  <span className="text-xs text-slate-500 font-medium">Base Salary</span>
                  <p className="text-base font-bold text-slate-900 mt-1">
                    {formatCurr(selectedStaffForDetails?.baseSalary || 0)}
                  </p>
                </div>

                <div className="p-3.5 bg-amber-50/60 rounded-xl border border-amber-200/80">
                  <span className="text-xs text-amber-700 font-medium">Advance Taken</span>
                  <p className="text-base font-bold text-amber-800 mt-1">
                    {formatCurr(selectedStaffForDetails?.advanceTaken || 0)}
                  </p>
                </div>

                <div className="p-3.5 bg-purple-50/60 rounded-xl border border-purple-200/80">
                  <span className="text-xs text-purple-700 font-medium">Store Credit Balance</span>
                  <p className="text-base font-bold text-purple-800 mt-1">
                    {formatCurr(selectedStaffForDetails?.staffPurchaseOutstanding || 0)}
                  </p>
                </div>

                <div className="p-3.5 bg-emerald-50/60 rounded-xl border border-emerald-200/80">
                  <span className="text-xs text-emerald-700 font-medium">Net Paid Salary</span>
                  <div className="flex items-center gap-1.5 mt-1">
                    <p className="text-base font-bold text-emerald-800">
                      {selectedStaffForDetails?.paidAmount > 0
                        ? formatCurr(selectedStaffForDetails.paidAmount)
                        : "-"}
                    </p>
                    {selectedStaffForDetails?.paymentStatus === "Approved" || selectedStaffForDetails?.paymentStatus === "Paid" ? (
                      <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100 text-[10px] px-1.5 py-0 h-4">
                        Paid
                      </Badge>
                    ) : selectedStaffForDetails?.paymentStatus === "Pending Verification" ? (
                      <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100 text-[10px] px-1.5 py-0 h-4">
                        Pending
                      </Badge>
                    ) : (
                      <Badge className="bg-slate-200 text-slate-700 hover:bg-slate-200 text-[10px] px-1.5 py-0 h-4">
                        Unpaid
                      </Badge>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* 2. Full Transaction & Payment History */}
            <div>
              <div className="flex items-center justify-between mb-2.5">
                <div>
                  <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                    Transaction & Payment History
                  </h4>
                  <p className="text-[11px] text-slate-400">
                    All salary payments, direct advances, and staff advance requests (latest on top)
                  </p>
                </div>
                <Badge variant="outline" className="text-xs font-medium text-slate-600 bg-slate-50">
                  {staffHistory.length} {staffHistory.length === 1 ? "Record" : "Records"}
                </Badge>
              </div>

              <div className="border rounded-xl overflow-hidden bg-white shadow-sm">
                {isLoadingStaffHistory ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="h-5 w-5 animate-spin text-blue-600 mr-2" />
                    <span className="text-xs font-medium text-slate-600">Loading transaction history...</span>
                  </div>
                ) : staffHistory.length === 0 ? (
                  <div className="text-center py-10 text-slate-500 text-xs">
                    No payment or advance transaction history found for this staff member.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-[340px]">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="sticky top-0 bg-slate-100 border-b z-10">
                        <tr className="uppercase text-[10px] text-slate-600 font-bold">
                          <th className="p-2.5">Date</th>
                          <th className="p-2.5">Type</th>
                          <th className="p-2.5">Month</th>
                          <th className="p-2.5">Details / Remarks</th>
                          <th className="p-2.5">Amount</th>
                          <th className="p-2.5">Method</th>
                          <th className="p-2.5">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {staffHistory.map((item: any) => {
                          const isAdvance =
                            item.payment_type?.includes("Advance") ||
                            item.id?.toString().startsWith("req_")
                          const isCredit = item.payment_type?.includes("Credit")
                          return (
                            <tr
                              key={item.id}
                              onClick={() => handleOpenEditTransaction({ ...item, staff_name: item.staff_name || selectedStaffForDetails?.name })}
                              className="cursor-pointer hover:bg-slate-50 transition-colors group"
                            >
                              <td className="p-2.5 font-medium text-slate-700 whitespace-nowrap">
                                {formatDateVal(item.payment_date)}
                              </td>
                              <td className="p-2.5 whitespace-nowrap">
                                {isCredit ? (
                                  <Badge
                                    variant="outline"
                                    className="border-purple-300 text-purple-800 bg-purple-50 text-[10px] font-semibold"
                                  >
                                    🛍️ {item.payment_type || "Staff Credit"}
                                  </Badge>
                                ) : isAdvance ? (
                                  <Badge
                                    variant="outline"
                                    className="border-amber-300 text-amber-800 bg-amber-50 text-[10px] font-semibold"
                                  >
                                    💵 {item.payment_type || "Salary Advance"}
                                  </Badge>
                                ) : (
                                  <Badge
                                    variant="outline"
                                    className="border-emerald-300 text-emerald-800 bg-emerald-50 text-[10px] font-semibold"
                                  >
                                    💼 Regular Salary
                                  </Badge>
                                )}
                              </td>
                              <td className="p-2.5 text-slate-600 whitespace-nowrap font-medium">
                                {item.payment_month || "-"}
                              </td>
                              <td
                                className="p-2.5 text-slate-600 max-w-[220px] truncate"
                                title={item.remarks || item.notes || ""}
                              >
                                {isAdvance || isCredit ? (
                                  <span>{item.remarks || item.notes || "Advance / Credit payout"}</span>
                                ) : (
                                  <span>
                                    Base: {formatCurr(item.base_salary)}
                                    {Number(item.bonus || 0) > 0 && ` | +Bonus: ${formatCurr(item.bonus)}`}
                                    {(Number(item.advance_deduction || 0) > 0 || Number(item.other_deductions || 0) > 0) &&
                                      ` | -Ded: ${formatCurr(Number(item.advance_deduction || 0) + Number(item.other_deductions || 0))}`}
                                  </span>
                                )}
                              </td>
                              <td className="p-2.5 font-bold text-slate-900 whitespace-nowrap">
                                {formatCurr(Number(item.net_salary ?? item.amount ?? 0))}
                              </td>
                              <td className="p-2.5 text-slate-600 whitespace-nowrap">
                                {item.payment_method || "Cash"}
                              </td>
                              <td className="p-2.5 whitespace-nowrap">
                                <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 text-[10px]">
                                  {item.status || "Paid"}
                                </Badge>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Footer */}
          <DialogFooter className="p-4 border-t bg-slate-50/50">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSelectedStaffForDetails(null)}
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Transaction Details, Edit & Delete Modal */}
      <Dialog
        open={!!selectedTransactionForEdit}
        onOpenChange={(open) => {
          if (!open) setSelectedTransactionForEdit(null)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-slate-900">
              <Pencil className="h-4 w-4 text-blue-600" />
              Transaction Details & Edit
            </DialogTitle>
            <DialogDescription>
              View, edit, or delete this transaction. Changes will automatically synchronize with the Accounts ledger.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {/* Summary Banner */}
            <div className="bg-slate-50 p-3 rounded-lg text-xs space-y-1.5 border border-slate-200">
              <div className="flex justify-between items-center">
                <span className="font-semibold text-slate-600">Staff Member:</span>
                <span className="font-bold text-slate-900">
                  {selectedTransactionForEdit?.staff_name || selectedStaffForDetails?.name || "Staff"}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="font-semibold text-slate-600">Transaction Type:</span>
                <span className="font-medium text-slate-900">
                  {selectedTransactionForEdit?.payment_type || "Payment"}
                </span>
              </div>
              {selectedTransactionForEdit?.payment_month && (
                <div className="flex justify-between items-center">
                  <span className="font-semibold text-slate-600">Month / Period:</span>
                  <span className="font-medium text-slate-800">
                    {selectedTransactionForEdit.payment_month}
                  </span>
                </div>
              )}
              <div className="flex justify-between items-center pt-1 border-t border-slate-200">
                <span className="font-semibold text-slate-600">Current Ledger Status:</span>
                <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 text-[10px] px-1.5 py-0 h-4">
                  {selectedTransactionForEdit?.status || "Paid"} & Logged in Accounts
                </Badge>
              </div>
            </div>

            {/* Editable Form Inputs */}
            {!selectedTransactionForEdit?.id?.toString().startsWith("req_") && (
              <div>
                <Label className="text-xs font-semibold">Salary Month *</Label>
                <Input
                  type="month"
                  value={editTxForm.paymentMonth}
                  onChange={(e) => setEditTxForm({ ...editTxForm, paymentMonth: e.target.value })}
                  className="text-xs mt-1"
                />
                <p className="text-[10px] text-slate-500 mt-0.5">
                  Month for which this salary was earned (used for monthly P&amp;L expense attribution).
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs font-semibold">Payment Date *</Label>
                <Input
                  type="date"
                  value={editTxForm.paymentDate}
                  onChange={(e) => setEditTxForm({ ...editTxForm, paymentDate: e.target.value })}
                  className="text-xs mt-1"
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">Amount ({currency}) *</Label>
                <Input
                  type="number"
                  placeholder="0"
                  value={editTxForm.amount}
                  onChange={(e) => setEditTxForm({ ...editTxForm, amount: e.target.value })}
                  className="text-xs font-bold text-slate-900 mt-1"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label className="text-xs font-semibold">Payment Method</Label>
                <Select
                  value={editTxForm.paymentMethod}
                  onValueChange={(val) => setEditTxForm({ ...editTxForm, paymentMethod: val })}
                >
                  <SelectTrigger className="text-xs mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Cash">Cash</SelectItem>
                    <SelectItem value="Bank Transfer">Bank Transfer</SelectItem>
                    <SelectItem value="UPI">UPI</SelectItem>
                    <SelectItem value="Online Transfer">Online Transfer</SelectItem>
                    <SelectItem value="Cheque">Cheque</SelectItem>
                    <SelectItem value="Card">Card</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs font-semibold">Ref / Trans # (Optional)</Label>
                <Input
                  placeholder="Optional reference #"
                  value={editTxForm.referenceNumber}
                  onChange={(e) => setEditTxForm({ ...editTxForm, referenceNumber: e.target.value })}
                  className="text-xs mt-1"
                />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold">Notes / Remarks</Label>
              <Textarea
                placeholder="Enter note or remarks for this transaction..."
                value={editTxForm.notes}
                onChange={(e) => setEditTxForm({ ...editTxForm, notes: e.target.value })}
                className="text-xs h-20 mt-1"
              />
            </div>

            <div className="bg-amber-50/70 border border-amber-200/80 rounded-lg p-2.5 text-[11px] text-amber-800 space-y-0.5">
              <p className="font-semibold flex items-center gap-1">
                <AlertCircle className="h-3 w-3 text-amber-600 inline" /> Accounts Synchronization
              </p>
              <p className="text-amber-700">
                Updating amount or date automatically updates the linked expense in Accounts and recalculates totals and sorting.
              </p>
            </div>
          </div>

          <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-between sm:items-center gap-2 pt-2 border-t">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={handleDeleteTransaction}
              disabled={isDeletingTx || isSubmittingEditTx}
              className="text-xs"
            >
              {isDeletingTx ? (
                <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5 mr-1" />
              )}
              Delete Transaction
            </Button>

            <div className="flex items-center gap-2 justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSelectedTransactionForEdit(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                className="bg-blue-600 hover:bg-blue-700 text-white text-xs"
                onClick={handleSaveEditTransaction}
                disabled={isSubmittingEditTx || isDeletingTx || !editTxForm.amount || Number(editTxForm.amount) <= 0}
              >
                {isSubmittingEditTx && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
                Save Changes
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
