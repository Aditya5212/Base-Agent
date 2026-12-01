/**
 * agents/new/page.tsx
 * Route entry for creating a new custom agent.
 */

import { AgentEditorView } from "@/features/agents/agent-editor-view";

export default function NewAgentPage() {
  return <AgentEditorView mode="create" />;
}
