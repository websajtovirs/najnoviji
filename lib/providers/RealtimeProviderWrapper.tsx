'use client'

import { RealtimeProvider } from './RealtimeProvider'

export function RealtimeProviderWrapper({ children }: { children: React.ReactNode }) {
  return <RealtimeProvider>{children}</RealtimeProvider>
}



