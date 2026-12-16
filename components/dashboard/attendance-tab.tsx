"use client"

import React, { useState, useEffect, useRef } from "react"
import { useAppSelector } from "@/store/hooks"
import { selectDevice } from "@/store/slices/deviceSlice"
import { selectActiveStaff } from "@/store/slices/staffSlice"
import { selectDateRange } from "@/store/slices/dateRangeSlice"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { FormAlert } from "@/components/ui/form-alert"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  getFilteredAttendance,
  updateAttendanceStatus,
  getStaffAttendanceHistory,
  getPendingAttendanceRequests,
  getPendingLeaveRequests,
  approveAttendanceRequest,
  rejectAttendanceRequest,
  AttendanceRecord,
  AttendanceRequest,
  LeaveRequestItem,
} from "@/app/actions/attendance-actions"
import { updateStaffRequestStatus } from "@/app/actions/staff-request-actions"
import { Search, Loader2, Calendar as CalendarIcon, Clock, Edit2, Download, Printer, Filter, UserCircle, FileText, Check, X, RefreshCw } from "lucide-react"

export default function AttendanceTab() {
  const device = useAppSelector(selectDevice)
  const activeStaff = useAppSelector(selectActiveStaff)
  
  // Helper to format local date as YYYY-MM-DD
  const getLocalDateString = (date: Date = new Date()) => {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, "0")
    const day = String(date.getDate()).padStart(2, "0")
    return `${year}-${month}-${day}`
  }

  // Filters
  const globalDateRange = useAppSelector(selectDateRange)
  const [dateRange, setDateRange] = useState("Today")
  const [customStartDate, setCustomStartDate] = useState(() => globalDateRange.from || getLocalDateString())
  const [customEndDate, setCustomEndDate] = useState(() => globalDateRange.to || getLocalDateString())
  const [selectedMonth, setSelectedMonth] = useState(new Date().getMonth().toString())
  const [selectedYear, setSelectedYear] = useState(new Date().getFullYear().toString())
  const [searchTerm, setSearchTerm] = useState("")
  const [statusFilter, setStatusFilter] = useState("All")
  const [roleFilter, setRoleFilter] = useState("All")

  const getRoleBadge = (role?: string) => {
    const r = (role || "staff").toLowerCase()
    if (r === "purchase_manager") {
      return {
        label: "Purchase Manager",
        className: "bg-purple-50 text-purple-700 border-purple-200",
      }
    }
    if (r === "logistics") {
      return {
        label: "Logistics",
        className: "bg-blue-50 text-blue-700 border-blue-200",
      }
    }
    if (r === "media_manager") {
      return {
        label: "Media Manager",
        className: "bg-teal-50 text-teal-700 border-teal-200",
      }
    }
    if (r === "analytics") {
      return {
        label: "Analytics",
        className: "bg-indigo-50 text-indigo-700 border-indigo-200",
      }
    }
    if (r === "admin") {
      return {
        label: "Admin",
        className: "bg-amber-50 text-amber-700 border-amber-200",
      }
    }
    return {
      label: "Staff",
      className: "bg-slate-100 text-slate-700 border-slate-200",
    }
  }

  useEffect(() => {
    if (globalDateRange?.from && globalDateRange?.to) {
      setCustomStartDate(globalDateRange.from)
      setCustomEndDate(globalDateRange.to)
    }
  }, [globalDateRange?.from, globalDateRange?.to])
  
  const [isLoading, setIsLoading] = useState(true)
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([])
  const [summary, setSummary] = useState({
    total: 0,
    present: 0,
    notCheckedIn: 0,
    absent: 0,
    late: 0,
    leave: 0,
    totalRecords: 0
  })

  // Sub-tab state: 'attendance' | 'requests'
  const [activeSubTab, setActiveSubTab] = useState<"attendance" | "requests">("attendance")
  const [pendingRequests, setPendingRequests] = useState<AttendanceRequest[]>([])
  const [pendingLeaveRequests, setPendingLeaveRequests] = useState<LeaveRequestItem[]>([])
  const [isLoadingRequests, setIsLoadingRequests] = useState(false)
  const [requestTimeEdits, setRequestTimeEdits] = useState<Record<number, string>>({})
  const [processingRequestId, setProcessingRequestId] = useState<number | null>(null)

  // Edit Modal State
  const [editModalOpen, setEditModalOpen] = useState(false)
  const [editingRecord, setEditingRecord] = useState<AttendanceRecord | null>(null)
  const [editCheckIn, setEditCheckIn] = useState("")
  const [editCheckOut, setEditCheckOut] = useState("")
  const [editBreakMinutes, setEditBreakMinutes] = useState("0")
  const [editStatus, setEditStatus] = useState("")
  const [editRemarks, setEditRemarks] = useState("")
  const [editError, setEditError] = useState("")
  const [isSaving, setIsSaving] = useState(false)

  // Staff Detail Modal State
  const [detailModalOpen, setDetailModalOpen] = useState(false)
  const [detailStaff, setDetailStaff] = useState<AttendanceRecord | null>(null)
  const [detailRecords, setDetailRecords] = useState<AttendanceRecord[]>([])
  const [isLoadingDetail, setIsLoadingDetail] = useState(false)
  const [detailMonth, setDetailMonth] = useState(new Date().getMonth())
  const [detailYear, setDetailYear] = useState(new Date().getFullYear())
  const detailCacheRef = useRef<Record<string, AttendanceRecord[]>>({})

  const fetchStaffDetail = async (staffId: number, month: number, year: number, forceRefresh = false) => {
    const cacheKey = `${staffId}-${year}-${month}`
    if (!forceRefresh && detailCacheRef.current[cacheKey]) {
      setDetailRecords(detailCacheRef.current[cacheKey])
      setIsLoadingDetail(false)
      return
    }
    setIsLoadingDetail(true)
    const start = getLocalDateString(new Date(year, month, 1))
    const end = getLocalDateString(new Date(year, month + 1, 0))
    const res = await getStaffAttendanceHistory(staffId, start, end)
    if (res.success && res.data) {
      detailCacheRef.current[cacheKey] = res.data
      setDetailRecords(res.data)
    } else {
      setDetailRecords([])
    }
    setIsLoadingDetail(false)
  }

  const handleStaffClick = (record: AttendanceRecord) => {
    setDetailStaff(record)
    const now = new Date()
    setDetailMonth(now.getMonth())
    setDetailYear(now.getFullYear())
    setDetailModalOpen(true)
    fetchStaffDetail(record.staff_id, now.getMonth(), now.getFullYear())
  }

  const getDateRangeValues = () => {
    const today = new Date()
    let start = today
    let end = today
    
    if (dateRange === "Today") {
      start = today
      end = today
    } else if (dateRange === "Yesterday") {
      start = new Date(today)
      start.setDate(today.getDate() - 1)
      end = new Date(start)
    } else if (dateRange === "This Week") {
      const first = today.getDate() - today.getDay()
      start = new Date(today.setDate(first))
      end = new Date(today.setDate(first + 6))
    } else if (dateRange === "This Month") {
      start = new Date(today.getFullYear(), today.getMonth(), 1)
      end = new Date(today.getFullYear(), today.getMonth() + 1, 0)
    } else if (dateRange === "Specific Month") {
      const year = parseInt(selectedYear)
      const month = parseInt(selectedMonth)
      start = new Date(year, month, 1)
      end = new Date(year, month + 1, 0)
    } else if (dateRange === "Custom Date") {
      return { start: customStartDate, end: customEndDate }
    }
    
    return {
      start: getLocalDateString(start),
      end: getLocalDateString(end)
    }
  }

  const fetchAttendance = async () => {
    if (!device?.id) return
    setIsLoading(true)
    
    const { start, end } = getDateRangeValues()
    
    const res = await getFilteredAttendance(device.id, {
      startDate: start,
      endDate: end,
      status: statusFilter,
      role: roleFilter,
    })
    
    if (res.success && res.data) {
      setAttendance(res.data)
      setSummary(res.summary as any)
    }
    setIsLoading(false)
  }

  const toISTDateTimeLocal = (val: Date | string | null) => {
    if (!val) return ""
    const d = new Date(val)
    const istOffset = 5.5 * 60 * 60 * 1000
    return new Date(d.getTime() + istOffset).toISOString().slice(0, 16)
  }

  const fromISTDateTimeLocal = (val: string) => {
    if (!val) return null
    return new Date(`${val}:00+05:30`).toISOString()
  }

  const fetchPendingRequests = async () => {
    if (!device?.id) return
    setIsLoadingRequests(true)
    const [attRes, leaveRes] = await Promise.all([
      getPendingAttendanceRequests(device.id),
      getPendingLeaveRequests(device.id),
    ])
    if (attRes.success && attRes.data) {
      setPendingRequests(attRes.data)
      const initialEdits: Record<number, string> = {}
      attRes.data.forEach((r) => {
        initialEdits[r.id] = toISTDateTimeLocal(r.requested_time)
      })
      setRequestTimeEdits(initialEdits)
    }
    if (leaveRes.success && leaveRes.data) {
      setPendingLeaveRequests(leaveRes.data)
    }
    setIsLoadingRequests(false)
  }

  const handleApproveLeave = async (reqId: number) => {
    setProcessingRequestId(reqId)
    const res = await updateStaffRequestStatus(reqId, "Approved")
    if (res.success) {
      detailCacheRef.current = {}
      await fetchPendingRequests()
      await fetchAttendance()
    }
    setProcessingRequestId(null)
  }

  const handleRejectLeave = async (reqId: number) => {
    setProcessingRequestId(reqId)
    const res = await updateStaffRequestStatus(reqId, "Rejected", "Rejected from Attendance")
    if (res.success) {
      await fetchPendingRequests()
    }
    setProcessingRequestId(null)
  }

  const handleApproveRequest = async (reqId: number) => {
    if (!device?.id) return
    setProcessingRequestId(reqId)
    const editedLocal = requestTimeEdits[reqId]
    const editedIso = editedLocal ? fromISTDateTimeLocal(editedLocal) || undefined : undefined
    const res = await approveAttendanceRequest(reqId, device.id, editedIso)
    if (res.success) {
      detailCacheRef.current = {}
      await fetchPendingRequests()
      await fetchAttendance()
    }
    setProcessingRequestId(null)
  }

  const handleRejectRequest = async (reqId: number) => {
    if (!device?.id) return
    setProcessingRequestId(reqId)
    const res = await rejectAttendanceRequest(reqId, device.id)
    if (res.success) {
      await fetchPendingRequests()
    }
    setProcessingRequestId(null)
  }

  useEffect(() => {
    fetchAttendance()
    fetchPendingRequests()
  }, [device?.id, dateRange, customStartDate, customEndDate, selectedMonth, selectedYear, statusFilter, roleFilter, activeStaff?.id])

  const handleEditClick = (record: AttendanceRecord) => {
    setEditingRecord(record)
    
    // Auto-populate for "Not Marked"
    if (!record.status && !record.check_in) {
      setEditStatus("Present")
      setEditCheckIn(toISTDateTimeLocal(new Date()))
      setEditCheckOut("")
      setEditBreakMinutes("0")
      setEditRemarks("")
    } else {
      setEditCheckIn(toISTDateTimeLocal(record.check_in))
      setEditCheckOut(toISTDateTimeLocal(record.check_out))
      setEditBreakMinutes(String(record.break_minutes || 0))
      setEditStatus(record.status || "Present")
      setEditRemarks(record.remarks || "")
    }
    
    setEditError("")
    setEditModalOpen(true)
  }

  const handleSaveEdit = async () => {
    if (!device?.id || !editingRecord) return
    setIsSaving(true)
    setEditError("")
    
    const dateStr = typeof editingRecord.date === 'string' ? editingRecord.date.split("T")[0] : new Date(editingRecord.date).toISOString().split("T")[0]

    const res = await updateAttendanceStatus(
      editingRecord.id || 0,
      editingRecord.staff_id,
      device.id,
      editingRecord.company_id || device.company?.id || null,
      dateStr,
      {
        check_in: fromISTDateTimeLocal(editCheckIn),
        check_out: fromISTDateTimeLocal(editCheckOut),
        break_minutes: parseInt(editBreakMinutes) || 0,
        status: editStatus,
        remarks: editRemarks
      }
    )

    if (res.success) {
      setEditModalOpen(false)
      fetchAttendance()
      if (detailModalOpen && detailStaff) {
        fetchStaffDetail(detailStaff.staff_id, detailMonth, detailYear, true)
      }
    } else {
      setEditError(res.message || "Failed to update attendance")
    }
    setIsSaving(false)
  }

  const ROLE_ORDER: Record<string, number> = {
    admin: 1,
    analytics: 2,
    media_manager: 3,
    staff: 4,
    purchase_manager: 5,
    logistics: 6,
  }

  // Keep one row per active staff member and sort by role order, then name
  const uniqueStaffAttendance = Array.from(
    attendance.reduce((map, record) => {
      if (!map.has(record.staff_id)) {
        map.set(record.staff_id, record)
      }
      return map
    }, new Map<number, AttendanceRecord>()).values()
  )

  const filteredAttendance = uniqueStaffAttendance
    .filter(a => {
      const matchesSearch = (a.staff_name || "").toLowerCase().includes(searchTerm.toLowerCase()) || 
                            (a.staff_phone || "").includes(searchTerm) ||
                            (a.staff_role || "").toLowerCase().includes(searchTerm.toLowerCase()) ||
                            getRoleBadge(a.staff_role).label.toLowerCase().includes(searchTerm.toLowerCase()) ||
                            (a.remarks || "").toLowerCase().includes(searchTerm.toLowerCase())
      const matchesRole = roleFilter === "All" || (a.staff_role || "").toLowerCase() === roleFilter.toLowerCase()
      return matchesSearch && matchesRole
    })
    .sort((a, b) => {
      const roleA = ROLE_ORDER[(a.staff_role || "staff").toLowerCase()] || 99
      const roleB = ROLE_ORDER[(b.staff_role || "staff").toLowerCase()] || 99
      if (roleA !== roleB) return roleA - roleB
      return (a.staff_name || "").localeCompare(b.staff_name || "")
    })

  const formatTime = (val: Date | string | null) => {
    if (!val) return "-"
    return new Date(val).toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).toUpperCase()
  }
  
  const formatDate = (val: Date | string | null) => {
    if (!val) return "-"
    if (typeof val === "string" && val.includes("-")) {
      const parts = val.split("-")
      if (parts.length === 3) {
        const year = parseInt(parts[0])
        const monthIndex = parseInt(parts[1]) - 1
        const day = parseInt(parts[2])
        const dateObj = new Date(year, monthIndex, day)
        return dateObj.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
      }
    }
    return new Date(val).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
  }

  const formatHours = (minutes: number) => {
    if (!minutes) return "-"
    const h = Math.floor(minutes / 60)
    const m = minutes % 60
    return `${h}h ${m}m`
  }

  const exportToExcel = () => {
    let csvContent = "data:text/csv;charset=utf-8,";
    csvContent += "Date,Staff Name,Phone,Role,Branch,Check In,Check Out,Working Hours,Late Minutes,Status,Remarks\n";

    filteredAttendance.forEach(function(record) {
      const row = [
        formatDate(record.date),
        record.staff_name || "",
        record.staff_phone || "",
        getRoleBadge(record.staff_role).label,
        (record as any).branch_name || "",
        formatTime(record.check_in),
        formatTime(record.check_out),
        formatHours(record.working_minutes),
        record.late_minutes || 0,
        record.status || (record.check_in ? 'Present' : 'Absent'),
        (record.remarks || "").replace(/,/g, " ") // avoid comma collisions
      ];
      csvContent += row.join(",") + "\n";
    });

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `attendance_report_${dateRange.replace(" ", "_")}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
  
  const handlePrint = () => {
    window.print()
  }

  if (!device?.id) {
    return <FormAlert type="error" title="Error" message="Device not found." />
  }

  return (
    <div className="space-y-6 print:m-0 print:p-0">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 print:hidden">
        <div className="flex flex-col items-start gap-2">
          <h2 className="text-2xl font-semibold text-gray-900">Attendance Management</h2>
          <div className="inline-flex rounded-lg border bg-gray-100 p-1">
            <button
              type="button"
              onClick={() => setActiveSubTab("requests")}
              className={`px-3 py-1.5 text-sm font-medium rounded-md transition-colors flex items-center gap-1.5 ${
                activeSubTab === "requests"
                  ? "bg-white text-gray-900 shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              Pending Requests
              {pendingRequests.length + pendingLeaveRequests.length > 0 && (
                <span className="inline-flex items-center justify-center px-1.5 py-0.5 text-xs font-bold leading-none text-white bg-rose-600 rounded-full">
                  {pendingRequests.length + pendingLeaveRequests.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveSubTab("attendance")}
              className={`px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
                activeSubTab === "attendance"
                  ? "bg-white text-gray-900 shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              Attendance View
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={dateRange} onValueChange={setDateRange}>
            <SelectTrigger className="w-[150px]">
              <SelectValue placeholder="Date Range" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Today">Today</SelectItem>
              <SelectItem value="Yesterday">Yesterday</SelectItem>
              <SelectItem value="This Week">This Week</SelectItem>
              <SelectItem value="This Month">This Month</SelectItem>
              <SelectItem value="Specific Month">Specific Month</SelectItem>
              <SelectItem value="Custom Date">Custom Date</SelectItem>
            </SelectContent>
          </Select>
          
          {dateRange === "Specific Month" && (
            <div className="flex items-center gap-2">
              <Select value={selectedMonth} onValueChange={setSelectedMonth}>
                <SelectTrigger className="w-[120px]">
                  <SelectValue placeholder="Month" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">January</SelectItem>
                  <SelectItem value="1">February</SelectItem>
                  <SelectItem value="2">March</SelectItem>
                  <SelectItem value="3">April</SelectItem>
                  <SelectItem value="4">May</SelectItem>
                  <SelectItem value="5">June</SelectItem>
                  <SelectItem value="6">July</SelectItem>
                  <SelectItem value="7">August</SelectItem>
                  <SelectItem value="8">September</SelectItem>
                  <SelectItem value="9">October</SelectItem>
                  <SelectItem value="10">November</SelectItem>
                  <SelectItem value="11">December</SelectItem>
                </SelectContent>
              </Select>
              
              <Select value={selectedYear} onValueChange={setSelectedYear}>
                <SelectTrigger className="w-[100px]">
                  <SelectValue placeholder="Year" />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: new Date().getFullYear() - 2024 + 1 }, (_, i) => {
                    const year = new Date().getFullYear() - i
                    return (
                      <SelectItem key={year} value={year.toString()}>
                        {year}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            </div>
          )}
          
          {dateRange === "Custom Date" && (
            <div className="flex items-center gap-2">
              <Input type="date" value={customStartDate} onChange={(e) => setCustomStartDate(e.target.value)} className="w-[140px]" />
              <span>to</span>
              <Input type="date" value={customEndDate} onChange={(e) => setCustomEndDate(e.target.value)} className="w-[140px]" />
            </div>
          )}
          
          <Button onClick={fetchAttendance} variant="outline" size="icon" title="Refresh">
            <RefreshCw className="h-4 w-4" />
          </Button>
          <Button variant="outline" onClick={exportToExcel}>
            <Download className="mr-2 h-4 w-4" /> Export CSV
          </Button>
          <Button variant="outline" onClick={handlePrint}>
            <Printer className="mr-2 h-4 w-4" /> Print PDF
          </Button>
        </div>
      </div>

      {activeSubTab === "requests" ? (
        <>
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Pending Check-In / Check-Out Requests</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoadingRequests ? (
              <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-blue-600" /></div>
            ) : pendingRequests.length === 0 ? (
              <div className="text-center py-8 text-gray-500">No pending attendance requests.</div>
            ) : (
              <div className="rounded-md border overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="text-xs text-gray-700 uppercase bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 font-medium">Staff Name</th>
                      <th className="px-4 py-3 font-medium">Role</th>
                      <th className="px-4 py-3 font-medium">Date</th>
                      <th className="px-4 py-3 font-medium">Type</th>
                      <th className="px-4 py-3 font-medium">Time (IST)</th>
                      <th className="px-4 py-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {pendingRequests.map((req) => (
                      <tr key={req.id} className="hover:bg-gray-50">
                        <td className="px-4 py-3 font-medium">{req.staff_name}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${getRoleBadge(req.staff_role).className}`}>
                            {getRoleBadge(req.staff_role).label}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">{formatDate(req.date)}</td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                            req.request_type === "check_in" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                          }`}>
                            {req.request_type === "check_in" ? "Check In" : "Check Out"}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <Input
                            type="datetime-local"
                            className="w-[210px] h-8 text-xs"
                            value={requestTimeEdits[req.id] || ""}
                            onChange={(e) => setRequestTimeEdits((prev) => ({ ...prev, [req.id]: e.target.value }))}
                          />
                        </td>
                        <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                          <Button
                            size="sm"
                            variant="default"
                            disabled={processingRequestId === req.id}
                            onClick={() => handleApproveRequest(req.id)}
                            className="h-8 bg-emerald-600 hover:bg-emerald-700"
                          >
                            {processingRequestId === req.id ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Check className="h-3.5 w-3.5 mr-1" />}
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={processingRequestId === req.id}
                            onClick={() => handleRejectRequest(req.id)}
                            className="h-8 text-rose-600 border-rose-200 hover:bg-rose-50"
                          >
                            <X className="h-3.5 w-3.5 mr-1" />
                            Reject
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
        <Card className="mt-4">
          <CardHeader>
            <CardTitle className="text-lg">Pending Leave Requests</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoadingRequests ? (
              <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-blue-600" /></div>
            ) : pendingLeaveRequests.length === 0 ? (
              <div className="text-center py-8 text-gray-500">No pending leave requests.</div>
            ) : (
              <div className="rounded-md border overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="text-xs text-gray-700 uppercase bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 font-medium">Staff Name</th>
                      <th className="px-4 py-3 font-medium">Role</th>
                      <th className="px-4 py-3 font-medium">Leave Dates</th>
                      <th className="px-4 py-3 font-medium">Reason</th>
                      <th className="px-4 py-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {pendingLeaveRequests.map((req) => (
                      <tr key={req.id} className="hover:bg-gray-50">
                        <td className="px-4 py-3 font-medium">{req.staff_name}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${getRoleBadge(req.staff_role).className}`}>
                            {getRoleBadge(req.staff_role).label}
                          </span>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {formatDate(req.start_date)} — {formatDate(req.end_date)}
                        </td>
                        <td className="px-4 py-3 max-w-[240px] truncate text-gray-600">{req.reason}</td>
                        <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                          <Button
                            size="sm"
                            variant="default"
                            disabled={processingRequestId === req.id}
                            onClick={() => handleApproveLeave(req.id)}
                            className="h-8 bg-emerald-600 hover:bg-emerald-700"
                          >
                            {processingRequestId === req.id ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Check className="h-3.5 w-3.5 mr-1" />}
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={processingRequestId === req.id}
                            onClick={() => handleRejectLeave(req.id)}
                            className="h-8 text-rose-600 border-rose-200 hover:bg-rose-50"
                          >
                            <X className="h-3.5 w-3.5 mr-1" />
                            Reject
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
        </>
      ) : (
      <>
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 print:hidden">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-gray-500">Total Staff</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-xl font-bold">{summary.total || 0}</div>
            {dateRange !== "Today" && (summary.totalRecords || 0) > 0 && (
              <div className="text-[11px] text-gray-400 font-normal">{(summary.totalRecords || 0)} logs in period</div>
            )}
          </CardContent>
        </Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-emerald-600">Present</CardTitle></CardHeader><CardContent><div className="text-xl font-bold text-emerald-700">{summary.present || 0}</div></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-gray-600">Not Checked In</CardTitle></CardHeader><CardContent><div className="text-xl font-bold text-gray-700">{summary.notCheckedIn || 0}</div></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-rose-600">Absent</CardTitle></CardHeader><CardContent><div className="text-xl font-bold text-rose-700">{summary.absent || 0}</div></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-purple-600">Leave</CardTitle></CardHeader><CardContent><div className="text-xl font-bold text-purple-700">{summary.leave || 0}</div></CardContent></Card>
        <Card><CardHeader className="pb-2"><CardTitle className="text-xs font-medium text-amber-600">Late</CardTitle></CardHeader><CardContent><div className="text-xl font-bold text-amber-700">{summary.late || 0}</div></CardContent></Card>
      </div>

      <Card className="print:shadow-none print:border-none">
        <CardHeader className="print:hidden">
          <div className="flex flex-col sm:flex-row justify-between gap-4">
            <CardTitle>Attendance List</CardTitle>
            <div className="flex flex-wrap gap-2">
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-500" />
                <Input type="text" placeholder="Search staff or notes..." className="pl-9 w-[220px]" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
              </div>
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-[150px]"><SelectValue placeholder="Status" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Statuses</SelectItem>
                  <SelectItem value="Present">Present</SelectItem>
                  <SelectItem value="Absent">Absent</SelectItem>
                  <SelectItem value="Half Day">Half Day</SelectItem>
                  <SelectItem value="Leave">Leave</SelectItem>
                  <SelectItem value="Holiday">Holiday</SelectItem>
                  <SelectItem value="Week Off">Week Off</SelectItem>
                  <SelectItem value="Late">Late</SelectItem>
                  <SelectItem value="Note">Daily Note / Remark</SelectItem>
                </SelectContent>
              </Select>
              <Select value={roleFilter} onValueChange={setRoleFilter}>
                <SelectTrigger className="w-[160px]"><SelectValue placeholder="Role" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Roles</SelectItem>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="analytics">Analytics</SelectItem>
                  <SelectItem value="media_manager">Media Manager</SelectItem>
                  <SelectItem value="staff">Staff</SelectItem>
                  <SelectItem value="purchase_manager">Purchase Manager</SelectItem>
                  <SelectItem value="logistics">Logistics</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent className="print:p-0">
          <div className="hidden print:block mb-4 text-center">
            <h2 className="text-xl font-bold">Attendance Report</h2>
            <p className="text-gray-500">{dateRange === "Custom Date" ? `${customStartDate} to ${customEndDate}` : dateRange}</p>
          </div>
          {isLoading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-8 w-8 animate-spin text-blue-600" /></div>
          ) : filteredAttendance.length === 0 ? (
            <div className="text-center py-8 text-gray-500">No attendance records found for the selected criteria.</div>
          ) : (
            <div className="rounded-md border overflow-x-auto print:border-none">
              <table className="w-full text-sm text-left print:text-xs">
                <thead className="text-xs text-gray-700 uppercase bg-gray-50 print:bg-white print:border-b">
                  <tr>
                    <th className="px-4 py-3 font-medium">Photo</th>
                    <th className="px-4 py-3 font-medium">Staff Name</th>
                    <th className="px-4 py-3 font-medium">Role</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Check In</th>
                    <th className="px-4 py-3 font-medium">Check Out</th>
                    <th className="px-4 py-3 font-medium">Break Time</th>
                    <th className="px-4 py-3 font-medium">Working Hrs</th>
                    <th className="px-4 py-3 font-medium text-right print:hidden">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y print:divide-gray-200">
                  {filteredAttendance.map((record) => (
                    <tr
                      key={record.staff_id}
                      onClick={() => handleStaffClick(record)}
                      className="hover:bg-gray-50 cursor-pointer print:hover:bg-transparent"
                    >
                      <td className="px-4 py-3">
                        <div className="h-8 w-8 rounded-full bg-gray-100 flex items-center justify-center text-gray-400">
                          <UserCircle className="h-6 w-6" />
                        </div>
                      </td>
                      <td className="px-4 py-3 font-medium">{record.staff_name}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${getRoleBadge(record.staff_role).className}`}>
                          {getRoleBadge(record.staff_role).label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium print:border print:bg-transparent ${
                          record.status === 'Present' || (record.check_in && !record.status) ? 'bg-emerald-100 text-emerald-800 print:text-emerald-800' :
                          record.status === 'Absent' ? 'bg-rose-100 text-rose-800 print:text-rose-800' :
                          record.status === 'Half Day' ? 'bg-blue-100 text-blue-800 print:text-blue-800' :
                          record.status === 'Leave' ? 'bg-purple-100 text-purple-800 print:text-purple-800' :
                          record.status === 'Holiday' ? 'bg-amber-100 text-amber-800 print:text-amber-800' :
                          record.status === 'Week Off' ? 'bg-slate-100 text-slate-800 print:text-slate-800' :
                          record.status === 'Note' ? 'bg-indigo-100 text-indigo-800 border-indigo-200 print:text-indigo-800' :
                          'bg-gray-100 text-gray-800 print:text-gray-800'
                        }`}>
                          {record.status === 'Note' ? 'Note Added' : (record.status || (record.check_in ? 'Present' : 'Not Marked'))}
                        </span>
                      </td>
                      <td className="px-4 py-3">{formatTime(record.check_in)}</td>
                      <td className="px-4 py-3">{formatTime(record.check_out)}</td>
                      <td className="px-4 py-3">{formatHours(record.break_minutes || 0)}</td>
                      <td className="px-4 py-3">{formatHours(record.working_minutes)}</td>
                      <td className="px-4 py-3 text-right print:hidden" onClick={(e) => e.stopPropagation()}>
                        <Button variant="ghost" size="sm" onClick={() => handleEditClick(record)} title="Edit Attendance or Note">
                          <Edit2 className="h-4 w-4" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      </>
      )}

      <Dialog open={editModalOpen} onOpenChange={setEditModalOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>Edit Attendance</DialogTitle>
            {editingRecord && (
              <p className="text-xs text-slate-500 mt-1">
                Marking for <span className="font-semibold text-slate-800">{editingRecord.staff_name}</span> ({getRoleBadge(editingRecord.staff_role).label}) on {formatDate(editingRecord.date)}
              </p>
            )}
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2 mb-2">
              <Label>Quick Status</Label>
              <div className="flex gap-2 flex-wrap">
                <Button size="sm" variant={editStatus === "Present" ? "default" : "outline"} onClick={() => setEditStatus("Present")} className={editStatus === "Present" ? "bg-emerald-600 hover:bg-emerald-700" : ""}>Present</Button>
                <Button size="sm" variant={editStatus === "Absent" ? "default" : "outline"} onClick={() => setEditStatus("Absent")} className={editStatus === "Absent" ? "bg-rose-600 hover:bg-rose-700" : ""}>Absent</Button>
                <Button size="sm" variant={editStatus === "Half Day" ? "default" : "outline"} onClick={() => setEditStatus("Half Day")} className={editStatus === "Half Day" ? "bg-blue-600 hover:bg-blue-700" : ""}>Half Day</Button>
                <Button size="sm" variant={editStatus === "Leave" ? "default" : "outline"} onClick={() => setEditStatus("Leave")} className={editStatus === "Leave" ? "bg-purple-600 hover:bg-purple-700" : ""}>Leave</Button>
                <Button size="sm" variant={editStatus === "Holiday" ? "default" : "outline"} onClick={() => setEditStatus("Holiday")}>Holiday</Button>
                <Button size="sm" variant={editStatus === "Week Off" ? "default" : "outline"} onClick={() => setEditStatus("Week Off")}>Week Off</Button>
                <Button size="sm" variant={editStatus === "Late" ? "default" : "outline"} onClick={() => setEditStatus("Late")}>Late</Button>
              </div>
            </div>
            
            <div className="grid gap-2">
              <Label>Status</Label>
              <Select value={editStatus} onValueChange={setEditStatus}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Present">Present</SelectItem>
                  <SelectItem value="Absent">Absent</SelectItem>
                  <SelectItem value="Half Day">Half Day</SelectItem>
                  <SelectItem value="Leave">Leave</SelectItem>
                  <SelectItem value="Holiday">Holiday</SelectItem>
                  <SelectItem value="Week Off">Week Off</SelectItem>
                  <SelectItem value="Late">Late</SelectItem>
                </SelectContent>
              </Select>
            </div>
            
            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-2">
                <Label>Check In Time (IST)</Label>
                <Input type="datetime-local" value={editCheckIn} onChange={(e) => setEditCheckIn(e.target.value)} />
              </div>
              <div className="grid gap-2">
                <Label>Check Out Time (IST)</Label>
                <Input type="datetime-local" value={editCheckOut} onChange={(e) => setEditCheckOut(e.target.value)} />
              </div>
            </div>
            <div className="grid gap-2">
              <Label>Break Time (minutes)</Label>
              <Input type="number" min="0" value={editBreakMinutes} onChange={(e) => setEditBreakMinutes(e.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label>Remarks</Label>
              <Textarea value={editRemarks} onChange={(e) => setEditRemarks(e.target.value)} placeholder="E.g., Forgot to check out, system issue..." />
            </div>
            {editError && <p className="text-sm text-red-500 font-medium">{editError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditModalOpen(false)}>Cancel</Button>
            <Button onClick={handleSaveEdit} disabled={isSaving}>
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Staff Detailed Day-by-Day Attendance Modal */}
      <Dialog open={detailModalOpen} onOpenChange={setDetailModalOpen}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between gap-2 pr-6">
              <div>
                <span>{detailStaff?.staff_name}</span>
                {detailStaff?.staff_role && (
                  <span className={`ml-2 inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${getRoleBadge(detailStaff.staff_role).className}`}>
                    {getRoleBadge(detailStaff.staff_role).label}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 text-sm font-normal">
                <Select
                  value={String(detailMonth)}
                  onValueChange={(val) => {
                    const m = parseInt(val)
                    setDetailMonth(m)
                    if (detailStaff) fetchStaffDetail(detailStaff.staff_id, m, detailYear)
                  }}
                >
                  <SelectTrigger className="w-[130px] h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {["January","February","March","April","May","June","July","August","September","October","November","December"].map((name, idx) => (
                      <SelectItem key={idx} value={String(idx)}>{name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={String(detailYear)}
                  onValueChange={(val) => {
                    const y = parseInt(val)
                    setDetailYear(y)
                    if (detailStaff) fetchStaffDetail(detailStaff.staff_id, detailMonth, y)
                  }}
                >
                  <SelectTrigger className="w-[90px] h-8"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {[2024, 2025, 2026, 2027].map((y) => (
                      <SelectItem key={y} value={String(y)}>{y}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </DialogTitle>
          </DialogHeader>

          {isLoadingDetail ? (
            <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-blue-600" /></div>
          ) : (
            <div className="rounded-md border overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="text-xs text-gray-700 uppercase bg-gray-50">
                  <tr>
                    <th className="px-3 py-2 font-medium">Date</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Check In</th>
                    <th className="px-3 py-2 font-medium">Check Out</th>
                    <th className="px-3 py-2 font-medium">Break</th>
                    <th className="px-3 py-2 font-medium">Working Hrs</th>
                    <th className="px-3 py-2 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(() => {
                    const recordByDate = new Map<string, AttendanceRecord>()
                    for (const r of detailRecords) {
                      const d = typeof r.date === "string" ? r.date.split("T")[0] : new Date(r.date).toISOString().split("T")[0]
                      recordByDate.set(d, r)
                    }
                    return Array.from({ length: new Date(detailYear, detailMonth + 1, 0).getDate() }, (_, idx) => {
                    const day = idx + 1
                    const dateStr = `${detailYear}-${String(detailMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`
                    const rec = recordByDate.get(dateStr)
                    const dayRecord: AttendanceRecord = rec || {
                      id: 0,
                      company_id: detailStaff?.company_id || null,
                      device_id: detailStaff?.device_id || device?.id || 0,
                      staff_id: detailStaff?.staff_id || 0,
                      date: dateStr,
                      check_in: null,
                      check_out: null,
                      working_minutes: 0,
                      late_minutes: 0,
                      early_exit_minutes: 0,
                      overtime_minutes: 0,
                      status: "",
                      remarks: null,
                      shift_id: null,
                      staff_name: detailStaff?.staff_name,
                      staff_role: detailStaff?.staff_role,
                    }
                    return (
                      <tr key={dateStr} className="hover:bg-gray-50">
                        <td className="px-3 py-2 whitespace-nowrap font-medium">{formatDate(dateStr)}</td>
                        <td className="px-3 py-2">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                            dayRecord.status === 'Present' || (dayRecord.check_in && !dayRecord.status) ? 'bg-emerald-100 text-emerald-800' :
                            dayRecord.status === 'Absent' ? 'bg-rose-100 text-rose-800' :
                            dayRecord.status === 'Half Day' ? 'bg-blue-100 text-blue-800' :
                            dayRecord.status === 'Leave' ? 'bg-purple-100 text-purple-800' :
                            dayRecord.status === 'Holiday' ? 'bg-amber-100 text-amber-800' :
                            dayRecord.status === 'Week Off' ? 'bg-slate-100 text-slate-800' :
                            dayRecord.status === 'Note' ? 'bg-indigo-100 text-indigo-800' :
                            'bg-gray-100 text-gray-800'
                          }`}>
                            {dayRecord.status === 'Note' ? 'Note Added' : (dayRecord.status || (dayRecord.check_in ? 'Present' : 'Not Marked'))}
                          </span>
                        </td>
                        <td className="px-3 py-2">{formatTime(dayRecord.check_in)}</td>
                        <td className="px-3 py-2">{formatTime(dayRecord.check_out)}</td>
                        <td className="px-3 py-2">{formatHours(dayRecord.break_minutes || 0)}</td>
                        <td className="px-3 py-2">{formatHours(dayRecord.working_minutes)}</td>
                        <td className="px-3 py-2 text-right">
                          <Button variant="ghost" size="sm" onClick={() => handleEditClick(dayRecord)} title="Edit Day">
                            <Edit2 className="h-3.5 w-3.5" />
                          </Button>
                        </td>
                      </tr>
                    )
                  })
                  })()}
                </tbody>
              </table>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
