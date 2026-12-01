/**
 * agent-config-mapper.ts
 * Converts between AgentResponse JSONB configs and UI 1 editor draft state.
 *
 * Invariant: `buildAgentUpdatePayload` always merges UI-edited fields back onto the loaded
 * `AgentConfig` so unedited sections (tools, knowledge providers, guardrails, structured
 * output, memory, advanced, custom_settings) are never wiped on PUT /agents/{id}.
 */

import type {
  AgentConfig,
  AgentCreate,
  AgentIdentityConfig,
  AgentModelConfig,
  AgentResponse,
  AgentUpdate,
  ValidationIssue,
} from "@/lib/api/types";

// ---- Constants -----------------------------------------------------------

export const MIN_SYSTEM_PROMPT_LENGTH = 10;
export const DEFAULT_SYSTEM_PROMPT = "You are a helpful and intelligent AI assistant.";

export const MODEL_PRESETS = ["deepseek-flash", "deepseek-v4-pro"] as const;
export const PROVIDER_OPTIONS = ["deepseek", "openai", "anthropic", "custom"] as const;
export const RESPONSE_FORMAT_OPTIONS = ["markdown", "text", "json"] as const;

// ---- Types ---------------------------------------------------------------

export interface AgentEditorDraft {
  name: string;
  description: string;
  isDefault: boolean;
  systemPrompt: string;
  locale: string;
  responseFormat: AgentIdentityConfig["response_format"];
  provider: AgentModelConfig["provider"];
  modelId: string;
  temperature: number;
  maxTokens: number;
  enableThinking: boolean;
}

export type AgentDraftField = keyof AgentEditorDraft;

// ---- Public API ----------------------------------------------------------

/**
 * Hydrates an editable UI 1 draft from an existing `AgentResponse`, or supplies
 * sensible backend-aligned defaults for creating a new agent.
 */
export function agentToDraft(agent?: AgentResponse | null): AgentEditorDraft {
  const identity = agent?.config?.identity;
  const model = agent?.config?.model;

  return {
    name: agent?.name ?? "",
    description: agent?.description ?? "",
    isDefault: agent?.is_default ?? false,
    systemPrompt: identity?.system_prompt ?? DEFAULT_SYSTEM_PROMPT,
    locale: identity?.locale ?? "English",
    responseFormat: identity?.response_format ?? "markdown",
    provider: model?.provider ?? "deepseek",
    modelId: model?.model_id ?? "deepseek-flash",
    temperature: model?.temperature ?? 0.7,
    maxTokens: model?.max_tokens ?? 4096,
    enableThinking: model?.enable_thinking ?? false,
  };
}

/**
 * Validates required draft fields locally before dispatching to the backend.
 */
export function validateAgentDraft(
  draft: AgentEditorDraft,
): Partial<Record<AgentDraftField, string>> {
  const errors: Partial<Record<AgentDraftField, string>> = {};

  if (!draft.name.trim()) {
    errors.name = "Agent name is required.";
  } else if (draft.name.trim().length > 255) {
    errors.name = "Agent name must be at most 255 characters.";
  }

  if (draft.description.length > 1000) {
    errors.description = "Description must be at most 1000 characters.";
  }

  if (draft.systemPrompt.trim().length < MIN_SYSTEM_PROMPT_LENGTH) {
    errors.systemPrompt = `System prompt must be at least ${MIN_SYSTEM_PROMPT_LENGTH} characters.`;
  }

  if (!draft.modelId.trim()) {
    errors.modelId = "Model ID is required.";
  }

  if (Number.isNaN(draft.temperature) || draft.temperature < 0 || draft.temperature > 2) {
    errors.temperature = "Temperature must be between 0.0 and 2.0.";
  }

  if (
    Number.isNaN(draft.maxTokens) ||
    !Number.isInteger(draft.maxTokens) ||
    draft.maxTokens < 1 ||
    draft.maxTokens > 32000
  ) {
    errors.maxTokens = "Max tokens must be a whole number between 1 and 32000.";
  }

  return errors;
}

/**
 * Builds an `AgentCreate` payload for `POST /api/v1/agents`.
 */
export function buildAgentCreatePayload(draft: AgentEditorDraft): AgentCreate {
  const baseConfig: AgentConfig = {
    identity: {
      system_prompt: draft.systemPrompt.trim(),
      locale: draft.locale.trim() || "English",
      response_format: draft.responseFormat,
    },
    model: {
      provider: draft.provider,
      model_id: draft.modelId.trim(),
      temperature: draft.temperature,
      max_tokens: draft.maxTokens,
      enable_thinking: draft.enableThinking,
      base_url: null,
    },
  };

  return {
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    is_default: draft.isDefault,
    is_published: false,
    config: baseConfig,
  };
}

/**
 * Builds an `AgentUpdate` payload for `PUT /api/v1/agents/{id}` while strictly preserving
 * all unedited `AgentConfig` sections (`knowledge_providers`, `tools`, `guardrails`, etc.).
 */
export function buildAgentUpdatePayload(
  draft: AgentEditorDraft,
  loadedAgent?: AgentResponse | null,
): AgentUpdate {
  const existingConfig = loadedAgent?.config;
  const mergedConfig: AgentConfig = {
    ...(existingConfig ?? {}),
    identity: {
      ...(existingConfig?.identity ?? {}),
      system_prompt: draft.systemPrompt.trim(),
      locale: draft.locale.trim() || "English",
      response_format: draft.responseFormat,
    },
    model: {
      ...(existingConfig?.model ?? {}),
      provider: draft.provider,
      model_id: draft.modelId.trim(),
      temperature: draft.temperature,
      max_tokens: draft.maxTokens,
      enable_thinking: draft.enableThinking,
      base_url: existingConfig?.model?.base_url ?? null,
    },
  };

  return {
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    is_default: draft.isDefault,
    config: mergedConfig,
  };
}

/**
 * Maps FastAPI 422 validation error paths onto UI 1 editor fields.
 */
export function mapValidationIssuesToFields(
  issues: ValidationIssue[],
): Partial<Record<AgentDraftField, string>> {
  const mapped: Partial<Record<AgentDraftField, string>> = {};

  for (const issue of issues) {
    const key = issue.loc[issue.loc.length - 1];
    if (key === "name") mapped.name = issue.msg;
    else if (key === "description") mapped.description = issue.msg;
    else if (key === "system_prompt") mapped.systemPrompt = issue.msg;
    else if (key === "locale") mapped.locale = issue.msg;
    else if (key === "response_format") mapped.responseFormat = issue.msg;
    else if (key === "provider") mapped.provider = issue.msg;
    else if (key === "model_id") mapped.modelId = issue.msg;
    else if (key === "temperature") mapped.temperature = issue.msg;
    else if (key === "max_tokens") mapped.maxTokens = issue.msg;
  }

  return mapped;
}
