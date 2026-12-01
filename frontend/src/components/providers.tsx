"use client";

import React, { createContext, useCallback, useContext, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockAuthProvider } from "@/features/auth/mock-auth-context";

interface LiveRegionContextValue {
  announce: (message: string) => void;
}

const LiveRegionContext = createContext<LiveRegionContextValue>({
  announce: () => {},
});

export function useLiveAnnouncer(): LiveRegionContextValue {
  return useContext(LiveRegionContext);
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        refetchOnWindowFocus: false,
      },
      mutations: {
        // Never blindly retry side-effecting mutations (sending messages, tools, or starting runs).
        retry: false,
      },
    },
  });
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(makeQueryClient);
  const [liveMessage, setLiveMessage] = useState("");

  const announce = useCallback((message: string) => {
    // Clear briefly so repeating identical announcements still triggers screen readers.
    setLiveMessage("");
    requestAnimationFrame(() => {
      setLiveMessage(message);
    });
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <MockAuthProvider>
        <LiveRegionContext.Provider value={{ announce }}>
          {children}
          <div aria-live="polite" aria-atomic="true" className="sr-only">
            {liveMessage}
          </div>
        </LiveRegionContext.Provider>
      </MockAuthProvider>
    </QueryClientProvider>
  );
}
