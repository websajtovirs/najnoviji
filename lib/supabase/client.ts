import { createBrowserClient } from '@supabase/ssr'

export function createClient() {
  const client = createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  )
  
  // Enable Supabase Realtime debug logging
  if (typeof window !== 'undefined' && client.realtime) {
    // @ts-ignore - logLevel exists but may not be in types
    client.realtime.logLevel = 'debug'
  }
  
  return client
}

