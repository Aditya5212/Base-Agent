/**
 * agents/[agentId]/page.tsx
 * Route entry for configuring an existing agent.
 */

import { AgentEditorView } from "@/features/agents/agent-editor-view";

export default async function EditAgentPage({
  params,
}: {
  params: Promise<{ agentId: string }>;
}) {
  const { agentId } = await params;
  return <AgentEditorView mode="edit" agentId={agentId} />;
}
