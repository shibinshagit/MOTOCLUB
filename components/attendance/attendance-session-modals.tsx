"use client"

import { useEffect, useState } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Loader2, LogIn, LogOut, Power } from "lucide-react"
import { useToast } from "@/components/ui/use-toast"
import { notifyError, notifySuccess } from "@/lib/notifications"
import {
  getMyAttendance,
  requestCheckIn,
  requestCheckOut,
  type AttendanceRecord,
} from "@/app/actions/attendance-actions"

interface AttendanceSessionModalsProps {
  logoutOpen: boolean
  onLogoutOpenChange: (open: boolean) => void
  onConfirmLogout: () => Promise<void>
}

export default function AttendanceSessionModals({
  logoutOpen,
  onLogoutOpenChange,
  onConfirmLogout,
}: AttendanceSessionModalsProps) {
  const { toast } = useToast()
  const [checkInPromptOpen, setCheckInPromptOpen] = useState(false)
  const [todayRecord, setTodayRecord] = useState<AttendanceRecord | null>(null)
  const [isCheckingIn, setIsCheckingIn] = useState(false)
  const [isLoggingOut, setIsLoggingOut] = useState(false)

  useEffect(() => {
    let mounted = true
    const checkTodayAttendance = async () => {
      const now = new Date()
      const res = await getMyAttendance(now.getMonth() + 1, now.getFullYear())
      if (!mounted || !res.success) return

      setTodayRecord(res.today || null)
      const hasCheckedIn = Boolean(res.today?.check_in)
      const isOnLeave = res.today?.status === "Leave"
      const hasPendingCheckIn = (res.pendingRequests || []).some(
        (r) => r.request_type === "check_in"
      )

      if (!hasCheckedIn && !isOnLeave && !hasPendingCheckIn) {
        setCheckInPromptOpen(true)
      }
    }

    checkTodayAttendance()
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (!logoutOpen) return
    const refreshToday = async () => {
      const now = new Date()
      const res = await getMyAttendance(now.getMonth() + 1, now.getFullYear())
      if (res.success) {
        setTodayRecord(res.today || null)
      }
    }
    refreshToday()
  }, [logoutOpen])

  const handleCheckInNow = async () => {
    setIsCheckingIn(true)
    const res = await requestCheckIn()
    if (res.success) {
      notifySuccess(toast, res.message)
      setCheckInPromptOpen(false)
    } else {
      notifyError(toast, res.message)
    }
    setIsCheckingIn(false)
  }

  const handleCheckOutAndLogout = async () => {
    setIsLoggingOut(true)
    if (todayRecord?.check_in && !todayRecord?.check_out) {
      const res = await requestCheckOut()
      if (res.success) {
        notifySuccess(toast, res.message)
      }
    }
    onLogoutOpenChange(false)
    await onConfirmLogout()
    setIsLoggingOut(false)
  }

  const handleLogoutOnly = async () => {
    setIsLoggingOut(true)
    onLogoutOpenChange(false)
    await onConfirmLogout()
    setIsLoggingOut(false)
  }

  return (
    <>
      {/* Auto Check-In Prompt Modal */}
      <Dialog open={checkInPromptOpen} onOpenChange={setCheckInPromptOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <LogIn className="h-5 w-5 text-blue-600" />
              Daily Check-In
            </DialogTitle>
            <DialogDescription>
              You haven&apos;t checked in for today yet. Would you like to send your Check-In request now?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setCheckInPromptOpen(false)}
              disabled={isCheckingIn}
            >
              Skip
            </Button>
            <Button onClick={handleCheckInNow} disabled={isCheckingIn}>
              {isCheckingIn ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <LogIn className="h-4 w-4 mr-2" />
              )}
              Check In
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Logout Confirmation Modal */}
      <Dialog open={logoutOpen} onOpenChange={onLogoutOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Power className="h-5 w-5 text-red-600" />
              Confirm Logout
            </DialogTitle>
            <DialogDescription>
              Choose whether you want to check out before logging out, or just log out.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row sm:flex-wrap sm:justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => onLogoutOpenChange(false)}
              disabled={isLoggingOut}
            >
              Cancel
            </Button>
            {Boolean(todayRecord?.check_in) && !todayRecord?.check_out && (
              <Button
                variant="secondary"
                onClick={handleCheckOutAndLogout}
                disabled={isLoggingOut}
                className="bg-amber-100 text-amber-900 hover:bg-amber-200"
              >
                {isLoggingOut ? (
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                ) : (
                  <LogOut className="h-4 w-4 mr-2" />
                )}
                Check Out &amp; Logout
              </Button>
            )}
            <Button
              variant="destructive"
              onClick={handleLogoutOnly}
              disabled={isLoggingOut}
            >
              {isLoggingOut ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <Power className="h-4 w-4 mr-2" />
              )}
              Logout
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
