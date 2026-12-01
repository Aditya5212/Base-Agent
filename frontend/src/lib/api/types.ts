import type { components } from "./schema";
import type { MockUserRole } from "@/lib/env";

export type AgentConfig = components["schemas"]["AgentConfig"];
export type AgentIdentityConfig = components["schemas"]["IdentityConfig"];
export type AgentModelConfig = components["schemas"]["ModelConfig"];
export type AgentCreate = components["schemas"]["AgentCreate"];
export type AgentUpdate = components["schemas"]["AgentUpdate"];
export type AgentCloneRequest = components["schemas"]["AgentCloneRequest"];
export type AgentResponse = components["schemas"]["AgentResponse"];
export type AgentListResponse = components["schemas"]["AgentListResponse"];

export type ChatRequest = components["schemas"]["ChatRequest"];
export type ChatResponse = components["schemas"]["ChatResponse"];
export type ChatMessage = components["schemas"]["ChatMessage"];
export type ThreadHistoryResponse = components["schemas"]["ThreadHistoryResponse"];
export type DeleteThreadResponse = components["schemas"]["DeleteThreadResponse"];

export type UserCreate = components["schemas"]["UserCreate"];
export type UserStats = components["schemas"]["UserStats"];
export type UserResponse = components["schemas"]["UserResponse"];

export type DatabaseHealth = components["schemas"]["DatabaseHealth"];
export type HealthResponse = components["schemas"]["HealthResponse"];

export interface PingResponse {
  status: string;
}

export interface WorkflowCapabilities {
  node_types: string[];
  knowledge_providers: string[];
  knowledge_scopes: string[];
  knowledge_attachment_node_types: string[];
  parallel_execution: boolean;
  subgraph_execution: boolean;
  agent_tools: boolean;
  structured_output_validation: boolean;
  long_term_memory: boolean;
  automatic_summarization: boolean;
  execution_events: boolean;
  state_inspection: boolean;
  manual_pause: boolean;
  cancellation: boolean;
  execution_budgets: boolean;
  worker_recovery: boolean;
  streaming?: {
    text?: string;
    tools_or_output_validation?: string;
  };
  [key: string]: unknown;
}

export interface MockIdentity {
  userId: string;
  role: MockUserRole;
  email: string;
}

export interface ValidationIssue {
  loc: Array<string | number>;
  msg: string;
  type?: string;
}
