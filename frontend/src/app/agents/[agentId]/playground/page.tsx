/**
 * agents/[agentId]/playground/page.tsx
 * Entry helper redirecting /agents/:agentId/playground to a fresh conversation thread URL.
 */

"use client";

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";

export default function PlaygroundRedirectPage() {
  const router = useRouter();
  const params = useParams<{ agentId: string }>();
  const agentId = typeof params.agentId === "string" ? params.agentId : "";

  useEffect(() => {
    if (!agentId) {
      router.replace("/agents");
      return;
    }
    const freshThreadId =
      typeof globalThis.crypto?.randomUUID === "function"
        ? globalThis.crypto.randomUUID()
        : `thread-${Date.now()}`;
    router.replace(`/agents/${agentId}/playground/${freshThreadId}`);
  }, [agentId, router]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600">
      Starting new conversation thread...
    </div>
  );
}
