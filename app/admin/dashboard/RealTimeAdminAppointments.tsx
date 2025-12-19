'use client'

import { useState, useEffect, useMemo, useRef } from 'react'
import { useRealtime } from '@/lib/providers/RealtimeProvider'
import { Appointment } from '@/types/database.types'
import WeeklyCalendar from './WeeklyCalendar'
import { getCsrfToken, CSRF_HEADER_NAME } from '@/lib/csrf/client'
import { getCurrentWeekDates, formatDateKey, isPastAppointment } from '@/lib/utils/calendarHelpers'

interface RealTimeAdminAppointmentsProps {
  initialAppointments: Appointment[]
  workerId: string
  workerName: string
  adminId: string
  userRole?: string
  filterWorkerId?: string | 'all'
  workerAdminIdForActions: string
}

export default function RealTimeAdminAppointments({
  initialAppointments,
  workerId,
  workerName,
  adminId,
  userRole,
  filterWorkerId,
  workerAdminIdForActions,
}: RealTimeAdminAppointmentsProps) {
  const [appointments, setAppointments] = useState<Appointment[]>(initialAppointments)
  const [isHydrated, setIsHydrated] = useState(false)
  const [currentWeekStart, setCurrentWeekStart] = useState<Date>(() => getCurrentWeekDates().start)
  
  const { supabase, reconnectKey } = useRealtime()
  const channelRef = useRef<any>(null)

  // Calculate effectiveWorkerId: for head_admin, use filterWorkerId if set and not 'all', otherwise use workerId
  // For regular admin, always use workerId
  // This must be memoized to be used in dependency array
  const effectiveWorkerId = useMemo(() => {
    return userRole === 'head_admin' 
      ? (filterWorkerId && filterWorkerId !== 'all' ? filterWorkerId : workerId)
      : workerId
  }, [userRole, filterWorkerId, workerId])

  // Wait for hydration to complete before subscribing
  useEffect(() => {
    setIsHydrated(true)
  }, [])

  // Sync initialAppointments to state when filter changes (server re-renders with new data)
  useEffect(() => {
    setAppointments(initialAppointments)
  }, [initialAppointments])

  useEffect(() => {
    // Don't subscribe until component is fully hydrated
    if (!isHydrated) return

    // Guard: effectiveWorkerId must be valid
    if (!effectiveWorkerId || effectiveWorkerId.trim() === '') {
      console.warn('[RealTimeAdminAppointments] effectiveWorkerId is invalid, skipping subscription')
      return
    }

    // Remove previous channel if it exists (anti-dup protection)
    if (channelRef.current) {
      console.log('[RealTimeAdminAppointments] Removing previous channel before creating new one')
      supabase.removeChannel(channelRef.current)
      channelRef.current = null
    }

    // Guard: session must be valid
    supabase.auth.getSession().then(({ data, error }: { data: any; error: any }) => {
      if (error || !data.session?.access_token) {
        console.warn('[RealTimeAdminAppointments] No valid session, skipping subscription')
        return
      }

      let isSubscribed = true
      // For channelName, always use effectiveWorkerId (even for 'all' case, use head admin's own ID)
      const channelName = `admin-appointments-${effectiveWorkerId}`
      // Filter: if head_admin selected 'all', use undefined (no filter = all appointments)
      // Otherwise, filter by effectiveWorkerId
      const filter = (userRole === 'head_admin' && filterWorkerId === 'all')
        ? undefined  // 'all' case for head_admin - no filter
        : `worker_id=eq.${effectiveWorkerId}`

      console.log('[RealTimeAdminAppointments] Creating realtime channel:', {
        channelName,
        filter: filter || 'all appointments',
        table: 'appointments',
        userRole,
        effectiveWorkerId,
        workerId,
        filterWorkerId
      })

      const channel = supabase
        .channel(channelName, {
          config: {
            broadcast: { self: true },
          },
        })
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'appointments',
            filter: filter,
          },
          (payload: any) => {
            if (!isSubscribed) return
            console.log('[RealTimeAdminAppointments] Realtime payload received:', {
              eventType: payload.eventType,
              table: payload.table,
              schema: payload.schema
            })

            if (payload.eventType === 'INSERT') {
              const newAppointment = payload.new as Appointment
              setAppointments((prev) => {
                if (prev.some((apt) => apt.id === newAppointment.id)) {
                  return prev
                }
                const updated = [...prev, newAppointment]
                return sortAppointments(updated)
              })
            } else if (payload.eventType === 'UPDATE') {
              const updatedAppointment = payload.new as Appointment
              setAppointments((prev) => {
                // If appointment is cancelled, remove it from the list
                if (updatedAppointment.status === 'cancelled') {
                  return prev.filter((apt) => apt.id !== updatedAppointment.id)
                }
                const updated = prev.map((apt) =>
                  apt.id === updatedAppointment.id ? updatedAppointment : apt
                )
                return sortAppointments(updated)
              })
            } else if (payload.eventType === 'DELETE') {
              const deletedId = payload.old.id
              setAppointments((prev) => prev.filter((apt) => apt.id !== deletedId))
            }
          }
        )
        .subscribe((status: string, err: any) => {
          // Skip logging if error is empty object or null/undefined
          const isEmptyError = !err || 
            (typeof err === 'object' && Object.keys(err).length === 0 && JSON.stringify(err) === '{}')
          
          // Log only if there's a meaningful error (not just an empty object)
          if (!isEmptyError && (err?.message || (typeof err === 'string' && err.length > 0))) {
            console.error('[RealTimeAdminAppointments] Realtime channel error:', {
              channelName,
              filter: filter || 'all',
              status,
              error: err?.message || err?.toString() || JSON.stringify(err) || err,
              errorType: typeof err,
              errorKeys: err && typeof err === 'object' ? Object.keys(err) : [],
              fullError: err
            })
          } else if (status !== 'SUBSCRIBED' && status !== 'TIMED_OUT' && !isEmptyError) {
            // Log non-subscribed statuses for debugging (but not empty errors)
            console.warn('[RealTimeAdminAppointments] Realtime channel status:', {
              channelName,
              filter: filter || 'all',
              status,
              hasError: !!err
            })
          }
          
          if (status === 'CLOSED') {
            console.warn('[RealTimeAdminAppointments] Realtime channel closed:', {
              channelName,
              filter: filter || 'all',
              status,
              timestamp: new Date().toISOString()
            })
          }
          console.log('[RealTimeAdminAppointments] Subscribe status:', {
            channelName,
            filter: filter || 'all',
            status,
            timestamp: new Date().toISOString()
          })

          // Debug: log active channels after subscribe
          if (status === 'SUBSCRIBED' && supabase.getChannels) {
            const activeChannels = supabase.getChannels().map((c: any) => c.topic)
            console.log('[Realtime debug] Active channels after subscribe:', activeChannels.length, activeChannels)
          }
        })

      // Store channel reference for cleanup
      channelRef.current = channel

      // Cleanup subscription on unmount or reconnectKey change
      return () => {
        console.log('[RealTimeAdminAppointments] Cleaning up subscription:', {
          channelName,
          filter: filter || 'all'
        })
        isSubscribed = false
        if (channelRef.current) {
          supabase.removeChannel(channelRef.current)
          channelRef.current = null
        }
        // Debug: log active channels after cleanup
        if (supabase.getChannels) {
          const activeChannels = supabase.getChannels().map((c: any) => c.topic)
          console.log('[Realtime debug] Active channels after cleanup:', activeChannels.length, activeChannels)
        }
      }
    })
  }, [isHydrated, effectiveWorkerId, supabase, userRole, reconnectKey])

  const sortAppointments = (apts: Appointment[]) => {
    return [...apts].sort((a, b) => {
      const dateCompare = a.appointment_date.localeCompare(b.appointment_date)
      if (dateCompare !== 0) return dateCompare
      return a.appointment_time.localeCompare(b.appointment_time)
    })
  }

  // Calculate week dates for statistics - use displayed week from calendar
  const weekEndDate = new Date(currentWeekStart.getFullYear(), currentWeekStart.getMonth(), currentWeekStart.getDate() + 6)
  const weekStartStr = formatDateKey(currentWeekStart)
  const weekEndStr = formatDateKey(weekEndDate)
  const todayStr = formatDateKey(new Date())

  // Calculate month dates for cancelled appointments (first day to last day of displayed month)
  const monthStart = new Date(currentWeekStart.getFullYear(), currentWeekStart.getMonth(), 1)
  const monthEnd = new Date(currentWeekStart.getFullYear(), currentWeekStart.getMonth() + 1, 0) // Last day of month
  const monthStartStr = formatDateKey(monthStart)
  const monthEndStr = formatDateKey(monthEnd)

  // Filter out past appointments for display
  const futureAppointments = appointments.filter((apt) => !isPastAppointment(apt))

  // Total: appointments in displayed week (Monday to Sunday), excluding cancelled and past
  const weekAppointments = futureAppointments.filter((apt) => {
    return apt.appointment_date >= weekStartStr 
      && apt.appointment_date <= weekEndStr
      && apt.status !== 'cancelled'
  })

  // Scheduled: appointments for today only with status 'scheduled' (not past)
  const todayScheduledCount = futureAppointments.filter((apt) => {
    return apt.appointment_date === todayStr && apt.status === 'scheduled'
  }).length

  // Cancelled: appointments in displayed month with status 'cancelled'
  const cancelledCount = appointments.filter((apt) => {
    return apt.status === 'cancelled'
      && apt.appointment_date >= monthStartStr
      && apt.appointment_date <= monthEndStr
  }).length

  // Handle appointment cancellation
  const handleCancelAppointment = async (appointmentId: string) => {
    try {
      // Get CSRF token
      const csrfToken = await getCsrfToken()
      if (!csrfToken) {
        throw new Error('Failed to get security token. Please refresh the page.')
      }

      const response = await fetch('/api/admin/cancel-appointment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER_NAME]: csrfToken,
        },
        credentials: 'include',
        body: JSON.stringify({
          appointment_id: appointmentId,
          admin_id: adminId,
        }),
      })

      if (!response.ok) {
        // Try to read the actual error message from the API
        let errorMessage = 'Failed to cancel appointment'
        try {
          const errorData = await response.json()
          if (errorData.error) {
            errorMessage = errorData.error
          }
        } catch (parseError) {
          // If we can't parse the error, use status-based message
          if (response.status === 400) {
            errorMessage = 'Invalid request. Please check your input.'
          } else if (response.status === 403) {
            errorMessage = 'Security verification failed. Please refresh the page and try again.'
          } else if (response.status === 404) {
            errorMessage = 'Appointment not found or already cancelled.'
          } else if (response.status === 429) {
            errorMessage = 'Too many requests. Please wait a moment and try again.'
          }
        }
        
        // If appointment doesn't exist, remove it from state
        if (response.status === 400 && errorMessage.includes('not found')) {
          setAppointments((prev) => prev.filter((apt) => apt.id !== appointmentId))
          return
        }
        throw new Error(errorMessage)
      }

      const data = await response.json()
      
      // If this was a blocked appointment that was deleted, immediately remove it from state
      if (data.deleted && data.appointment_id) {
        setAppointments((prev) => prev.filter((apt) => apt.id !== data.appointment_id))
        return
      }
      
      // For regular appointments, real-time subscription will handle the UI update
    } catch (error: any) {
      console.error('Failed to cancel appointment:', error)
      // If appointment doesn't exist, remove it from state
      if (error.message?.includes('not found') || error.message?.includes('does not exist')) {
        setAppointments((prev) => prev.filter((apt) => apt.id !== appointmentId))
        return
      }
      alert(error.message || 'Failed to cancel appointment')
    }
  }

  return (
    <>
      {/* Stats */}
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-3 mb-12">
        <div className="bg-white/80 backdrop-blur-sm overflow-hidden shadow-lg rounded-2xl border-2 border-purple-100 hover:shadow-xl transition-all">
          <div className="p-6">
            <div className="flex items-center">
              <div className="p-3 bg-gradient-to-br from-purple-100 to-pink-100 rounded-xl">
                <svg
                  className="h-8 w-8 text-purple-600"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
                  />
                </svg>
              </div>
              <div className="ml-5 flex-1">
                <dt className="text-sm font-semibold text-gray-600 uppercase tracking-wide mb-1">
                  Total Appointments
                </dt>
                <dd className="text-3xl font-bold bg-gradient-to-r from-purple-600 to-pink-600 bg-clip-text text-transparent">
                  {weekAppointments.length}
                </dd>
              </div>
            </div>
          </div>
        </div>

        <div className="bg-white/80 backdrop-blur-sm overflow-hidden shadow-lg rounded-2xl border-2 border-emerald-100 hover:shadow-xl transition-all">
          <div className="p-6">
            <div className="flex items-center">
              <div className="p-3 bg-gradient-to-br from-emerald-100 to-green-100 rounded-xl">
                <svg
                  className="h-8 w-8 text-emerald-600"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              </div>
              <div className="ml-5 flex-1">
                <dt className="text-sm font-semibold text-gray-600 uppercase tracking-wide mb-1">
                  Scheduled
                </dt>
                <dd className="text-3xl font-bold text-emerald-600">
                  {todayScheduledCount}
                </dd>
              </div>
            </div>
          </div>
        </div>

        <div className="bg-white/80 backdrop-blur-sm overflow-hidden shadow-lg rounded-2xl border-2 border-red-100 hover:shadow-xl transition-all">
          <div className="p-6">
            <div className="flex items-center">
              <div className="p-3 bg-gradient-to-br from-red-100 to-rose-100 rounded-xl">
                <svg
                  className="h-8 w-8 text-red-600"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              </div>
              <div className="ml-5 flex-1">
                <dt className="text-sm font-semibold text-gray-600 uppercase tracking-wide mb-1">
                  Cancelled
                </dt>
                <dd className="text-3xl font-bold text-red-600">
                  {cancelledCount}
                </dd>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Weekly Calendar */}
      <WeeklyCalendar
        appointments={futureAppointments}
        onCancelAppointment={handleCancelAppointment}
        adminId={workerAdminIdForActions}
        workerName={workerName}
        onWeekChange={setCurrentWeekStart}
      />
    </>
  )
}

