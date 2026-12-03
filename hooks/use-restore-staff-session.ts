"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useAppDispatch, useAppSelector } from "@/store/hooks"
import { selectDevice, loadFromStorage, clearDeviceData } from "@/store/slices/deviceSlice"
import { clearStaff, selectActiveStaff, setStaff, activateStaff } from "@/store/slices/staffSlice"
import { getStaffForAuthentication, restoreStaffSession } from "@/app/actions/staff-actions"
import { toast } from "@/components/ui/use-toast"

export function useRestoreStaffSession() {
  const [mounted, setMounted] = useState(false)
  const [isRestoringSession, setIsRestoringSession] = useState(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const hasHydratedRef = useRef(false)
  const router = useRouter()
  const dispatch = useAppDispatch()

  const device = useAppSelector(selectDevice)
  const activeStaff = useAppSelector(selectActiveStaff)

  useEffect(() => {
    dispatch(loadFromStorage())
    hasHydratedRef.current = true
    setMounted(true)
  }, [dispatch])

  const restoreSession = useCallback(async () => {
    if (!mounted || !hasHydratedRef.current || activeStaff || isRestoringSession) return

    if (!device?.id) {
      if (typeof window !== "undefined") {
        localStorage.removeItem("deviceState")
      }
      dispatch(clearDeviceData())
      dispatch(clearStaff())
      router.replace("/")
      return
    }

    const deviceId = device.id

    setIsRestoringSession(true)
    setRestoreError(null)

    const sessionKey = `staff_session_device_${deviceId}`
    const storedStaffIdRaw = typeof window !== "undefined" ? localStorage.getItem(sessionKey) : null
    const storedStaffId = storedStaffIdRaw ? Number.parseInt(storedStaffIdRaw, 10) : NaN

    if (!storedStaffId || Number.isNaN(storedStaffId)) {
      if (typeof window !== "undefined") {
        localStorage.removeItem("deviceState")
        localStorage.removeItem(sessionKey)
      }
      dispatch(clearDeviceData())
      dispatch(clearStaff())
      setIsRestoringSession(false)
      router.replace("/")
      return
    }

    const attemptRestore = async () => {
      const staffRes = await getStaffForAuthentication(deviceId)
      if (!staffRes.success || !staffRes.data?.length) {
        if (typeof window !== "undefined") {
          localStorage.removeItem("deviceState")
          localStorage.removeItem(sessionKey)
        }
        dispatch(clearDeviceData())
        dispatch(clearStaff())
        toast({
          title: "Entry restricted",
          description: "Your staff account has been deactivated.",
        })
        window.location.href = "/?deactivated=true"
        return
      }

      const staffList = (staffRes.data as any[]).filter((member) => member.is_active)
      const matchedStaff = staffList.find((member) => member.id === storedStaffId)
      if (!matchedStaff || !matchedStaff.is_active) {
        if (typeof window !== "undefined") {
          localStorage.removeItem("deviceState")
          localStorage.removeItem(sessionKey)
        }
        dispatch(clearDeviceData())
        dispatch(clearStaff())
        toast({
          title: "Entry restricted",
          description: "Your staff account has been deactivated.",
        })
        window.location.href = "/?deactivated=true"
        return
      }

      dispatch(setStaff(staffList))
      dispatch(
        activateStaff({
          staffId: storedStaffId,
          allStaff: staffList,
        }),
      )
      await restoreStaffSession(storedStaffId, deviceId)
    }

    try {
      await attemptRestore()
    } catch (firstError) {
      try {
        await attemptRestore()
      } catch (retryError) {
        console.error("Failed to restore session:", retryError ?? firstError)
        setRestoreError("Unable to verify your session. Please check your connection and try again.")
      }
    } finally {
      setIsRestoringSession(false)
    }
  }, [mounted, device?.id, activeStaff, isRestoringSession, dispatch, router])

  useEffect(() => {
    restoreSession()
  }, [restoreSession])

  // Kick out deactivated staff immediately
  useEffect(() => {
    if (activeStaff && !activeStaff.is_active) {
      if (typeof window !== "undefined") {
        localStorage.removeItem("deviceState")
        if (device?.id) {
          localStorage.removeItem(`staff_session_device_${device.id}`)
        }
      }
      dispatch(clearDeviceData())
      dispatch(clearStaff())
      toast({
        title: "Entry restricted",
        description: "Your staff account has been deactivated.",
      })
      window.location.href = "/?deactivated=true"
    }
  }, [activeStaff, device?.id, dispatch])

  return {
    mounted,
    isRestoringSession,
    restoreError,
    retryRestore: restoreSession,
    device,
    activeStaff,
  }
}
