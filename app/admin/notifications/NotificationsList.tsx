'use client'

import { useState, useEffect } from 'react'
import { Notification } from '@/types/database.types'
import { useRealtime } from '@/lib/providers/RealtimeProvider'
import { getCsrfToken, CSRF_HEADER_NAME } from '@/lib/csrf/client'
import { sanitizeText } from '@/lib/utils/sanitize'

interface NotificationsListProps {
  initialNotifications: Notification[]
  adminId: string
}

export default function NotificationsList({ initialNotifications, adminId }: NotificationsListProps) {
  const [notifications, setNotifications] = useState<Notification[]>(initialNotifications)
  const [filter, setFilter] = useState<'all' | 'unread' | 'read'>('all')
  const [isHydrated, setIsHydrated] = useState(false)
  
  const { supabase, reconnectKey } = useRealtime()

  useEffect(() => {
    setIsHydrated(true)
  }, [])

  // Sync initial notifications to state when props change
  // Also reset when adminId changes (important for head admin filtering to different admins)
  useEffect(() => {
    setNotifications(initialNotifications)
  }, [initialNotifications, adminId])

  // Real-time subscription for notifications
  useEffect(() => {
    if (!isHydrated) return

    // Guard: adminId must be valid
    if (!adminId || adminId.trim() === '') {
      console.warn('[NotificationsList] adminId is invalid, skipping subscription')
      return
    }

    // Guard: session must be valid
    supabase.auth.getSession().then(({ data, error }: { data: any; error: any }) => {
      if (error || !data.session?.access_token) {
        console.warn('[NotificationsList] No valid session, skipping subscription')
        return
      }

      let isSubscribed = true
      const channelName = `admin-notifications-list-${adminId}`
      const filter = `admin_id=eq.${adminId}`

      console.log('[NotificationsList] Creating realtime channel:', {
        channelName,
        filter,
        table: 'notifications',
        adminId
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
            table: 'notifications',
            filter: filter,
          },
          (payload: any) => {
            if (!isSubscribed) return
            console.log('[NotificationsList] Realtime payload received:', {
              eventType: payload.eventType,
              table: payload.table,
              schema: payload.schema
            })

            if (payload.eventType === 'INSERT') {
              const newNotification = payload.new as Notification
              setNotifications((prev) => [newNotification, ...prev])
            } else if (payload.eventType === 'UPDATE') {
              const updatedNotification = payload.new as Notification
              setNotifications((prev) =>
                prev.map((notif) =>
                  notif.id === updatedNotification.id ? updatedNotification : notif
                )
              )
            } else if (payload.eventType === 'DELETE') {
              const deletedId = payload.old.id
              setNotifications((prev) => prev.filter((notif) => notif.id !== deletedId))
            }
          }
        )
        .subscribe((status: string, err: any) => {
          // Skip logging if error is empty object or null/undefined
          const isEmptyError = !err || 
            (typeof err === 'object' && Object.keys(err).length === 0 && JSON.stringify(err) === '{}')
          
          // Log only if there's a meaningful error (not just an empty object)
          if (!isEmptyError && (err?.message || (typeof err === 'string' && err.length > 0))) {
            console.error('[NotificationsList] Realtime channel error:', {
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
            console.warn('[NotificationsList] Realtime channel status:', {
              channelName,
              filter,
              status,
              hasError: !!err
            })
          }
          
          if (status === 'CLOSED') {
            console.warn('[NotificationsList] Realtime channel closed:', {
              channelName,
              filter,
              status,
              timestamp: new Date().toISOString()
            })
          }
          console.log('[NotificationsList] Subscribe status:', {
            channelName,
            filter,
            status,
            timestamp: new Date().toISOString()
          })
        })

      // Cleanup subscription on unmount or reconnectKey change
      return () => {
        console.log('[NotificationsList] Cleaning up subscription:', {
          channelName,
          filter
        })
        isSubscribed = false
        supabase.removeChannel(channel)
      }
    })
  }, [isHydrated, adminId, supabase, reconnectKey])

  const filteredNotifications = notifications.filter((notification) => {
    if (filter === 'unread') return !notification.is_read
    if (filter === 'read') return notification.is_read
    return true
  })

  const unreadCount = notifications.filter((n) => !n.is_read).length

  const handleMarkAsRead = async (notificationId: string) => {
    try {
      // Get CSRF token
      const csrfToken = await getCsrfToken()
      if (!csrfToken) {
        console.error('Failed to get CSRF token')
        return
      }

      await fetch('/api/notifications/mark-read', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER_NAME]: csrfToken,
        },
        credentials: 'include',
        body: JSON.stringify({ notification_id: notificationId }),
      })
      
      // Update local state immediately (real-time will also update it)
      setNotifications((prev) =>
        prev.map((notif) =>
          notif.id === notificationId ? { ...notif, is_read: true } : notif
        )
      )
    } catch (error) {
      console.error('Error marking as read:', error)
    }
  }

  const handleMarkAllAsRead = async () => {
    try {
      // Get CSRF token
      const csrfToken = await getCsrfToken()
      if (!csrfToken) {
        console.error('Failed to get CSRF token')
        return
      }

      await fetch('/api/notifications/mark-all-read', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER_NAME]: csrfToken,
        },
        credentials: 'include',
        body: JSON.stringify({ admin_id: adminId }),
      })
      
      // Update local state immediately
      setNotifications((prev) =>
        prev.map((notif) => ({ ...notif, is_read: true }))
      )
    } catch (error) {
      console.error('Error marking all as read:', error)
    }
  }

  const formatDateTime = (dateString: string) => {
    const date = new Date(dateString)
    return date.toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  }

  return (
    <div className="space-y-6">
      {/* Filter Tabs */}
      <div className="bg-white/80 backdrop-blur-sm rounded-2xl shadow-lg border border-pink-100 p-2 flex gap-2">
        <button
          onClick={() => setFilter('all')}
          className={`flex-1 px-4 py-3 rounded-xl font-semibold transition-all ${
            filter === 'all'
              ? 'bg-gradient-to-r from-pink-500 to-purple-500 text-white shadow-md'
              : 'text-gray-600 hover:bg-pink-50'
          }`}
        >
          All ({notifications.length})
        </button>
        <button
          onClick={() => setFilter('unread')}
          className={`flex-1 px-4 py-3 rounded-xl font-semibold transition-all ${
            filter === 'unread'
              ? 'bg-gradient-to-r from-pink-500 to-purple-500 text-white shadow-md'
              : 'text-gray-600 hover:bg-pink-50'
          }`}
        >
          Unread ({unreadCount})
        </button>
        <button
          onClick={() => setFilter('read')}
          className={`flex-1 px-4 py-3 rounded-xl font-semibold transition-all ${
            filter === 'read'
              ? 'bg-gradient-to-r from-pink-500 to-purple-500 text-white shadow-md'
              : 'text-gray-600 hover:bg-pink-50'
          }`}
        >
          Read ({notifications.length - unreadCount})
        </button>
      </div>

      {/* Mark All as Read Button */}
      {unreadCount > 0 && (
        <div className="flex justify-end">
          <button
            onClick={handleMarkAllAsRead}
            className="px-6 py-2 text-sm font-semibold text-pink-600 hover:text-pink-700 hover:bg-pink-50 rounded-xl transition-all"
          >
            Mark all as read
          </button>
        </div>
      )}

      {/* Notifications List */}
      {filteredNotifications.length === 0 ? (
        <div className="bg-white/80 backdrop-blur-sm rounded-2xl shadow-lg border border-pink-100 p-12 text-center">
          <svg className="w-16 h-16 text-gray-300 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
          </svg>
          <p className="text-gray-500">No {filter !== 'all' ? filter : ''} notifications</p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredNotifications.map((notification) => (
            <div
              key={notification.id}
              className={`bg-white/80 backdrop-blur-sm rounded-2xl shadow-lg border-2 p-6 transition-all ${
                !notification.is_read
                  ? 'border-pink-300 bg-gradient-to-r from-pink-50/50 to-purple-50/50'
                  : 'border-pink-100'
              }`}
            >
              <div className="flex items-start justify-between gap-4 mb-3">
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-2">
                    {notification.type === 'appointment_cancelled' && (
                      <div className="p-2 bg-red-100 rounded-lg">
                        <svg className="w-5 h-5 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </div>
                    )}
                    <h3 className="font-bold text-gray-900">{sanitizeText(notification.message)}</h3>
                  </div>

                  {notification.cancellation_reason && (
                    <div className="mt-3 p-4 bg-gradient-to-r from-pink-50 to-purple-50 rounded-xl border border-pink-200">
                      <p className="text-sm font-semibold text-gray-700 mb-1">Cancellation Reason:</p>
                      <p className="text-sm text-gray-600">{sanitizeText(notification.cancellation_reason)}</p>
                    </div>
                  )}

                  <p className="text-sm text-gray-500 mt-3">
                    {formatDateTime(notification.created_at)}
                  </p>
                </div>

                {!notification.is_read && (
                  <div className="flex flex-col items-end gap-2">
                    <div className="px-3 py-1 bg-gradient-to-r from-pink-500 to-rose-500 text-white text-xs font-bold rounded-full">
                      New
                    </div>
                    <button
                      onClick={() => handleMarkAsRead(notification.id)}
                      className="text-sm font-semibold text-pink-600 hover:text-pink-700 hover:underline"
                    >
                      Mark as read
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

