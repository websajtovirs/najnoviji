'use client'

import { useEffect, useState, createContext, useContext, useMemo } from 'react'
import { getSharedClient } from '@/lib/supabase/shared-client'

interface RealtimeContextType {
  reconnectKey: number
  supabase: ReturnType<typeof getSharedClient>
}

const RealtimeContext = createContext<RealtimeContextType | null>(null)

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const supabase = useMemo(() => getSharedClient(), [])
  const [reconnectKey, setReconnectKey] = useState(0)

  useEffect(() => {
    const { data: authListener } = supabase.auth.onAuthStateChange((event: string, session: any) => {
      if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
        console.log('[RealtimeProvider] Auth event:', event)
        if (session?.access_token) {
          supabase.realtime.setAuth(session.access_token)
          // Povećaj reconnectKey da pokrene useEffect u komponentama
          setReconnectKey(prev => prev + 1)
        }
      } else if (event === 'SIGNED_OUT') {
        console.log('[RealtimeProvider] User signed out, invalidating token')
        // Invalidiraj token - komponente će cleanup kanale preko reconnectKey
        supabase.realtime.setAuth('')
        // Povećaj reconnectKey da zatvori sve kanale
        setReconnectKey(prev => prev + 1)
      }
    })

    // Online event listener
    const handleOnline = () => {
      console.log('[RealtimeProvider] Online event detected')
      setReconnectKey(prev => prev + 1)
    }

    window.addEventListener('online', handleOnline)

    return () => {
      authListener?.subscription.unsubscribe()
      window.removeEventListener('online', handleOnline)
    }
  }, [supabase])

  return (
    <RealtimeContext.Provider value={{ reconnectKey, supabase }}>
      {children}
    </RealtimeContext.Provider>
  )
}

export function useRealtime() {
  const context = useContext(RealtimeContext)
  if (!context) {
    throw new Error('useRealtime must be used within RealtimeProvider')
  }
  return context
}

