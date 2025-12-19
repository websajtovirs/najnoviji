'use client'

import { useState, useEffect } from 'react'
import { useRealtime } from '@/lib/providers/RealtimeProvider'
import { Appointment } from '@/types/database.types'
import AppointmentCard from '@/components/AppointmentCard'
import CancelAppointmentModal from '@/components/CancelAppointmentModal'
import Link from 'next/link'
import { getCsrfToken, CSRF_HEADER_NAME } from '@/lib/csrf/client'
import { isPastAppointment } from '@/lib/utils/calendarHelpers'

interface RealTimeClientAppointmentsProps {
  initialAppointments: Appointment[]
  userId: string
}

export default function RealTimeClientAppointments({
  initialAppointments,
  userId,
}: RealTimeClientAppointmentsProps) {
  const [appointments, setAppointments] = useState<Appointment[]>(initialAppointments)
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null)
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isHydrated, setIsHydrated] = useState(false)
  
  const { supabase, reconnectKey } = useRealtime()

  // Wait for hydration to complete before subscribing
  useEffect(() => {
    setIsHydrated(true)
  }, [])

  useEffect(() => {
    // Don't subscribe until component is fully hydrated
    if (!isHydrated) return

    // Guard: userId must be valid
    if (!userId || userId.trim() === '') {
      console.warn('[RealTimeClientAppointments] userId is invalid, skipping subscription')
      return
    }

    // Guard: session must be valid
    supabase.auth.getSession().then(({ data, error }: { data: any; error: any }) => {
      if (error || !data.session?.access_token) {
        console.warn('[RealTimeClientAppointments] No valid session, skipping subscription')
        return
      }

      let isSubscribed = true
      const channelName = 'client-appointments'
      const filter = `user_id=eq.${userId}`

      console.log('[RealTimeClientAppointments] Creating realtime channel:', {
        channelName,
        filter,
        table: 'appointments',
        userId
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
            console.log('[RealTimeClientAppointments] Realtime payload received:', {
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
            console.error('[RealTimeClientAppointments] Realtime channel error:', {
              channelName,
              filter,
              status,
              error: err?.message || err?.toString() || JSON.stringify(err) || err,
              errorType: typeof err,
              errorKeys: err && typeof err === 'object' ? Object.keys(err) : [],
              fullError: err
            })
          } else if (status !== 'SUBSCRIBED' && status !== 'TIMED_OUT' && !isEmptyError) {
            // Log non-subscribed statuses for debugging (but not empty errors)
            console.warn('[RealTimeClientAppointments] Realtime channel status:', {
              channelName,
              filter,
              status,
              hasError: !!err
            })
          }
          
          if (status === 'CLOSED') {
            console.warn('[RealTimeClientAppointments] Realtime channel closed:', {
              channelName,
              filter,
              status,
              timestamp: new Date().toISOString()
            })
          }
          console.log('[RealTimeClientAppointments] Subscribe status:', {
            channelName,
            filter,
            status,
            timestamp: new Date().toISOString()
          })
        })

      // Cleanup subscription on unmount or reconnectKey change
      return () => {
        console.log('[RealTimeClientAppointments] Cleaning up subscription:', {
          channelName,
          filter
        })
        isSubscribed = false
        supabase.removeChannel(channel)
      }
    })
  }, [isHydrated, userId, supabase, reconnectKey])

  const sortAppointments = (apts: Appointment[]) => {
    return [...apts].sort((a, b) => {
      const dateCompare = a.appointment_date.localeCompare(b.appointment_date)
      if (dateCompare !== 0) return dateCompare
      return a.appointment_time.localeCompare(b.appointment_time)
    })
  }

  const handleCancelClick = (appointment: Appointment) => {
    setSelectedAppointment(appointment)
    setIsModalOpen(true)
  }

  const handleConfirmCancel = async (reason: string) => {
    if (!selectedAppointment) return

    // Get CSRF token
    const csrfToken = await getCsrfToken()
    if (!csrfToken) {
      throw new Error('Failed to get security token. Please refresh the page.')
    }

    const response = await fetch('/api/client/cancel-appointment', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER_NAME]: csrfToken,
      },
      credentials: 'include',
      body: JSON.stringify({
        appointment_id: selectedAppointment.id,
        reason,
      }),
    })

    if (!response.ok) {
      // Try to read the actual error message from the API
      let errorMessage = 'Failed to cancel appointment'
      try {
        const errorData = await response.json()
        if (errorData.error) {
          errorMessage = errorData.error
          // If there are validation details, append them
          if (errorData.details && Array.isArray(errorData.details)) {
            const details = errorData.details.map((d: any) => d.message || d).join(', ')
            if (details) {
              errorMessage += `: ${details}`
            }
          }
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
      throw new Error(errorMessage)
    }

    const data = await response.json()
    
    // If appointment was cancelled, immediately remove it from state
    if (data.cancelled && data.appointment_id) {
      setAppointments((prev) => prev.filter((apt) => apt.id !== data.appointment_id))
    }

    // Close modal
    setIsModalOpen(false)
    setSelectedAppointment(null)
  }

  // Filter out cancelled and past appointments from display
  const activeAppointments = appointments.filter((apt) => 
    apt.status !== 'cancelled' && !isPastAppointment(apt)
  )

  if (activeAppointments.length === 0) {
    return (
      <div className="bg-white/80 backdrop-blur-sm rounded-3xl shadow-2xl border border-pink-100 p-16 text-center">
        <div className="inline-block p-6 bg-gradient-to-br from-pink-100 to-purple-100 rounded-full mb-6">
          <svg
            className="w-16 h-16 text-pink-400"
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
        <h3 className="mt-2 text-2xl font-bold text-gray-900 mb-2">
          No appointments yet
        </h3>
        <p className="mt-1 text-gray-600 mb-8">
          Get started by scheduling your first appointment
        </p>
        <Link
          href="/client/schedule"
          className="inline-flex items-center px-8 py-4 border border-transparent shadow-lg text-base font-semibold rounded-xl text-white bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-600 hover:to-purple-600 transform hover:-translate-y-0.5 transition-all"
        >
          ✨ Schedule Appointment
        </Link>
      </div>
    )
  }

  return (
    <>
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {activeAppointments.map((appointment) => (
          <AppointmentCard
            key={appointment.id}
            appointment={appointment}
            showClientInfo={false}
            showCancelButton={true}
            onCancelClick={handleCancelClick}
          />
        ))}
      </div>

      {/* Cancel Appointment Modal */}
      {selectedAppointment && (
        <CancelAppointmentModal
          isOpen={isModalOpen}
          onClose={() => {
            setIsModalOpen(false)
            setSelectedAppointment(null)
          }}
          appointment={selectedAppointment}
          onConfirm={handleConfirmCancel}
        />
      )}
    </>
  )
}

