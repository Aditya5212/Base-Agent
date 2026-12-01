/**
 * agents/[agentId]/playground/[threadId]/page.tsx
 * Dynamic route rendering the interactive Agent Playground for a persistent thread ID.
 */

import { PlaygroundView } from "@/features/agents/playground-view";

export default async function AgentPlaygroundPage({
  params,
}: {
  params: Promise<{ agentId: string; threadId: string }>;
}) {
  const { agentId, threadId } = await params;
  return <PlaygroundView agentId={agentId} threadId={threadId} />;
}
