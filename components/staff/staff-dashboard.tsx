"use client"

import { useState, useEffect, useCallback } from "react"
import { useRouter } from "next/navigation"
import { 
  LayoutDashboard, 
  ShoppingCart, 
  Users, 
  LogOut, 
  UserCircle,
  Menu,
  X,
  CreditCard,
  Package,
  Plus,
  Banknote,
  DollarSign,
  AlertTriangle,
  Calendar as CalendarIcon,
  TrendingUp,
  Activity,
  Briefcase,
  Loader2,
  Flame,
  Truck,
  Store,
  Home,
  Layers,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { staffLogout } from "@/app/actions/staff-auth-actions"
import { getStaffDashboardStats, verifyStaffActiveStatus } from "@/app/actions/staff-actions"
import { useAppDispatch, useAppSelector } from "@/store/hooks"
import { clearDeviceData, selectDevice } from "@/store/slices/deviceSlice"
import { clearStaff, selectActiveStaff } from "@/store/slices/staffSlice"
import { selectDateRange } from "@/store/slices/dateRangeSlice"
import { useToast } from "@/components/ui/use-toast"
import { BrandLogo } from "@/components/brand-logo"
import NotificationBell from "@/components/notifications/notification-bell"
import StaffAttendance from "./staff-attendance"
import StaffInventoryTab from "./staff-inventory-tab"
import { TodaySalesList } from "@/components/shared/job-card"
import { JobCardModal } from "@/components/shared/job-card/job-card-modal"
import { StaffCustomerTab } from "./customers/staff-customer-tab"
import { StaffSalesChart } from "./staff-sales-chart"
import StaffProfileTab from "./staff-profile-tab"
import AttendanceSessionModals from "@/components/attendance/attendance-session-modals"
import StaffLeadsTab from "./leads/staff-leads-tab"
import TrendingInlineView from "@/components/products/trending-inline-view"
import HomeView from "@/components/dashboard/home-view"
import SupplierTab from "@/components/dashboard/supplier-tab"
import PlatformTab from "@/components/dashboard/platform-tab"
import ProductCombosTab from "./product-combos-tab"
import GlobalDateFilter from "@/components/dashboard/global-date-filter"

type Tab = "store-home" | "home" | "profile" | "customers" | "inventory" | "leads" | "trending" | "supplier" | "platform" | "product-combos"

interface StaffDashboardProps {
  initialTab?: Tab
}

export default function StaffDashboard({ initialTab }: StaffDashboardProps = {}) {
  const router = useRouter()
  const { toast } = useToast()
  const dispatch = useAppDispatch()
  const device = useAppSelector(selectDevice)
  const activeStaff = useAppSelector(selectActiveStaff)
  const dateRange = useAppSelector(selectDateRange)

  const isMediaManager = activeStaff?.role === "media_manager"
  const isNormalStaff = activeStaff?.role === "staff"

  const [activeTab, setActiveTab] = useState<Tab>(() => {
    if (initialTab) {
      if (activeStaff?.role === "media_manager" && (initialTab === "supplier" || initialTab === "customers")) {
        return "inventory"
      }
      return initialTab
    }
    if (activeStaff?.role === "media_manager") return "store-home"
    return "store-home"
  })

  useEffect(() => {
    if (isMediaManager && (activeTab === "supplier" || activeTab === "customers")) {
      setActiveTab("inventory")
    }
  }, [isMediaManager, activeTab])
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)
  const [logoutModalOpen, setLogoutModalOpen] = useState(false)
  const [isJobCardModalOpen, setIsJobCardModalOpen] = useState(false)
  const [selectedCustomerForJobCard, setSelectedCustomerForJobCard] = useState<any>(null)
  const [chartSummary, setChartSummary] = useState({ sales: 0, orders: 0 })
  const [dashboardStats, setDashboardStats] = useState<any>(null)
  const [isLoadingStats, setIsLoadingStats] = useState(false)
  const [statsError, setStatsError] = useState<string | null>(null)
  const [fetchedStaffName, setFetchedStaffName] = useState<string>("")
  const [refreshKey, setRefreshKey] = useState(0)
  const [mounted, setMounted] = useState(false)
  const [unreadLeadCount, setUnreadLeadCount] = useState<number>(0)

  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab)
    }
  }, [initialTab])

  useEffect(() => {
    if (isMediaManager && (activeTab === "home" || activeTab === "leads")) {
      setActiveTab("inventory")
    }
  }, [isMediaManager, activeTab])

  const fetchStats = useCallback(() => {
    if (device?.id) {
      setIsLoadingStats(true)
      setStatsError(null)
      getStaffDashboardStats(device.id, dateRange.from, dateRange.to)
        .then(res => {
          if (res.success && res.data) {
            setDashboardStats(res.data)
            if (res.data.staffName) {
              setFetchedStaffName(res.data.staffName)
            }
          } else {
            if (res.restricted || res.message === "Unauthorized" || res.message === "Entry restricted" || res.message?.toLowerCase().includes("inactive")) {
              if (typeof window !== "undefined") {
                localStorage.removeItem("deviceState")
                if (device?.id) {
                  localStorage.removeItem(`staff_session_device_${device.id}`)
                }
              }
              dispatch(clearStaff())
              dispatch(clearDeviceData())
              toast({
                title: "Entry restricted",
                description: "Your staff account has been deactivated.",
              })
              window.location.href = "/?deactivated=true"
              return
            }
            setStatsError(res.message || "Failed to load stats")
          }
        })
        .catch(() => {
          // Avoid red error toasts during background fetches
        })
        .finally(() => {
          setIsLoadingStats(false)
        })
    }
  }, [device?.id, dateRange.from, dateRange.to, dispatch, router, toast])

  // Verify staff is still active in database on focus or periodically (every 5 minutes, throttled to 30s)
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
        const res = await verifyStaffActiveStatus(activeStaff.id, device.id)
        lastChecked = Date.now()
        if (!res.active || res.restricted) {
          if (typeof window !== "undefined") {
            localStorage.removeItem("deviceState")
            if (device?.id) {
              localStorage.removeItem(`staff_session_device_${device.id}`)
            }
          }
          dispatch(clearStaff())
          dispatch(clearDeviceData())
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
  }, [device?.id, activeStaff?.id, dispatch])

  // Fetch dashboard stats when tab changes to home, device changes, or date range changes
  useEffect(() => {
    if (activeTab === "home" && !isMediaManager) {
      fetchStats()
    }
  }, [activeTab, fetchStats, isMediaManager])

  const refreshDashboard = useCallback(() => {
    fetchStats()
    setRefreshKey(prev => prev + 1)
  }, [fetchStats])

  const userName = fetchedStaffName || activeStaff?.name || device?.user?.name || ""

  const handleLogout = async () => {
    try {
      // Clear localStorage for this device
      if (device?.id && typeof window !== "undefined") {
        localStorage.removeItem(`staff_session_device_${device.id}`)
      }
      // Clear Redux state so LoginForm does not redirect back
      dispatch(clearDeviceData())
      dispatch(clearStaff())
      // Clear the ims_staff_session JWT cookie
      await staffLogout()
      router.replace("/")
    } catch (error) {
      // Even if the server call fails, clear local state and redirect
      dispatch(clearDeviceData())
      dispatch(clearStaff())
      if (typeof window !== "undefined") {
        localStorage.removeItem("deviceState")
      }
      router.replace("/")
    }
  }

  // Helper to format currency values
  const formatCurrencyValue = (value: number) => {
    return new Intl.NumberFormat("en-US", { 
      style: "currency", 
      currency: device?.currency || "INR", 
      maximumFractionDigits: 0 
    }).format(value).replace(/^[a-zA-Z]+/, (match) => match + " ")
  }

  // Determine dynamic label for the date period
  const getDatePeriodLabel = () => {
    if (dateRange.preset === "today") return "Today's"
    if (dateRange.preset === "yesterday") return "Yesterday's"
    if (dateRange.preset === "this_week") return "This Week's"
    if (dateRange.preset === "last_week") return "Last Week's"
    if (dateRange.preset === "last7days") return "Last 7 Days"
    if (dateRange.preset === "this_month") return "This Month's"
    if (dateRange.preset === "last_month") return "Last Month's"
    return "Selected Period"
  }

  const NavigationMenu = () => {
    if (isMediaManager) {
      return (
        <nav className="flex-1 space-y-1 p-2">
          <Button
            variant={activeTab === "store-home" ? "secondary" : "ghost"}
            className="w-full justify-start"
            onClick={() => { setActiveTab("store-home"); setIsMobileMenuOpen(false) }}
          >
            <Home className="mr-3 h-5 w-5" />
            Home
          </Button>

          <Button
            variant={activeTab === "inventory" ? "secondary" : "ghost"}
            className="w-full justify-start"
            onClick={() => { setActiveTab("inventory"); setIsMobileMenuOpen(false) }}
          >
            <Package className="mr-3 h-5 w-5" />
            Inventory
          </Button>

          <Button
            variant={activeTab === "trending" ? "secondary" : "ghost"}
            className="w-full justify-start"
            onClick={() => { setActiveTab("trending"); setIsMobileMenuOpen(false) }}
          >
            <Flame className="mr-3 h-5 w-5" />
            Trending Products
          </Button>

          <Button
            variant={activeTab === "product-combos" ? "secondary" : "ghost"}
            className="w-full justify-start"
            onClick={() => { setActiveTab("product-combos"); setIsMobileMenuOpen(false) }}
          >
            <Layers className="mr-3 h-5 w-5" />
            Product Combos
          </Button>

          <Button
            variant={activeTab === "platform" ? "secondary" : "ghost"}
            className="w-full justify-start"
            onClick={() => { setActiveTab("platform"); setIsMobileMenuOpen(false) }}
          >
            <Store className="mr-3 h-5 w-5" />
            Platforms
          </Button>
        </nav>
      )
    }

    return (
      <nav className="flex-1 space-y-1 p-2">
        <Button
          variant={activeTab === "store-home" ? "secondary" : "ghost"}
          className="w-full justify-start"
          onClick={() => { setActiveTab("store-home"); setIsMobileMenuOpen(false) }}
        >
          <Home className="mr-3 h-5 w-5" />
          Home
        </Button>

        <Button
          variant={activeTab === "home" ? "secondary" : "ghost"}
          className="w-full justify-start"
          onClick={() => { setActiveTab("home"); setIsMobileMenuOpen(false) }}
        >
          <LayoutDashboard className="mr-3 h-5 w-5" />
          Dashboard
        </Button>

        <Button
          variant={activeTab === "customers" ? "secondary" : "ghost"}
          className="w-full justify-start"
          onClick={() => { setActiveTab("customers"); setIsMobileMenuOpen(false) }}
        >
          <Users className="mr-3 h-5 w-5" />
          Customer List
        </Button>

        <Button
          variant={activeTab === "leads" ? "secondary" : "ghost"}
          className="w-full justify-start"
          onClick={() => { setActiveTab("leads"); setIsMobileMenuOpen(false) }}
        >
          <Briefcase className="mr-3 h-5 w-5" />
          CRM Leads
          {isNormalStaff && unreadLeadCount > 0 && (
            <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white shadow-sm ring-1 ring-white">
              {unreadLeadCount > 99 ? "99+" : unreadLeadCount}
            </span>
          )}
        </Button>

        <Button
          variant={activeTab === "inventory" ? "secondary" : "ghost"}
          className="w-full justify-start"
          onClick={() => { setActiveTab("inventory"); setIsMobileMenuOpen(false) }}
        >
          <Package className="mr-3 h-5 w-5" />
          Inventory
        </Button>
      </nav>
    )
  }

  // Stat card with loading state
  const StatCard = ({ 
    label, 
    value, 
    subtitle, 
    icon: Icon, 
    gradientFrom, 
    gradientTo, 
    textColor, 
    iconBgOpacity = "opacity-20",
    isMonetary = false 
  }: {
    label: string
    value: number | string
    subtitle: string
    icon: any
    gradientFrom: string
    gradientTo: string
    textColor: string
    iconBgOpacity?: string
    isMonetary?: boolean
  }) => (
    <div className={`bg-gradient-to-br from-[${gradientFrom}] to-[${gradientTo}] p-4 rounded-xl shadow-md border-0 flex flex-col justify-between text-white relative overflow-hidden group`}>
      <div className={`absolute -right-4 -top-4 ${iconBgOpacity} transform group-hover:scale-110 transition-transform duration-300`}>
        <Icon className="h-20 w-20" />
      </div>
      <div className="relative z-10">
        <div className="flex justify-between items-start">
          <p className={`text-[11px] font-bold uppercase tracking-wider ${textColor}`}>{label}</p>
          <Icon className={`h-5 w-5 ${textColor}`} />
        </div>
        {isLoadingStats ? (
          <div className="mt-2 flex items-center gap-2">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : statsError ? (
          <h3 className="mt-2 text-lg font-bold text-red-200 truncate">Error</h3>
        ) : (
          <h3 
            className="mt-2 text-2xl sm:text-3xl font-extrabold truncate" 
            title={isMonetary ? formatCurrencyValue(typeof value === 'number' ? value : 0) : String(value)}
          >
            {isMonetary ? formatCurrencyValue(typeof value === 'number' ? value : 0) : value}
          </h3>
        )}
        <p className={`mt-2 text-[11px] font-medium ${textColor}`}>{subtitle}</p>
      </div>
    </div>
  )

  if (!mounted) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-50">
        <div className="text-center">
          <Loader2 className="mx-auto mb-4 h-8 w-8 animate-spin text-gray-400" />
          <p className="text-gray-500">Loading dashboard...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full w-full">
      {/* Desktop Sidebar */}
      <div className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 bg-white border-r">
        <div className="flex flex-col flex-grow pt-5 overflow-y-auto">
          <div className="flex items-center flex-shrink-0 px-4 mb-5">
            <BrandLogo overrideSrc={device?.logo_url || undefined} />
          </div>
          <div className="px-4 pb-4 flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Staff Portal</p>
              {device?.name && (
                <p className="text-sm font-medium text-slate-800 mt-1 truncate" title={device.name}>
                  {device.name}
                </p>
              )}
            </div>
            {isNormalStaff && (
              <NotificationBell
                deviceId={device?.id}
                role="staff"
                side="right"
                align="start"
                sideOffset={20}
                onNotificationClick={() => setActiveTab("leads")}
                onUnreadCountChange={setUnreadLeadCount}
              />
            )}
          </div>
          <NavigationMenu />
        </div>
        <div className="mt-auto flex-shrink-0 border-t border-gray-200 p-4 space-y-1">
          <Button
            variant={activeTab === "profile" ? "secondary" : "ghost"}
            onClick={() => { setActiveTab("profile"); setIsMobileMenuOpen(false) }}
            className="w-full justify-start gap-3 h-auto py-2 px-2"
          >
            <UserCircle className="h-8 w-8 text-slate-400 flex-shrink-0" />
            <div className="flex flex-col items-start text-left min-w-0 overflow-hidden">
              <span className="text-sm font-medium text-slate-800 truncate max-w-[160px]" title={userName || "Staff"}>
                {userName || "Staff"}
              </span>
              <span className="text-xs text-slate-500 truncate max-w-[160px]">
                {activeStaff?.position || (activeStaff?.role === "media_manager" ? "Media Manager" : activeStaff?.role ? activeStaff.role.charAt(0).toUpperCase() + activeStaff.role.slice(1) : "Staff")}
              </span>
            </div>
          </Button>
          <Button variant="ghost" className="w-full justify-start text-red-600 hover:text-red-700 hover:bg-red-50" onClick={() => setLogoutModalOpen(true)}>
            <LogOut className="mr-3 h-5 w-5" />
            Logout
          </Button>
        </div>
      </div>

      {/* Mobile Header */}
      <div className="md:hidden fixed top-0 left-0 right-0 z-10 bg-white border-b flex justify-between items-center px-4 py-3 h-16">
        <div className="flex items-center min-w-0 overflow-hidden">
          <BrandLogo overrideSrc={device?.logo_url || undefined} className="h-8 w-auto max-h-8 object-contain" />
        </div>
        <div className="flex items-center gap-2">
          {isNormalStaff && (
            <NotificationBell
              deviceId={device?.id}
              role="staff"
              onNotificationClick={() => setActiveTab("leads")}
              onUnreadCountChange={setUnreadLeadCount}
            />
          )}
          <Button variant="ghost" size="icon" onClick={() => setIsMobileMenuOpen(true)}>
            <Menu className="h-6 w-6" />
          </Button>
        </div>
      </div>

      {/* Mobile Sidebar */}
      {isMobileMenuOpen && (
        <div className="md:hidden fixed inset-0 z-40 flex">
          <div className="fixed inset-0 bg-gray-600 bg-opacity-75" onClick={() => setIsMobileMenuOpen(false)} />
          <div className="relative flex-1 flex flex-col max-w-xs w-full bg-white">
            <div className="absolute top-0 right-0 -mr-12 pt-2">
              <Button variant="ghost" size="icon" className="text-white" onClick={() => setIsMobileMenuOpen(false)}>
                <X className="h-6 w-6" />
              </Button>
            </div>
            <div className="flex-1 h-0 pt-5 pb-4 overflow-y-auto">
              <div className="flex-shrink-0 flex items-center px-4 mb-5">
                <BrandLogo overrideSrc={device?.logo_url || undefined} />
              </div>
              <div className="px-4 pb-4">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Staff Portal</p>
                {device?.name && (
                  <p className="text-sm font-medium text-slate-800 mt-1 truncate" title={device.name}>
                    {device.name}
                  </p>
                )}
              </div>
              <NavigationMenu />
            </div>
            <div className="mt-auto flex-shrink-0 border-t border-gray-200 p-4 space-y-1">
              <Button
                variant={activeTab === "profile" ? "secondary" : "ghost"}
                onClick={() => { setActiveTab("profile"); setIsMobileMenuOpen(false) }}
                className="w-full justify-start gap-3 h-auto py-2 px-2"
              >
                <UserCircle className="h-8 w-8 text-slate-400 flex-shrink-0" />
                <div className="flex flex-col items-start text-left min-w-0 overflow-hidden">
                  <span className="text-sm font-medium text-slate-800 truncate max-w-[160px]" title={userName || "Staff"}>
                    {userName || "Staff"}
                  </span>
                  <span className="text-xs text-slate-500 truncate max-w-[160px]">
                    {activeStaff?.position || (activeStaff?.role === "media_manager" ? "Media Manager" : activeStaff?.role ? activeStaff.role.charAt(0).toUpperCase() + activeStaff.role.slice(1) : "Staff")}
                  </span>
                </div>
              </Button>
              <Button variant="ghost" className="w-full justify-start text-red-600 hover:text-red-700 hover:bg-red-50" onClick={() => setLogoutModalOpen(true)}>
                <LogOut className="mr-3 h-5 w-5" />
                Logout
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex flex-col flex-1 w-full md:pl-64 pt-16 md:pt-0">
        <main className="flex-1 overflow-y-auto bg-gray-50 p-3 sm:p-6">
          <div className="max-w-7xl mx-auto">
            {activeTab === "store-home" && (
              <HomeView userId={device?.id ?? undefined} currency={device?.currency || "AED"} />
            )}

            {activeTab === "home" && (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                  <h1 className="text-xl sm:text-2xl font-semibold text-gray-900">
                    Welcome{userName ? `, ${userName}` : ''} to Staff Portal
                  </h1>
                  <div className="flex items-center gap-2 w-full sm:w-auto">
                    <GlobalDateFilter className="flex-1 sm:flex-none" />
                    <Button onClick={() => setIsJobCardModalOpen(true)} className="whitespace-nowrap">
                      <Plus className="mr-2 h-4 w-4" /> Create Job Card
                    </Button>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4">
                  {/* Total Orders */}
                  <div className="bg-gradient-to-br from-[#2979ff] to-[#1565c0] p-4 rounded-xl shadow-md border-0 flex flex-col justify-between text-white relative overflow-hidden group">
                    <div className="absolute -right-4 -top-4 opacity-20 transform group-hover:scale-110 transition-transform duration-300">
                      <Package className="h-20 w-20" />
                    </div>
                    <div className="relative z-10">
                      <div className="flex justify-between items-start">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-blue-100">Total Orders</p>
                        <Package className="h-5 w-5 text-blue-200" />
                      </div>
                      {isLoadingStats ? (
                        <div className="mt-2"><Loader2 className="h-6 w-6 animate-spin text-blue-200" /></div>
                      ) : statsError ? (
                        <h3 className="mt-2 text-lg font-bold text-red-200">Error</h3>
                      ) : (
                        <h3 className="mt-2 text-2xl sm:text-3xl font-extrabold truncate">{dashboardStats?.totalOrders || 0}</h3>
                      )}
                      <p className="mt-2 text-[11px] font-medium text-blue-100">{getDatePeriodLabel()} entries</p>
                    </div>
                  </div>
                  {/* Total Sale Amount */}
                  <div className="bg-gradient-to-br from-[#f50057] to-[#c51162] p-4 rounded-xl shadow-md border-0 flex flex-col justify-between text-white relative overflow-hidden group">
                    <div className="absolute -right-4 -top-4 opacity-20 transform group-hover:scale-110 transition-transform duration-300">
                      <Banknote className="h-20 w-20" />
                    </div>
                    <div className="relative z-10">
                      <div className="flex justify-between items-start">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-pink-100">Total Sale Amount</p>
                        <Banknote className="h-5 w-5 text-pink-200" />
                      </div>
                      {isLoadingStats ? (
                        <div className="mt-2"><Loader2 className="h-6 w-6 animate-spin text-pink-200" /></div>
                      ) : statsError ? (
                        <h3 className="mt-2 text-lg font-bold text-red-200">Error</h3>
                      ) : (
                        <h3 className="mt-2 text-2xl sm:text-3xl font-extrabold truncate" title={formatCurrencyValue(dashboardStats?.totalSaleAmount || 0)}>
                          {formatCurrencyValue(dashboardStats?.totalSaleAmount || 0)}
                        </h3>
                      )}
                      <p className="mt-2 text-[11px] font-medium text-pink-100">Sum of Total Paid</p>
                    </div>
                  </div>
                  {/* Sale in Selected Period */}
                  <div className="bg-gradient-to-br from-[#00c853] to-[#00b0ff] p-4 rounded-xl shadow-md border-0 flex flex-col justify-between text-white relative overflow-hidden group">
                    <div className="absolute -right-4 -top-4 opacity-20 transform group-hover:scale-110 transition-transform duration-300">
                      <TrendingUp className="h-20 w-20" />
                    </div>
                    <div className="relative z-10">
                      <div className="flex justify-between items-start">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-100">Sale in Period</p>
                        <TrendingUp className="h-5 w-5 text-emerald-200" />
                      </div>
                      {isLoadingStats ? (
                        <div className="mt-2"><Loader2 className="h-6 w-6 animate-spin text-emerald-200" /></div>
                      ) : statsError ? (
                        <h3 className="mt-2 text-lg font-bold text-red-200">Error</h3>
                      ) : (
                        <h3 className="mt-2 text-2xl sm:text-3xl font-extrabold truncate" title={formatCurrencyValue(dashboardStats?.todaysSales || 0)}>
                          {formatCurrencyValue(dashboardStats?.todaysSales || 0)}
                        </h3>
                      )}
                      <p className="mt-2 text-[11px] font-medium text-emerald-100">{getDatePeriodLabel()} total sales</p>
                    </div>
                  </div>
                  {/* Activity in Selected Period */}
                  <div className="bg-gradient-to-br from-[#7c4dff] to-[#651fff] p-4 rounded-xl shadow-md border-0 flex flex-col justify-between text-white relative overflow-hidden group">
                    <div className="absolute -right-4 -top-4 opacity-20 transform group-hover:scale-110 transition-transform duration-300">
                      <Activity className="h-20 w-20" />
                    </div>
                    <div className="relative z-10">
                      <div className="flex justify-between items-start">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-violet-100">Activity</p>
                        <CalendarIcon className="h-5 w-5 text-violet-200" />
                      </div>
                      {isLoadingStats ? (
                        <div className="mt-2"><Loader2 className="h-6 w-6 animate-spin text-violet-200" /></div>
                      ) : statsError ? (
                        <h3 className="mt-2 text-lg font-bold text-red-200">Error</h3>
                      ) : (
                        <h3 className="mt-2 text-2xl sm:text-3xl font-extrabold truncate">{dashboardStats?.todaysActivity || 0}</h3>
                      )}
                      <p className="mt-2 text-[11px] font-medium text-violet-100">{getDatePeriodLabel()} orders processing</p>
                    </div>
                  </div>
                  {/* Pending Costs */}
                  <div className="bg-gradient-to-br from-[#ff9100] to-[#ff3d00] p-4 rounded-xl shadow-md border-0 flex flex-col justify-between text-white relative overflow-hidden group">
                    <div className="absolute -right-4 -top-4 opacity-20 transform group-hover:scale-110 transition-transform duration-300">
                      <AlertTriangle className="h-20 w-20" />
                    </div>
                    <div className="relative z-10">
                      <div className="flex justify-between items-start">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-orange-100">Pending Costs</p>
                        <AlertTriangle className="h-5 w-5 text-orange-200" />
                      </div>
                      {isLoadingStats ? (
                        <div className="mt-2"><Loader2 className="h-6 w-6 animate-spin text-orange-200" /></div>
                      ) : statsError ? (
                        <h3 className="mt-2 text-lg font-bold text-red-200">Error</h3>
                      ) : (
                        <h3 className="mt-2 text-2xl sm:text-3xl font-extrabold truncate">{dashboardStats?.pendingCosts || 0}</h3>
                      )}
                      <p className="mt-2 text-[11px] font-medium text-orange-100">Needs attention</p>
                    </div>
                  </div>
                </div>

                <div className="w-full">
                  {device?.id && (
                    <StaffSalesChart 
                      deviceId={device.id}
                      currency={device?.currency || "INR"} 
                      fromDate={dateRange.from}
                      toDate={dateRange.to}
                      onSummaryUpdate={setChartSummary} 
                      refreshKey={refreshKey}
                    />
                  )}
                </div>

                <div className="w-full mt-8 border-t pt-8">
                  <TodaySalesList 
                    onOpenCreateModal={() => setIsJobCardModalOpen(true)} 
                    canCreateProducts={false}
                    globalFromDate={dateRange.from}
                    globalToDate={dateRange.to}
                    refreshKey={refreshKey}
                    onSaleChanged={refreshDashboard}
                  />
                </div>
              </div>
            )}

            {activeTab === "profile" && (
              <StaffProfileTab />
            )}

            {activeTab === "customers" && !isMediaManager && (
              <StaffCustomerTab 
                onTabChange={setActiveTab}
                onOpenCreateJobCard={(customer) => {
                  setSelectedCustomerForJobCard(customer || null)
                  setIsJobCardModalOpen(true)
                }}
                currency={device?.currency || "AED"} 
              />
            )}

            {activeTab === "inventory" && (
              <div className="h-[calc(100vh-2rem)] md:h-[calc(100vh-3rem)] -mx-3 -mt-3 sm:-mx-6 sm:-mt-6">
                <StaffInventoryTab isMediaManager={isMediaManager} />
              </div>
            )}

            {activeTab === "trending" && (
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                <TrendingInlineView userId={device?.id || 0} isMediaManager={isMediaManager} />
              </div>
            )}

            {activeTab === "supplier" && !isMediaManager && (
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                <SupplierTab userId={device?.id || 0} />
              </div>
            )}

            {activeTab === "platform" && (
              <PlatformTab userId={device?.id || 0} />
            )}

            {activeTab === "product-combos" && (
              <ProductCombosTab />
            )}

            {activeTab === "leads" && (
              <StaffLeadsTab />
            )}
          </div>
        </main>
      </div>
      <JobCardModal
        isOpen={isJobCardModalOpen} 
        onClose={() => {
          setIsJobCardModalOpen(false)
          setSelectedCustomerForJobCard(null)
          refreshDashboard()
        }} 
        onSuccess={() => {
          refreshDashboard()
        }}
        initialCustomer={selectedCustomerForJobCard}
        canCreateProducts={false}
      />
      <AttendanceSessionModals
        logoutOpen={logoutModalOpen}
        onLogoutOpenChange={setLogoutModalOpen}
        onConfirmLogout={handleLogout}
      />
    </div>
  )
}
