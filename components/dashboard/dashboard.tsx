import { usePathname, useRouter, useSearchParams } from "next/navigation"
import Image from "next/image"
import React, { useState, useEffect, useCallback, useRef, useMemo } from "react"
import {
  Plus,
  Receipt,
  Package,
  User,
  AlertTriangle,
  Truck,
  ArrowRightLeft,
  Landmark,
  Power,
  Menu,
  X,
  ChevronUp,
  ChevronDown,
  UserCircle2,
  LogOut,
  Store,
  Layers,
  Flame,
  Database,
  CalendarDays,
  FileText,
  RotateCcw,
  LayoutDashboard,
  ClipboardList,
  ArrowLeft,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { useToast } from "@/components/ui/use-toast"
import { notifyError, notifySuccess, notifyWarning } from "@/lib/notifications"
import { logout } from "@/app/actions/auth-actions"
import { FormAlert } from "@/components/ui/form-alert"
import { cn } from "@/lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import SaleTab from "./sale-tab"
import PurchaseTab from "./purchase-tab"
import ProductTab from "./product-tab"
import TrendingDrawer from "@/components/products/trending-drawer"
import CustomerTab from "./customer-tab"
import StaffLeadsTab from "../staff/leads/staff-leads-tab"
import TransferTab from "./transfer-tab"
import AccountingTab from "./accounting-tab"
import SupplierTab from "./supplier-tab"
import PlatformTab from "./platform-tab"
import ComboApprovalsTab from "@/components/admin/combo-approvals-tab"
import MasterDataTab from "./master-data-tab"
import AttendanceTab from "./attendance-tab"
import SalesOrdersTab from "./sales-orders-tab"
import PayrollRequestsTab from "@/components/admin/payroll-requests-tab"
import ReturnsTab from "./returns-tab"
import AdminDashboardView from "@/components/admin/dashboard/admin-dashboard-view"
import HomeView from "./home-view"
import GlobalDateFilter from "./global-date-filter"
import StaffAuthModal from "../staff/staff-auth-modal"
import ProductsToPurchaseTab from "@/components/purchase-manager/products-to-purchase-tab"
import StaffProfileTab from "@/components/staff/staff-profile-tab"
import AttendanceSessionModals from "@/components/attendance/attendance-session-modals"
import { BrandLogo } from "@/components/brand-logo"
import { useStaffRestrictions } from "@/hooks/use-staff-restrictions"
import { type StaffPageId } from "@/lib/staff-restrictions"
import NotificationBell from "@/components/notifications/notification-bell"

import { useAppSelector, useAppDispatch } from "@/store/hooks"
import {
  selectUser,
  selectCompany,
  selectDevice,
  selectDeviceLogo,
  clearDeviceData,
  updateDeviceProfile,
} from "@/store/slices/deviceSlice"
import { getDeviceProfile } from "@/app/actions/auth-actions"
import { activateStaff, clearStaff, selectActiveStaff, setStaff } from "@/store/slices/staffSlice"
import { getStaffForAuthentication } from "@/app/actions/staff-actions"
import { selectDateRange } from "@/store/slices/dateRangeSlice"

type TabType = "home" | "sale" | "sales" | "sales-orders" | "purchase" | "product" | "trending" | "customer" | "crm-leads" | "transfer" | "accounting" | "supplier" | "platform" | "master" | "attendance" | "requests" | "returns" | "admin-dashboard" | "products-to-purchase" | "profile"

const DEFAULT_CONTENT_TAB: TabType = "home"

interface DashboardProps {
  onLogout?: () => void
  onlyPosUpdatedSales?: boolean
  hideProductsToPurchaseTab?: boolean
  hideAttendanceTab?: boolean
  hideTransferTab?: boolean
  hideCustomerTab?: boolean
  showSalesActions?: boolean
  showSalesViewModal?: boolean
  isLogistics?: boolean
}

// Fallback component for when a tab fails to load
function ErrorTab({ name, error }: { name: string; error?: any }) {
  return (
    <div className="flex h-full flex-col items-center justify-center p-8 text-center">
      <AlertTriangle className="mb-4 h-12 w-12 text-red-500" />
      <h3 className="mb-2 text-lg font-medium text-gray-900">Error Loading {name} Tab</h3>
      <p className="text-sm text-gray-500">
        {error ? (error instanceof Error ? error.message : String(error)) : "There was an error loading this tab. Please try again later."}
      </p>
    </div>
  )
}

// Loading component
function LoadingTab() {
  return (
    <div className="flex justify-center items-center py-12">
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent"></div>
    </div>
  )
}

export function Dashboard({
  onLogout,
  onlyPosUpdatedSales,
  hideProductsToPurchaseTab,
  hideAttendanceTab,
  hideTransferTab,
  hideCustomerTab,
  showSalesActions = true,
  showSalesViewModal,
  isLogistics: isLogisticsProp,
}: DashboardProps) {
  const searchParams = useSearchParams()
  const tabParam = searchParams?.get("tab") as TabType | "home" | null
  const pathname = usePathname()
  const activeStaff = useAppSelector(selectActiveStaff)
  const user = useAppSelector(selectUser)
  const isPurchaseManager = activeStaff?.role === "purchase_manager" || Boolean(pathname?.startsWith("/purchase-manager"))
  const isLogistics = isLogisticsProp ?? (activeStaff?.role === "logistics" || Boolean(pathname?.startsWith("/logistics")))
  const isAdminStaff = Boolean(
    (activeStaff?.role === "admin" || (!activeStaff && user?.role === "ADMIN")) &&
      !isPurchaseManager &&
      !isLogistics &&
      activeStaff?.role !== "purchase_manager" &&
      activeStaff?.role !== "logistics" &&
      activeStaff?.role !== "staff" &&
      activeStaff?.role !== "partner",
  )
  const defaultContentTab: TabType = DEFAULT_CONTENT_TAB

  const resolveTab = useCallback((param: TabType | "stock" | "home" | "sales-orders" | null): TabType => {
    if (param === "stock") return "product"
    if (param === "sales" || param === "sales-orders") return "sale"
    if (
      param &&
      ["home", "sale", "sales", "purchase", "product", "trending", "customer", "crm-leads", "transfer", "accounting", "supplier", "platform", "master", "attendance", "requests", "returns", "admin-dashboard", "products-to-purchase", "profile"].includes(
        param,
      )
    ) {
      return param as TabType
    }
    return defaultContentTab
  }, [defaultContentTab])

  const initialTab = resolveTab(tabParam)

  const [activeTab, setActiveTab] = useState<TabType>(initialTab)
  const [lastContentTab, setLastContentTab] = useState<TabType>(
    initialTab === "product" || initialTab === "trending" ? defaultContentTab : initialTab,
  )
  const activeTabRef = useRef(activeTab)
  const lastContentTabRef = useRef(lastContentTab)
  const dispatch = useAppDispatch()
  const company = useAppSelector(selectCompany)
  const device = useAppSelector(selectDevice)
  const deviceLogo = useAppSelector(selectDeviceLogo)
  const resolvedShowSalesViewModal = showSalesViewModal ?? (!isPurchaseManager && !isLogistics)
  const dateRange = useAppSelector(selectDateRange)
  const dateRangeRef = useRef(dateRange)
  useEffect(() => {
    dateRangeRef.current = dateRange
  }, [dateRange])

  const [isLoading, setIsLoading] = useState(true)
  const [dbError, setDbError] = useState<string | null>(null)
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isFooterExpanded, setIsFooterExpanded] = useState(false)
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [staffAuthOpen, setStaffAuthOpen] = useState(false)
  const [isRestoringStaffSession, setIsRestoringStaffSession] = useState(false)
  
  const { canAccessPage } = useStaffRestrictions()

  const canAccessTab = useCallback(
    (tabId: string): boolean => {
      if (!device) return false

      const isAdminSession = !activeStaff || activeStaff.role === "admin"

      // Admin Dashboard is strictly reserved for Admin sessions
      if (tabId === "admin-dashboard" || tabId === "combo-approvals") {
        return Boolean(isAdminSession)
      }

      // Home is available for Admin, Purchase Manager, and Logistics
      if (tabId === "home") {
        return Boolean(isAdminSession || isPurchaseManager || isLogistics)
      }
      
      // Profile page is available for any authenticated staff session
      if (tabId === "profile") {
        return Boolean(activeStaff)
      }
      
      // Allow products-to-purchase if onlyPosUpdatedSales is true and not explicitly hidden
      if (tabId === "products-to-purchase") {
        return Boolean(onlyPosUpdatedSales && !hideProductsToPurchaseTab)
      }

      // Disallow attendance if hideAttendanceTab is true, user is logistics, or user is purchase manager
      if (tabId === "attendance" && (hideAttendanceTab || isLogistics || activeStaff?.role === "logistics" || isPurchaseManager || activeStaff?.role === "purchase_manager")) {
        return false
      }

      // Disallow supplier if user is logistics
      if (tabId === "supplier" && (isLogistics || activeStaff?.role === "logistics")) {
        return false
      }

      // Disallow transfer if hideTransferTab is true, user is logistics, or user is purchase manager
      if (tabId === "transfer" && (hideTransferTab || isLogistics || activeStaff?.role === "logistics" || isPurchaseManager || activeStaff?.role === "purchase_manager")) {
        return false
      }

      // Disallow customer if hideCustomerTab is true or user is purchase manager
      if (tabId === "customer" && (hideCustomerTab || isPurchaseManager || activeStaff?.role === "purchase_manager")) {
        return false
      }

      // Allow crm-leads for admin sessions
      if (tabId === "crm-leads") {
        return isAdminSession
      }

      // 1. Device level check (Super Admin restrictions)
      const deviceAllowedPagesStr = isAdminSession
        ? device.admin_pages ?? "sales-orders,sale,returns,purchase,product,customer,supplier,transfer,platform,master,accounting,attendance,requests,trending,admin-dashboard"
        : device.staff_pages ?? "sales-orders,sale,returns,purchase,product,customer,supplier,transfer,attendance,trending"

      const deviceAllowedPages = deviceAllowedPagesStr.split(",").map((p: string) => p.trim())

      let mappedTabId = tabId
      if (tabId === "sales" || tabId === "sales-orders") mappedTabId = "sale"
      if (tabId === "stock") mappedTabId = "product"

      if (!deviceAllowedPages.includes(mappedTabId)) {
        return false
      }

      // 2. Staff level check (Device Admin restrictions)
      return canAccessPage(mappedTabId as StaffPageId)
    },
    [device, activeStaff, canAccessPage, isLogistics, isPurchaseManager, hideAttendanceTab, hideTransferTab, hideCustomerTab],
  )

  // Navigation items configuration
  const navItems = [
    ...(isPurchaseManager && onlyPosUpdatedSales && !hideProductsToPurchaseTab
      ? [{ id: "products-to-purchase", icon: <ClipboardList className="h-4 w-4" />, label: "Products to Purchase" }]
      : []),
    { id: "sale", icon: <Receipt className="h-4 w-4" />, label: "Sales" },
    ...(!isPurchaseManager && onlyPosUpdatedSales && !hideProductsToPurchaseTab
      ? [{ id: "products-to-purchase", icon: <ClipboardList className="h-4 w-4" />, label: "Products to Purchase" }]
      : []),
    { id: "purchase", icon: <Receipt className="h-4 w-4" />, label: "Purchase" },
    { id: "customer", icon: <User className="h-4 w-4" />, label: "Customers" },
    { id: "crm-leads", icon: <ClipboardList className="h-4 w-4" />, label: "Leads" },
    { id: "attendance", icon: <CalendarDays className="h-4 w-4" />, label: "Attendance" },
    { id: "supplier", icon: <Truck className="h-4 w-4" />, label: "Suppliers" },
    { id: "transfer", icon: <ArrowRightLeft className="h-4 w-4" />, label: "Transfers" },
    { id: "platform", icon: <Store className="h-4 w-4" />, label: "Platforms" },
    { id: "combo-approvals", icon: <Layers className="h-4 w-4" />, label: "Combos" },
    { id: "master", icon: <Database className="h-4 w-4" />, label: "Master Data" },
    { id: "admin-dashboard", icon: <LayoutDashboard className="h-4 w-4" />, label: "Dashboard" },
  ]

  // Primary tabs for bottom navigation (most used)
  const primaryTabs =
    isPurchaseManager && onlyPosUpdatedSales && !hideProductsToPurchaseTab
      ? ["products-to-purchase", "sale", "purchase", "master"]
      : ["sale", ...(onlyPosUpdatedSales && !hideProductsToPurchaseTab ? ["products-to-purchase"] : []), "purchase", "master"]
  const secondaryTabs = ["customer", "crm-leads", "attendance", "supplier", "transfer", "platform", "combo-approvals", "admin-dashboard"]

  // Filtered navigation items based on permission
  const allowedNavItems = useMemo(() => navItems.filter((item: any) => canAccessTab(item.id)), [canAccessTab])
  const allowedPrimaryTabs = useMemo(() => primaryTabs.filter((tabId: string) => canAccessTab(tabId)), [canAccessTab])
  const allowedSecondaryTabs = useMemo(() => secondaryTabs.filter((tabId: string) => canAccessTab(tabId)), [canAccessTab])

  const router = useRouter()
  const { toast } = useToast()
  const getStaffSessionKey = useCallback((deviceId?: number | null) => {
    return deviceId ? `staff_session_device_${deviceId}` : ""
  }, [])

  // Refs for stable references
  const routerRef = useRef(router)
  const dispatchRef = useRef(dispatch)
  
  // Update refs when values change
  useEffect(() => {
    routerRef.current = router
    dispatchRef.current = dispatch
  })

  useEffect(() => {
    activeTabRef.current = activeTab
  }, [activeTab])

  useEffect(() => {
    lastContentTabRef.current = lastContentTab
  }, [lastContentTab])

  // Mount effect - runs once
  useEffect(() => {
    setMounted(true)
  }, [])

  // Refresh device logo/profile from DB (handles stale localStorage and admin logo updates)
  useEffect(() => {
    if (!mounted || !device?.id) return

    let cancelled = false

    getDeviceProfile(device.id).then((result) => {
      if (cancelled || !result.success || !result.data) return

      dispatchRef.current(
        updateDeviceProfile({
          name: result.data.name,
          currency: result.data.currency,
          logo_url: result.data.logo_url,
          staff_pages: result.data.staff_pages,
          admin_pages: result.data.admin_pages,
          company: result.data.company,
        }),
      )
    })

    return () => {
      cancelled = true
    }
  }, [mounted, device?.id])

  // Authentication effect - with stabilized dependencies
  useEffect(() => {
    if (mounted && !user?.id) {
      routerRef.current.push("/")
      return
    }
    if (mounted && user?.id) {
      // STAFF role must not access the accounting/admin dashboard
      if (user.role === "STAFF") {
        routerRef.current.replace("/staff/dashboard")
        return
      }
      setIsLoading(false)
    }
  }, [mounted, user?.id, user?.role])

  useEffect(() => {
    const restoreStaffSession = async () => {
      if (!mounted || !user?.id || !device?.id || activeStaff || isRestoringStaffSession) return

      setIsRestoringStaffSession(true)
      try {
        const sessionKey = getStaffSessionKey(device.id)
        const storedStaffIdRaw = typeof window !== "undefined" ? localStorage.getItem(sessionKey) : null
        const storedStaffId = storedStaffIdRaw ? Number.parseInt(storedStaffIdRaw, 10) : NaN

        if (!storedStaffId || Number.isNaN(storedStaffId)) {
          setStaffAuthOpen(true)
          return
        }

        const staffRes = await getStaffForAuthentication(device.id)
        if (!staffRes.success || !staffRes.data?.length) {
          localStorage.removeItem(sessionKey)
          dispatchRef.current(clearStaff())
          setStaffAuthOpen(true)
          return
        }

        const staffList = (staffRes.data as any[]).filter((member) => member.is_active)
        const matchedStaff = staffList.find((member) => member.id === storedStaffId)
        if (!matchedStaff || !matchedStaff.is_active) {
          if (typeof window !== "undefined") {
            localStorage.removeItem("deviceState")
            localStorage.removeItem(sessionKey)
          }
          dispatchRef.current(clearDeviceData())
          dispatchRef.current(clearStaff())
          toast({
            title: "Entry restricted",
            description: "Your staff account has been deactivated.",
          })
          window.location.href = "/?deactivated=true"
          return
        }

        dispatchRef.current(setStaff(staffList))
        dispatchRef.current(
          activateStaff({
            staffId: storedStaffId,
            allStaff: staffList,
          }),
        )
        try {
          const { restoreStaffSession: restoreServerStaffSession } = await import("@/app/actions/staff-actions")
          await restoreServerStaffSession(storedStaffId, device.id)
        } catch (e) {
          console.warn("Failed to sync server staff session cookie", e)
        }
        setStaffAuthOpen(false)
      } catch {
        setStaffAuthOpen(true)
      } finally {
        setIsRestoringStaffSession(false)
      }
    }

    restoreStaffSession()
  }, [mounted, user?.id, device?.id, activeStaff, isRestoringStaffSession, getStaffSessionKey, toast])

  // If active staff is or becomes inactive, wipe session and redirect to login immediately
  useEffect(() => {
    if (activeStaff && !activeStaff.is_active) {
      if (typeof window !== "undefined") {
        localStorage.removeItem("deviceState")
        if (device?.id) {
          localStorage.removeItem(getStaffSessionKey(device.id))
        }
      }
      dispatchRef.current(clearDeviceData())
      dispatchRef.current(clearStaff())
      toast({
        title: "Entry restricted",
        description: "Your staff account has been deactivated.",
      })
      window.location.href = "/?deactivated=true"
    }
  }, [activeStaff, device?.id, getStaffSessionKey])

  // Verify active staff status on focus or periodically (every 5 minutes, throttled to 30s)
  useEffect(() => {
    if (!device?.id || !activeStaff?.id) return

    let isChecking = false
    let lastChecked = 0

    const checkActive = async () => {
      if (typeof document !== "undefined" && document.hidden) return
      if (isChecking) return
      const now = Date.now()
      if (now - lastChecked < 30000) return // Throttle: at most once every 30 seconds
      isChecking = true
      try {
        const { verifyStaffActiveStatus } = await import("@/app/actions/staff-actions")
        const res = await verifyStaffActiveStatus(activeStaff.id, device.id)
        lastChecked = Date.now()
        if (!res.active || res.restricted) {
          if (typeof window !== "undefined") {
            localStorage.removeItem("deviceState")
            localStorage.removeItem(getStaffSessionKey(device.id))
          }
          dispatchRef.current(clearDeviceData())
          dispatchRef.current(clearStaff())
          toast({
            title: "Entry restricted",
            description: "Your staff account has been deactivated.",
          })
          window.location.href = "/?deactivated=true"
          return
        }
      } catch (_) {
      } finally {
        isChecking = false
      }
    }

    const interval = setInterval(checkActive, 300000) // 5 minutes fallback check
    window.addEventListener("focus", checkActive)

    return () => {
      clearInterval(interval)
      window.removeEventListener("focus", checkActive)
    }
  }, [device?.id, activeStaff?.id, getStaffSessionKey])

  // Tab parameter synchronization
  useEffect(() => {
    const tab = resolveTab(tabParam)
    if (tab === "product" || tab === "trending") {
      setActiveTab(tab)
      return
    }
    setLastContentTab(tab)
    setActiveTab(tab)
  }, [tabParam, resolveTab])

  // Enforce page restrictions: redirect if active tab is restricted
  useEffect(() => {
    if (mounted && !canAccessTab(activeTab)) {
      const fallbackList =
        isPurchaseManager && onlyPosUpdatedSales && !hideProductsToPurchaseTab
          ? (["products-to-purchase", "sale", "purchase", "sales-orders", "returns", "customer", "attendance", "supplier", "transfer", "platform", "master"] as TabType[])
          : (["sales-orders", "sale", "purchase", "returns", "customer", "attendance", "supplier", "transfer", "platform", "master"] as TabType[])
      const fallbackTab = fallbackList.find(
        (tabId) => canAccessTab(tabId),
      )
      if (fallbackTab) {
        setActiveTab(fallbackTab)
      }
    }
  }, [activeStaff, activeTab, canAccessTab, mounted, isPurchaseManager, onlyPosUpdatedSales, hideProductsToPurchaseTab])

  const salesViewParam = searchParams?.get("salesView")
  const salesNavView = salesViewParam === "entry" ? "entry" : "list"
  const isOnSaleTab = activeTab === "sale" || activeTab === "sales"

  const purchaseViewParam = searchParams?.get("purchaseView")
  const purchaseNavView = purchaseViewParam === "entry" ? "entry" : "list"
  const isOnPurchaseTab = activeTab === "purchase"

  const handlePurchaseViewSelect = useCallback((view: "list" | "entry") => {
    setIsAddModalOpen(false)
    setIsMobileMenuOpen(false)
    setIsFooterExpanded(false)
    setLastContentTab("purchase")
    setActiveTab("purchase")

    const url = new URL(window.location.href)
    url.searchParams.set("tab", "purchase")
    url.searchParams.set("purchaseView", view)
    if (view === "list") {
      url.searchParams.delete("editPurchaseId")
    }
    routerRef.current.replace(url.pathname + url.search)
  }, [])

  const handleSalesViewSelect = useCallback((view: "list" | "entry") => {
    setIsAddModalOpen(false)
    setIsMobileMenuOpen(false)
    setIsFooterExpanded(false)
    setLastContentTab("sale")
    setActiveTab("sale")

    const url = new URL(window.location.href)
    url.searchParams.set("tab", "sale")
    url.searchParams.set("salesView", view)
    if (view === "list") {
      url.searchParams.delete("editSaleId")
    }
    routerRef.current.replace(url.pathname + url.search)
  }, [])

  useEffect(() => {
    if (tabParam !== "sales") return
    const url = new URL(window.location.href)
    url.searchParams.set("tab", "sale")
    url.searchParams.set("salesView", "list")
    routerRef.current.replace(url.pathname + url.search)
  }, [tabParam])

  // Handle tab change with URL update
  const handleTabChange = useCallback(
    (tab: TabType) => {
      if (tab === "product" || tab === "trending") {
        if (activeTabRef.current !== "product" && activeTabRef.current !== "trending") {
          setLastContentTab(activeTabRef.current)
        }
      } else {
        setLastContentTab(tab)
      }
      setActiveTab(tab)
      setIsAddModalOpen(false)
      setIsMobileMenuOpen(false)
      setIsFooterExpanded(false)

      // Update URL without full page reload
      const url = new URL(window.location.href)
      url.searchParams.set("tab", tab)
      if (tab === "sale") {
        if (!url.searchParams.get("salesView")) {
          url.searchParams.set("salesView", "list")
        }
      } else if (tab !== "product" && tab !== "trending") {
        url.searchParams.delete("salesView")
      }
      if (tab === "purchase") {
        if (!url.searchParams.get("purchaseView")) {
          url.searchParams.set("purchaseView", "list")
        }
      } else if (tab !== "product" && tab !== "trending") {
        url.searchParams.delete("purchaseView")
      }
      if (tab !== "product" && tab !== "trending") {
        url.searchParams.delete("editSaleId")
        url.searchParams.delete("editPurchaseId")
      }

      // Preserve active global date range in URL
      if (dateRangeRef.current?.from && dateRangeRef.current?.to) {
        url.searchParams.set("from", dateRangeRef.current.from)
        url.searchParams.set("to", dateRangeRef.current.to)
        if (dateRangeRef.current.preset && dateRangeRef.current.preset !== "custom") {
          url.searchParams.set("preset", dateRangeRef.current.preset)
        }
      }

      routerRef.current.replace(url.pathname + url.search)
    },
    [],
  )

  const handleInventoryToggle = useCallback(() => {
    if (activeTabRef.current === "product") {
      handleTabChange(lastContentTabRef.current)
      return
    }
    handleTabChange("product")
  }, [handleTabChange])

  const handleTrendingToggle = useCallback(() => {
    if (activeTabRef.current === "trending") {
      handleTabChange(lastContentTabRef.current)
      return
    }
    handleTabChange("trending")
  }, [handleTabChange])

  const [logoutModalOpen, setLogoutModalOpen] = useState(false)
  const handleLogout = useCallback(async () => {
    try {
      // Clear Redux store first
      if (device?.id && typeof window !== "undefined") {
        localStorage.removeItem(getStaffSessionKey(device.id))
      }
      dispatchRef.current(clearDeviceData())
      dispatchRef.current(clearStaff())

      await logout()

      if (onLogout) {
        onLogout()
      } else {
        routerRef.current.push("/")
      }
    } catch (error) {
      notifyError(toast, "Failed to log out")

      // Even if server logout fails, clear Redux and redirect
      if (device?.id && typeof window !== "undefined") {
        localStorage.removeItem(getStaffSessionKey(device.id))
      }
      dispatchRef.current(clearDeviceData())
      dispatchRef.current(clearStaff())
      routerRef.current.push("/")
    }
  }, [onLogout, toast, device?.id, getStaffSessionKey])

  const handleStaffLogout = useCallback(() => {
    if (device?.id && typeof window !== "undefined") {
      localStorage.removeItem(getStaffSessionKey(device.id))
    }
    dispatchRef.current(clearStaff())
    setStaffAuthOpen(true)
    setIsMobileMenuOpen(false)
    notifySuccess(toast, "Please log in with staff password to continue.", "Staff logged out")
  }, [toast, device?.id, getStaffSessionKey])

  // Don't render anything until mounted (prevents hydration issues)
  if (!mounted || isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="text-center">
          <div className="mx-auto mb-4 h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent"></div>
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    )
  }

  // Render the appropriate tab content with error handling
  const renderTabContent = () => {
    try {
      if (!canAccessTab(activeTab)) {
        return <ErrorTab name={activeTab} error="Access restricted by administrator" />
      }
      const deviceId = device?.id
      const companyId = company?.id || 1
      const contentTab = activeTab === "trending" ? lastContentTab : activeTab

      switch (contentTab) {
        case "product":
          return (
            <ProductTab
              userId={device?.id ?? 0}
              isAddModalOpen={activeTab === "product" && isAddModalOpen}
              onModalClose={() => setIsAddModalOpen(false)}
            />
          )
        case "returns":
          return <MasterDataTab userId={device?.id ?? 0} initialCategory="returns" />
        case "requests":
          return <MasterDataTab userId={device?.id ?? 0} initialCategory="requests" />
        case "sale":
        case "sales":
        case "sales-orders":
          return (
            <SaleTab
              userId={device?.id ?? 0}
              companyId={companyId}
              isAddModalOpen={activeTab === "sale" && isAddModalOpen && showSalesActions}
              onModalClose={() => setIsAddModalOpen(false)}
              mode={salesNavView === "entry" && showSalesActions ? "entry" : "info"}
              onlyPosUpdatedSales={onlyPosUpdatedSales}
              showActions={showSalesActions}
              showViewModal={resolvedShowSalesViewModal}
              isLogistics={isLogistics}
            />
          )
        case "products-to-purchase":
          return (
            <ProductsToPurchaseTab
              deviceId={deviceId!}
              globalDateRange={dateRangeRef.current}
            />
          )
        case "purchase":
          return (
            <PurchaseTab
              userId={device?.id ?? 0}
              mode={purchaseNavView === "entry" ? "entry" : "info"}
            />
          )
        case "customer":
          if (hideCustomerTab || isPurchaseManager || activeStaff?.role === "purchase_manager") {
            return null
          }
          return (
            <CustomerTab userId={device?.id ?? 0} companyId={companyId} />
          )
        case "crm-leads":
          return <StaffLeadsTab isAdmin globalDateRange={dateRange} />
        case "attendance":
          if (hideAttendanceTab || isLogistics || activeStaff?.role === "logistics" || isPurchaseManager || activeStaff?.role === "purchase_manager") {
            return null
          }
          return <AttendanceTab />
        case "supplier":
          if (isLogistics || activeStaff?.role === "logistics") {
            return null
          }
          return (
            <SupplierTab
              userId={device?.id ?? 0}
              isAddModalOpen={activeTab === "supplier" && isAddModalOpen}
              onModalClose={() => setIsAddModalOpen(false)}
            />
          )
        case "transfer":
          if (hideTransferTab || isLogistics || activeStaff?.role === "logistics" || isPurchaseManager || activeStaff?.role === "purchase_manager") {
            return null
          }
          return <TransferTab userId={device?.id ?? 0} />
        case "accounting":
          return <AccountingTab userId={device?.id ?? 0} companyId={companyId} deviceId={deviceId || 0} />
        case "platform":
          return <PlatformTab userId={device?.id ?? 0} />
        case "combo-approvals":
          return <ComboApprovalsTab />
        case "master":
          return <MasterDataTab userId={device?.id ?? 0} />
        case "home":
          return <HomeView userId={device?.id ?? undefined} currency={device?.currency || "AED"} />
        case "admin-dashboard":
          return <AdminDashboardView deviceId={deviceId || 0} companyId={companyId} />
        case "profile":
          return (
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-1">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    const fallbackTab = lastContentTab && lastContentTab !== "profile" ? lastContentTab : "sale"
                    setActiveTab(fallbackTab)
                    const url = new URL(window.location.href)
                    url.searchParams.set("tab", fallbackTab)
                    window.history.pushState({}, "", url.toString())
                  }}
                  className="text-xs font-semibold text-slate-700 hover:text-slate-900 bg-white border border-slate-200 shadow-2xs hover:bg-slate-50"
                >
                  <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
                  Back to Dashboard
                </Button>
              </div>
              <StaffProfileTab />
            </div>
          )
        default:
          return <ErrorTab name={activeTab} />
      }
    } catch (error) {
      console.error(`Error rendering ${activeTab} tab:`, error)
      return <ErrorTab name={activeTab} error={error} />
    }
  }



  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      {dbError && (
        <div className="mb-4 p-4 border border-red-300 bg-red-50 rounded-md">
          <p className="text-red-700 flex items-center">
            <span className="mr-2">⚠️</span>
            <span>Database error: {dbError}</span>
          </p>
        </div>
      )}
      
      {/* Top Navbar */}
      <header className="sticky top-0 z-10 flex h-16 items-center justify-between border-b border-border bg-card px-2 sm:px-4">
        <div className="flex items-center shrink-0 min-w-0 mr-1 sm:mr-3">
          <div
            className={cn(
              "relative mr-1.5 sm:mr-3 h-8 w-8 sm:h-10 sm:w-10 flex-shrink-0",
              (isAdminStaff || isPurchaseManager || isLogistics) && "cursor-pointer"
            )}
            onClick={() => {
              if (isAdminStaff || isPurchaseManager || isLogistics) setActiveTab("home")
            }}
            onKeyDown={(e) => {
              if ((isAdminStaff || isPurchaseManager || isLogistics) && (e.key === "Enter" || e.key === " ")) {
                e.preventDefault()
                setActiveTab("home")
              }
            }}
            role={isAdminStaff || isPurchaseManager || isLogistics ? "button" : undefined}
            tabIndex={isAdminStaff || isPurchaseManager || isLogistics ? 0 : undefined}
            aria-label={isAdminStaff || isPurchaseManager || isLogistics ? "Go to Home" : undefined}
            title={isAdminStaff || isPurchaseManager || isLogistics ? "Home" : undefined}
          >
            {deviceLogo ? (
              <Image
                src={deviceLogo}
                alt={`${isPurchaseManager || isLogistics ? (company?.name || "Company") : (device?.name || "Device")} logo`}
                fill
                className="object-contain"
                priority
                unoptimized={deviceLogo.includes("blob.vercel-storage.com")}
              />
            ) : (
              <BrandLogo variant="icon" width={40} height={40} className="h-full w-full" priority />
            )}
          </div>
          <div className={cn(isPurchaseManager || isLogistics ? "flex" : "hidden sm:flex", "flex-col min-w-0 flex-1")}>
            <span className="text-xs sm:text-xl font-bold text-gray-800 truncate max-w-[110px] sm:max-w-none">
              {company?.name || "Company"}
            </span>
            <div className="flex items-center">
              <div className="w-1.5 h-1.5 sm:w-2 sm:h-2 bg-green-500 rounded-full mr-1 sm:mr-2 animate-pulse flex-shrink-0"></div>
              <span className="text-[10px] sm:text-xs text-gray-500 truncate max-w-[100px] sm:max-w-none">
                {isPurchaseManager
                  ? (activeStaff?.name || "Purchase Manager")
                  : isLogistics
                    ? (activeStaff?.name || "Logistics Staff")
                    : `${device?.name || "Device"} - ${device?.currency || "AED"}`}
              </span>
            </div>
          </div>
        </div>

        {/* Global Date Range Filter */}
        <div className="flex items-center justify-center shrink-0 mx-1 sm:mx-2">
          <GlobalDateFilter />
        </div>

        <div className="flex items-center space-x-2 sm:space-x-4 flex-shrink-0">
          {/* Desktop Controls */}
          <div className="hidden sm:flex items-center space-x-2">
            {isAdminStaff && (
              <NotificationBell deviceId={device?.id} role="admin" />
            )}
            {canAccessTab("product") && (
              <Button
                onClick={handleInventoryToggle}
                variant="ghost"
                size="sm"
                className={cn(
                  "h-9 w-9 rounded-full p-0 hover:bg-violet-50 text-violet-700 hover:text-violet-800",
                  activeTab === "product" && "bg-violet-100",
                )}
                title="Inventory"
              >
                <Package className="h-5 w-5" />
              </Button>
            )}

            {canAccessTab("trending") && (
              <Button
                onClick={handleTrendingToggle}
                variant="ghost"
                size="sm"
                className={cn(
                  "h-9 w-9 rounded-full p-0 hover:bg-orange-50 text-orange-600 hover:text-orange-700",
                  activeTab === "trending" && "bg-orange-100",
                )}
                title="Trending Products"
              >
                <Flame className="h-5 w-5" />
              </Button>
            )}

            {canAccessTab("accounting") && (
              <Button
                onClick={() => handleTabChange("accounting")}
                variant="ghost"
                size="sm"
                className={cn(
                  "h-9 px-3 rounded-full hover:bg-emerald-50 text-emerald-700 font-semibold text-xs flex items-center gap-1.5",
                  activeTab === "accounting" && "bg-emerald-100",
                )}
                title="Accounting"
              >
                <Landmark className="h-4 w-4" />
                <span className="hidden md:inline">Accounting</span>
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-9 w-9 rounded-full p-0 hover:bg-gray-100"
                  title="Staff Profile"
                >
                  <UserCircle2 className="h-4 w-4 text-gray-700" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-56 bg-white border-gray-200"
              >
                <DropdownMenuLabel className="text-gray-900">Staff Profile</DropdownMenuLabel>
                <DropdownMenuSeparator className="bg-gray-200" />
                {activeStaff ? (
                  <>
                    <DropdownMenuItem
                      onClick={() => {
                        setLastContentTab(activeTab === "profile" ? "sale" : activeTab)
                        setActiveTab("profile")
                        const url = new URL(window.location.href)
                        url.searchParams.set("tab", "profile")
                        window.history.pushState({}, "", url.toString())
                      }}
                      className="cursor-pointer py-2"
                    >
                      <User className="mr-2.5 h-5 w-5 text-blue-600 shrink-0" />
                      <div className="flex flex-col">
                        <span className="text-sm font-medium text-gray-900">{activeStaff.name}</span>
                        <span className="text-xs text-gray-500">
                          {activeStaff.role === "admin"
                            ? "Admin role"
                            : activeStaff.role === "purchase_manager"
                              ? "Purchase Manager role"
                              : activeStaff.role === "partner"
                                ? "Partner role"
                                : activeStaff.role === "logistics"
                                  ? "Logistics role"
                                  : "Normal staff role"}
                        </span>
                      </div>
                    </DropdownMenuItem>
                    {!["admin", "purchase_manager", "logistics"].includes((activeStaff.role || "").toLowerCase()) && (
                      <DropdownMenuItem
                        onClick={handleStaffLogout}
                        className="cursor-pointer text-amber-700 hover:bg-amber-50"
                      >
                        <LogOut className="mr-2 h-4 w-4" />
                        Staff Logout
                      </DropdownMenuItem>
                    )}
                  </>
                ) : (
                  <div className="px-2 py-2 text-sm text-amber-600">No staff authenticated</div>
                )}
                <DropdownMenuSeparator className="bg-gray-200" />
                <DropdownMenuItem
                  onClick={() => (activeStaff ? setLogoutModalOpen(true) : handleLogout())}
                  className="cursor-pointer text-red-600 hover:bg-red-50 font-medium"
                >
                  <Power className="mr-2 h-4 w-4" />
                  Logout
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {/* Mobile Controls */}
          <div className="flex sm:hidden items-center space-x-2">
            {isAdminStaff && (
              <NotificationBell deviceId={device?.id} role="admin" />
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-9 w-9 rounded-full p-0 hover:bg-slate-100 text-slate-700"
                  title="Menu"
                  aria-label="Open menu"
                >
                  <Menu className="h-5 w-5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56 bg-white border-slate-200 shadow-lg">
                {activeStaff && (
                  <DropdownMenuItem
                    onClick={() => {
                      setLastContentTab(activeTab === "profile" ? "sale" : activeTab)
                      setActiveTab("profile")
                      const url = new URL(window.location.href)
                      url.searchParams.set("tab", "profile")
                      window.history.pushState({}, "", url.toString())
                    }}
                    className="cursor-pointer px-2 py-1.5 border-b border-slate-100 mb-1 flex items-center gap-2"
                  >
                    <User className="h-4 w-4 text-blue-600 shrink-0" />
                    <div className="flex flex-col">
                      <div className="text-sm font-medium text-slate-800">{activeStaff.name}</div>
                      <div className="text-xs text-slate-500 capitalize">{activeStaff.role}</div>
                    </div>
                  </DropdownMenuItem>
                )}
                {canAccessTab("product") && (
                  <DropdownMenuItem
                    onClick={handleInventoryToggle}
                    className="cursor-pointer text-slate-700 hover:bg-violet-50 font-medium"
                  >
                    <Package className="mr-2 h-4 w-4 text-violet-700" />
                    Inventory
                  </DropdownMenuItem>
                )}
                {canAccessTab("trending") && (
                  <DropdownMenuItem
                    onClick={handleTrendingToggle}
                    className="cursor-pointer text-slate-700 hover:bg-orange-50 font-medium"
                  >
                    <Flame className="mr-2 h-4 w-4 text-orange-600" />
                    Trending
                  </DropdownMenuItem>
                )}
                {isAdminStaff && canAccessTab("accounting") && (
                  <DropdownMenuItem
                    onClick={() => handleTabChange("accounting")}
                    className="cursor-pointer text-slate-700 hover:bg-emerald-50 font-medium"
                  >
                    <Landmark className="mr-2 h-4 w-4 text-emerald-700" />
                    Accounting
                  </DropdownMenuItem>
                )}
                {activeStaff && !["admin", "purchase_manager", "logistics"].includes((activeStaff.role || "").toLowerCase()) && (
                  <DropdownMenuItem
                    onClick={handleStaffLogout}
                    className="cursor-pointer text-amber-700 hover:bg-amber-50"
                  >
                    <LogOut className="mr-2 h-4 w-4" />
                    Staff Logout
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() => (activeStaff ? setLogoutModalOpen(true) : handleLogout())}
                  className="cursor-pointer text-red-600 hover:bg-red-50 font-medium border-t border-slate-100 mt-1"
                >
                  <Power className="mr-2 h-4 w-4" />
                  Logout
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Mobile Dropdown Menu */}
      {isMobileMenuOpen && (
        <div className="z-20 border-b border-border bg-card sm:hidden">
          <div className="space-y-3 px-4 py-3">
            <div>
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">
                Date Range
              </p>
              <GlobalDateFilter className="w-full justify-between" />
            </div>
            <div className="border-t border-border pt-2">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                Account
              </p>
              <div className="space-y-2">
                <div
                  className={cn("rounded-lg bg-muted/50 p-2", activeStaff && "cursor-pointer hover:bg-muted/80 transition-colors")}
                  onClick={() => {
                    if (!activeStaff) return
                    setLastContentTab(activeTab === "profile" ? "sale" : activeTab)
                    setActiveTab("profile")
                    setIsMobileMenuOpen(false)
                    const url = new URL(window.location.href)
                    url.searchParams.set("tab", "profile")
                    window.history.pushState({}, "", url.toString())
                  }}
                >
                  <p className="text-xs text-gray-600">
                    {activeStaff ? (
                      <>
                        Staff: <span className="font-semibold">{activeStaff.name}</span>
                      </>
                    ) : (
                      "Staff not authenticated"
                    )}
                  </p>
                  {activeStaff && (
                    <Button
                      onClick={() => {
                        setLastContentTab(activeTab === "profile" ? "sale" : activeTab)
                        setActiveTab("profile")
                        setIsMobileMenuOpen(false)
                        const url = new URL(window.location.href)
                        url.searchParams.set("tab", "profile")
                        window.history.pushState({}, "", url.toString())
                      }}
                      variant="outline"
                      size="sm"
                      className="mt-2 mr-2 h-7 border-blue-300 text-blue-700 hover:bg-blue-50"
                    >
                      <User className="mr-1.5 h-3.5 w-3.5" />
                      Profile
                    </Button>
                  )}
                  {activeStaff && !["admin", "purchase_manager", "logistics"].includes((activeStaff.role || "").toLowerCase()) ? (
                    <Button
                      onClick={handleStaffLogout}
                      variant="outline"
                      size="sm"
                      className="mt-2 h-7 border-amber-300 text-amber-700 hover:bg-amber-50"
                    >
                      Staff Logout
                    </Button>
                  ) : null}
      {activeStaff && (
        <AttendanceSessionModals
          logoutOpen={logoutModalOpen}
          onLogoutOpenChange={setLogoutModalOpen}
          onConfirmLogout={handleLogout}
        />
      )}
                </div>
              </div>
            </div> 
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto px-2 sm:px-4 pt-3 sm:pt-6 pb-4 sm:pb-20">
        {dbError && (
          <FormAlert
            type="error"
            title="Database Connection Error"
            message={`${dbError} Some features may be limited.`}
            className="mb-6"
          />
        )}

        <div className="pb-4 mb-20 sm:mb-0">{renderTabContent()}</div>
      </main>

      {/* Bottom Navigation - Mobile */}
      <div className="sm:hidden">
        {/* Backdrop Overlay when expanded */}
        {isFooterExpanded && (
          <div
            className="fixed inset-0 z-40 bg-slate-950/40 backdrop-blur-[2px] transition-opacity duration-300 sm:hidden"
            onClick={() => setIsFooterExpanded(false)}
          />
        )}

        <div className="fixed inset-x-0 bottom-0 z-50">
          {/* Secondary tabs drawer */}
          <div
            className={`border-t border-slate-200 bg-white/95 backdrop-blur-md rounded-t-2xl shadow-2xl transition-all duration-300 ease-out transform ${
              isFooterExpanded
                ? "translate-y-0 opacity-100"
                : "translate-y-full opacity-0 pointer-events-none"
            }`}
          >
            {/* Drawer Handle */}
            <div className="flex justify-center pt-2.5 pb-1 cursor-pointer" onClick={() => setIsFooterExpanded(false)}>
              <div className="h-1.5 w-10 rounded-full bg-slate-300 hover:bg-slate-400 transition-colors" />
            </div>

            <div className="safe-area-inset-bottom grid grid-cols-3 gap-2 px-3 py-2 border-b border-slate-100 max-h-[60vh] overflow-y-auto">
              {allowedSecondaryTabs.map((tabId: string) => {
                const item = navItems.find((nav) => nav.id === tabId)
                if (!item) return null

                return (
                  <MobileNavItem
                    key={item.id}
                    icon={item.icon}
                    label={item.label}
                    iconOnly={Boolean((item as any).iconOnly)}
                    isActive={activeTab === item.id}
                    onClick={() => {
                      handleTabChange(item.id as TabType)
                      setIsFooterExpanded(false)
                    }}
                  />
                )
              })}
            </div>
          </div>

          {/* Primary tabs bar */}
          <div className="border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe">
            <div className="grid grid-cols-4 h-16 items-center px-1">
              {allowedPrimaryTabs.map((tabId: string) => {
                if (tabId === "purchase") {
                  return (
                    <PurchaseNavSegment
                      key="purchase"
                      activeView={purchaseNavView}
                      isOnPurchaseTab={isOnPurchaseTab}
                      onSelect={handlePurchaseViewSelect}
                      compact
                    />
                  )
                }

                if (tabId === "sale") {
                  if (!showSalesActions) {
                    const item = navItems.find((nav) => nav.id === tabId)
                    return (
                      <MobileNavItem
                        key="sale"
                        icon={item?.icon || <Receipt className="h-4 w-4" />}
                        label={item?.label || "Sales"}
                        iconOnly={Boolean((item as any)?.iconOnly)}
                        isActive={activeTab === "sale"}
                        onClick={() => handleTabChange("sale")}
                      />
                    )
                  }
                  return (
                    <SalesNavSegment
                      key="sale"
                      activeView={salesNavView}
                      isOnSaleTab={isOnSaleTab}
                      onSelect={handleSalesViewSelect}
                      compact
                    />
                  )
                }

                const item = navItems.find((nav) => nav.id === tabId)
                if (!item) return null

                return (
                  <MobileNavItem
                    key={item.id}
                    icon={item.icon}
                    label={item.label}
                    iconOnly={Boolean((item as any).iconOnly)}
                    isActive={activeTab === item.id}
                    onClick={() => handleTabChange(item.id as TabType)}
                  />
                )
              })}

              <button
                type="button"
                onClick={() => setIsFooterExpanded(!isFooterExpanded)}
                className={cn(
                  "flex flex-col items-center justify-center h-full rounded-xl transition-all duration-200 active:scale-95",
                  isFooterExpanded
                    ? "bg-violet-50 text-violet-700 font-semibold shadow-xs"
                    : "text-slate-600 hover:bg-slate-50"
                )}
              >
                <div className="mb-0.5">
                  {isFooterExpanded ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronUp className="h-4 w-4" />
                  )}
                </div>
                <span className="text-[11px] font-medium leading-tight">
                  {isFooterExpanded ? "Less" : "More"}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Desktop Navigation */}
      <nav className="hidden sm:block sticky bottom-0">
        <div className="flex h-16 items-center justify-around border-t border-border bg-card">
          {allowedNavItems.map((item: any) => {
            if (item.id === "purchase") {
              return (
                <PurchaseNavSegment
                  key={item.id}
                  activeView={purchaseNavView}
                  isOnPurchaseTab={isOnPurchaseTab}
                  onSelect={handlePurchaseViewSelect}
                />
              )
            }

            if (item.id === "sale") {
              if (!showSalesActions) {
                return (
                  <NavItem
                    key={item.id}
                    icon={item.icon}
                    label={item.label}
                    iconOnly={Boolean((item as any).iconOnly)}
                    isActive={activeTab === item.id}
                    onClick={() => handleTabChange(item.id as TabType)}
                  />
                )
              }
              return (
                <SalesNavSegment
                  key={item.id}
                  activeView={salesNavView}
                  isOnSaleTab={isOnSaleTab}
                  onSelect={handleSalesViewSelect}
                />
              )
            }

            return (
              <NavItem
                key={item.id}
                icon={item.icon}
                label={item.label}
                iconOnly={Boolean((item as any).iconOnly)}
                isActive={activeTab === item.id}
                onClick={() => handleTabChange(item.id as TabType)}
              />
            )
          })}
        </div>
      </nav>

      <TrendingDrawer
        open={activeTab === "trending"}
        onOpenChange={(open) => {
          if (!open) handleTabChange(lastContentTabRef.current)
        }}
        userId={device?.id || 0}
      />

      {device?.id ? (
        <StaffAuthModal
          deviceId={device.id}
          isOpen={staffAuthOpen}
          onAuthenticated={(staffId) => {
            localStorage.setItem(getStaffSessionKey(device.id), String(staffId))
            setStaffAuthOpen(false)
          }}
          onLogout={handleLogout}
        />
      ) : null}
      {activeStaff && (
        <AttendanceSessionModals
          logoutOpen={logoutModalOpen}
          onLogoutOpenChange={setLogoutModalOpen}
          onConfirmLogout={handleLogout}
        />
      )}
    </div>
  )
}

// Memoized navigation components for better performance
interface SalesNavSegmentProps {
  activeView: "list" | "entry"
  isOnSaleTab: boolean
  onSelect: (view: "list" | "entry") => void
  compact?: boolean
}

const SalesNavSegment = React.memo(function SalesNavSegment({
  activeView,
  isOnSaleTab,
  onSelect,
  compact = false,
}: SalesNavSegmentProps) {
  if (compact) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center h-full px-0.5">
        <div
          className={cn(
            "relative flex items-center justify-between w-full h-11 rounded-xl p-0.5 border transition-all duration-200",
            isOnSaleTab
              ? "bg-violet-50/80 border-violet-200 text-violet-700 shadow-xs"
              : "bg-slate-50 border-slate-200/80 text-slate-600 hover:bg-slate-100/70"
          )}
        >
          <button
            type="button"
            role="tab"
            aria-selected={isOnSaleTab && activeView === "list"}
            onClick={() => onSelect("list")}
            className={cn(
              "flex flex-1 flex-col items-center justify-center h-full rounded-lg transition-all text-center min-w-0 py-0.5",
              isOnSaleTab && activeView === "list"
                ? "bg-white text-violet-700 font-semibold shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            )}
            title="Sales List"
          >
            <Receipt className="h-3.5 w-3.5 shrink-0" />
            <span className="text-[10px] font-medium leading-tight truncate w-full px-0.5">Sales</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isOnSaleTab && activeView === "entry"}
            aria-label="New Sale"
            title="New Sale"
            onClick={() => onSelect("entry")}
            className={cn(
              "flex h-8 w-7 items-center justify-center rounded-lg transition-all shrink-0 ml-0.5 active:scale-95",
              isOnSaleTab && activeView === "entry"
                ? "bg-violet-600 text-white shadow-xs"
                : "bg-slate-200/80 text-slate-700 hover:bg-slate-300/80"
            )}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="flex flex-1 flex-col items-center justify-center px-1 py-2"
      role="tablist"
      aria-label="Sales views"
    >
      <div className="inline-flex w-full max-w-[148px] rounded-lg border border-slate-200 bg-[#F1F4F9] p-1 shadow-sm">
        <button
          type="button"
          role="tab"
          aria-selected={isOnSaleTab && activeView === "list"}
          onClick={() => onSelect("list")}
          className={cn(
            "flex flex-1 flex-col items-center justify-center rounded-md px-2 py-1.5 text-[10px] sm:text-xs font-medium transition-all duration-200",
            isOnSaleTab && activeView === "list"
              ? "bg-white text-violet-700 shadow-sm"
              : "text-muted-foreground hover:text-slate-900",
          )}
        >
          <Receipt className="h-3.5 w-3.5" />
          <span className="mt-0.5 leading-none">Sales</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={isOnSaleTab && activeView === "entry"}
          aria-label="New sale"
          title="New sale"
          onClick={() => onSelect("entry")}
          className={cn(
            "flex flex-1 flex-col items-center justify-center rounded-md px-2 py-1.5 font-medium transition-all duration-200",
            isOnSaleTab && activeView === "entry"
              ? "bg-white text-violet-700 shadow-sm"
              : "text-muted-foreground hover:text-slate-900",
          )}
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
})

interface PurchaseNavSegmentProps {
  activeView: "list" | "entry"
  isOnPurchaseTab: boolean
  onSelect: (view: "list" | "entry") => void
  compact?: boolean
}

const PurchaseNavSegment = React.memo(function PurchaseNavSegment({
  activeView,
  isOnPurchaseTab,
  onSelect,
  compact = false,
}: PurchaseNavSegmentProps) {
  if (compact) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center h-full px-0.5">
        <div
          className={cn(
            "relative flex items-center justify-between w-full h-11 rounded-xl p-0.5 border transition-all duration-200",
            isOnPurchaseTab
              ? "bg-violet-50/80 border-violet-200 text-violet-700 shadow-xs"
              : "bg-slate-50 border-slate-200/80 text-slate-600 hover:bg-slate-100/70"
          )}
        >
          <button
            type="button"
            role="tab"
            aria-selected={isOnPurchaseTab && activeView === "list"}
            onClick={() => onSelect("list")}
            className={cn(
              "flex flex-1 flex-col items-center justify-center h-full rounded-lg transition-all text-center min-w-0 py-0.5",
              isOnPurchaseTab && activeView === "list"
                ? "bg-white text-violet-700 font-semibold shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            )}
            title="Purchases List"
          >
            <Receipt className="h-3.5 w-3.5 shrink-0" />
            <span className="text-[10px] font-medium leading-tight truncate w-full px-0.5">Purchases</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isOnPurchaseTab && activeView === "entry"}
            aria-label="New Purchase"
            title="New Purchase"
            onClick={() => onSelect("entry")}
            className={cn(
              "flex h-8 w-7 items-center justify-center rounded-lg transition-all shrink-0 ml-0.5 active:scale-95",
              isOnPurchaseTab && activeView === "entry"
                ? "bg-violet-600 text-white shadow-xs"
                : "bg-slate-200/80 text-slate-700 hover:bg-slate-300/80"
            )}
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div
      className="flex flex-1 flex-col items-center justify-center px-1 py-2"
      role="tablist"
      aria-label="Purchase views"
    >
      <div className="inline-flex w-full max-w-[148px] rounded-lg border border-slate-200 bg-[#F1F4F9] p-1 shadow-sm">
        <button
          type="button"
          role="tab"
          aria-selected={isOnPurchaseTab && activeView === "list"}
          onClick={() => onSelect("list")}
          className={cn(
            "flex flex-1 flex-col items-center justify-center rounded-md px-2 py-1.5 text-[10px] sm:text-xs font-medium transition-all duration-200",
            isOnPurchaseTab && activeView === "list"
              ? "bg-white text-violet-700 shadow-sm"
              : "text-muted-foreground hover:text-slate-900",
          )}
        >
          <Receipt className="h-3.5 w-3.5" />
          <span className="mt-0.5 leading-none">Purchases</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={isOnPurchaseTab && activeView === "entry"}
          aria-label="New purchase"
          title="New purchase"
          onClick={() => onSelect("entry")}
          className={cn(
            "flex flex-1 flex-col items-center justify-center rounded-md px-2 py-1.5 font-medium transition-all duration-200",
            isOnPurchaseTab && activeView === "entry"
              ? "bg-white text-violet-700 shadow-sm"
              : "text-muted-foreground hover:text-slate-900",
          )}
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
})

interface NavItemProps {
  icon: React.ReactNode
  label: string
  iconOnly?: boolean
  isActive: boolean
  onClick: () => void
}

const NavItem = React.memo(function NavItem({ icon, label, iconOnly = false, isActive, onClick }: NavItemProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`flex flex-1 flex-col items-center justify-center transition-all duration-200 py-2 ${
        isActive ? "text-violet-700" : "text-muted-foreground"
      }`}
      onClick={onClick}
    >
      <div
        className={
          iconOnly
            ? `flex h-10 w-10 items-center justify-center rounded-full border shadow-sm ${
                isActive
                  ? "border-violet-600 bg-violet-600 text-white"
                  : "border-border bg-card"
              }`
            : "mb-1"
        }
      >
        {icon}
      </div>
      {!iconOnly ? <span className="text-xs font-medium leading-tight">{label}</span> : null}
    </button>
  )
})

const MobileNavItem = React.memo(function MobileNavItem({ icon, label, iconOnly = false, isActive, onClick }: NavItemProps) {
  return (
    <button
      type="button"
      className={cn(
        "flex flex-col items-center justify-center py-2 px-1 rounded-xl transition-all duration-200 active:scale-95 w-full",
        isActive ? "bg-violet-50 text-violet-700 font-semibold shadow-xs" : "text-slate-600 hover:bg-slate-50"
      )}
      onClick={onClick}
    >
      <div
        className={
          iconOnly
            ? `flex h-9 w-9 items-center justify-center rounded-full border shadow-sm ${
                isActive
                  ? "border-violet-600 bg-violet-600 text-white"
                  : "border-border bg-card"
              }`
            : "mb-1 text-current"
        }
      >
        {icon}
      </div>
      {!iconOnly ? <span className="text-[11px] font-medium leading-tight truncate max-w-full text-center px-0.5">{label}</span> : null}
    </button>
  )
})

export default Dashboard
