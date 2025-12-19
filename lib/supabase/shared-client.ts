'use client'

import { createBrowserClient } from '@supabase/ssr'

let sharedClient: ReturnType<typeof createBrowserClient> | null = null

export function getSharedClient() {
  if (!sharedClient) {
    sharedClient = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    )
    
    // Enable Supabase Realtime debug logging
    if (typeof window !== 'undefined' && sharedClient.realtime) {
      // @ts-ignore - logLevel exists but may not be in types
      sharedClient.realtime.logLevel = 'debug'
    }
  }
  
  return sharedClient
}

