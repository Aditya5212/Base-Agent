/**
 * agent-editor-view.tsx
 * Create and edit surface for Agent identity and model configuration (/agents/new, /agents/:agentId).
 *
 * Preserves unedited AgentConfig subsections (`tools`, `knowledge_providers`, `guardrails`,
 * `structured_output`, `memory`, `advanced`) via `buildAgentUpdatePayload` on PUT saves.
 */

"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  MessageSquare,
  RefreshCw,
  Save,
  ShieldCheck,
} from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { StatusBadge } from "@/components/layout/status-badge";
import { useLiveAnnouncer } from "@/components/providers";
import { useMockAuth } from "@/features/auth/mock-auth-context";
import { ApiError } from "@/lib/api/client";
import { useAgent, useCreateAgent, useUpdateAgent } from "@/lib/api/hooks";
import type { AgentIdentityConfig, AgentModelConfig, AgentResponse } from "@/lib/api/types";

import {
  agentToDraft,
  buildAgentCreatePayload,
  buildAgentUpdatePayload,
  mapValidationIssuesToFields,
  MIN_SYSTEM_PROMPT_LENGTH,
  MODEL_PRESETS,
  PROVIDER_OPTIONS,
  RESPONSE_FORMAT_OPTIONS,
  validateAgentDraft,
  type AgentDraftField,
  type AgentEditorDraft,
} from "./agent-config-mapper";

// ---- Constants -----------------------------------------------------------

const CUSTOM_MODEL_SENTINEL = "__custom__";

// ---- Types ---------------------------------------------------------------

export interface AgentEditorViewProps {
  mode: "create" | "edit";
  agentId?: string;
}

// ---- Public API ----------------------------------------------------------

/**
 * Renders either the agent creation page or loads an existing agent for editing.
 */
export function AgentEditorView({ mode, agentId = "" }: AgentEditorViewProps) {
  const { isReady } = useMockAuth();
  const agentQuery = useAgent(mode === "edit" ? agentId : "");

  if (mode === "edit" && (!isReady || agentQuery.isPending)) {
    return (
      <AppShell
        title="Configure agent"
        description="Loading agent configuration..."
        breadcrumbs={[
          { label: "Workspace" },
          { label: "Agents", href: "/agents" },
          { label: "Loading..." },
        ]}
      >
        <div
          aria-busy="true"
          aria-label="Loading agent details"
          className="space-y-4 rounded-lg border border-slate-200 bg-white p-6"
        >
          <div className="h-5 w-48 animate-pulse rounded bg-slate-200" />
          <div className="h-24 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-24 w-full animate-pulse rounded bg-slate-100" />
        </div>
      </AppShell>
    );
  }

  if (mode === "edit" && agentQuery.isError) {
    const apiError = agentQuery.error instanceof ApiError ? agentQuery.error : null;
    const isNotFound = apiError?.status === 404;
    const isForbidden = apiError?.status === 403;

    return (
      <AppShell
        title="Agent unavailable"
        description="Could not load the requested agent configuration."
        breadcrumbs={[
          { label: "Workspace" },
          { label: "Agents", href: "/agents" },
          { label: "Unavailable" },
        ]}
      >
        <section
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-6 text-red-900"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" aria-hidden="true" />
            <div className="space-y-2">
              <h2 className="text-sm font-semibold">
                {isNotFound
                  ? "Agent not found"
                  : isForbidden
                    ? "Access denied for active tenant"
                    : "Failed to load agent"}
              </h2>
              <p className="text-sm text-red-800">
                {agentQuery.error instanceof Error
                  ? agentQuery.error.message
                  : "Unexpected error while retrieving agent."}
              </p>
              <div className="flex flex-wrap gap-2 pt-2">
                <Link
                  href="/agents"
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Back to Agents</span>
                </Link>
                {!isNotFound && !isForbidden && (
                  <button
                    type="button"
                    onClick={() => agentQuery.refetch()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-800 hover:bg-red-100"
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>
      </AppShell>
    );
  }

  const loadedAgent = mode === "edit" ? (agentQuery.data ?? null) : null;
  const formKey = loadedAgent ? loadedAgent.id : "create";

  return (
    <AgentEditorForm
      key={formKey}
      mode={mode}
      loadedAgent={loadedAgent}
    />
  );
}

// ---- Internal helpers ----------------------------------------------------

function AgentEditorForm({
  mode,
  loadedAgent,
}: {
  mode: "create" | "edit";
  loadedAgent: AgentResponse | null;
}) {
  const router = useRouter();
  const { announce } = useLiveAnnouncer();
  const { identity } = useMockAuth();

  const [draft, setDraft] = useState<AgentEditorDraft>(() => agentToDraft(loadedAgent));
  const [useCustomModel, setUseCustomModel] = useState<boolean>(() => {
    const initialModel = loadedAgent?.config?.model?.model_id ?? "deepseek-flash";
    return !MODEL_PRESETS.includes(initialModel as (typeof MODEL_PRESETS)[number]);
  });
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<AgentDraftField, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const createMutation = useCreateAgent();
  const updateMutation = useUpdateAgent(loadedAgent?.id ?? "");
  const isSaving = createMutation.isPending || updateMutation.isPending;

  const updateField = <K extends AgentDraftField>(key: K, value: AgentEditorDraft[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setSavedNotice(null);
  };

  const handleSubmit = async (navigateToPlaygroundAfter: boolean) => {
    setSubmitError(null);
    setSavedNotice(null);

    const validation = validateAgentDraft(draft);
    if (Object.keys(validation).length > 0) {
      setFieldErrors(validation);
      setSubmitError("Please resolve the highlighted validation errors before saving.");
      announce("Agent form has validation errors.");
      return;
    }

    try {
      const savedAgent =
        mode === "create"
          ? await createMutation.mutateAsync(buildAgentCreatePayload(draft))
          : await updateMutation.mutateAsync(buildAgentUpdatePayload(draft, loadedAgent));

      announce(`Saved agent ${savedAgent.name}.`);

      if (navigateToPlaygroundAfter) {
        router.push(`/agents/${savedAgent.id}/playground`);
        return;
      }

      if (mode === "create") {
        router.push(`/agents/${savedAgent.id}`);
        return;
      }

      setSavedNotice(`Saved changes (v${savedAgent.version}).`);
    } catch (err) {
      if (err instanceof ApiError && err.validationErrors.length > 0) {
        setFieldErrors((prev) => ({
          ...prev,
          ...mapValidationIssuesToFields(err.validationErrors),
        }));
      }
      const message = err instanceof Error ? err.message : "Failed to save agent configuration.";
      setSubmitError(message);
      announce(`Could not save agent: ${message}`);
    }
  };

  const handlePresetModelChange = (value: string) => {
    if (value === CUSTOM_MODEL_SENTINEL) {
      setUseCustomModel(true);
      if (MODEL_PRESETS.includes(draft.modelId as (typeof MODEL_PRESETS)[number])) {
        updateField("modelId", "");
      }
      return;
    }
    setUseCustomModel(false);
    updateField("modelId", value);
  };

  const providerCount = loadedAgent?.config?.knowledge_providers?.length ?? 1;
  const toolCount = loadedAgent?.config?.tools?.length ?? 0;

  return (
    <AppShell
      title={mode === "create" ? "New agent" : loadedAgent?.name || "Edit agent"}
      description={
        mode === "create"
          ? `Create a custom assistant for tenant ${identity.userId}.`
          : "Edit identity instructions and LLM model parameters. Unedited sub-configs remain intact."
      }
      breadcrumbs={[
        { label: "Workspace" },
        { label: "Agents", href: "/agents" },
        { label: mode === "create" ? "New agent" : loadedAgent?.name || "Edit" },
      ]}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/agents"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Agents</span>
          </Link>
          {loadedAgent && (
            <Link
              href={`/agents/${loadedAgent.id}/playground`}
              className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-sm font-medium text-indigo-700 hover:bg-indigo-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
            >
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              <span>Test agent</span>
            </Link>
          )}
        </div>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit(false);
        }}
        noValidate
        className="space-y-6"
      >
        {loadedAgent && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
            <span className="font-mono text-slate-800">{loadedAgent.id}</span>
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono">
              v{loadedAgent.version}
            </span>
            {loadedAgent.is_default && <StatusBadge tone="running" label="Default" icon="clock" />}
          </div>
        )}

        {submitError && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
            <span>{submitError}</span>
          </div>
        )}

        {savedNotice && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-900"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
            <span>{savedNotice}</span>
          </div>
        )}

        {/* Section 1: Identity */}
        <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Identity &amp; Instructions</h2>
            <p className="text-xs text-slate-500">
              Controls the agent&apos;s display name, persona prompt, language, and output format.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="agent-name" className="block text-sm font-medium text-slate-700">
                Agent name <span className="text-red-600">*</span>
              </label>
              <input
                id="agent-name"
                type="text"
                required
                value={draft.name}
                onChange={(e) => updateField("name", e.target.value)}
                placeholder="Support Desk Assistant"
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
              />
              {fieldErrors.name && (
                <p className="mt-1 text-xs text-red-600">{fieldErrors.name}</p>
              )}
            </div>

            <div>
              <label htmlFor="agent-locale" className="block text-sm font-medium text-slate-700">
                Locale
              </label>
              <input
                id="agent-locale"
                type="text"
                value={draft.locale}
                onChange={(e) => updateField("locale", e.target.value)}
                placeholder="English"
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
              />
              {fieldErrors.locale && (
                <p className="mt-1 text-xs text-red-600">{fieldErrors.locale}</p>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="agent-description" className="block text-sm font-medium text-slate-700">
              Description
            </label>
            <input
              id="agent-description"
              type="text"
              value={draft.description}
              onChange={(e) => updateField("description", e.target.value)}
              placeholder="Concise summary shown in the agents catalog..."
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
            />
            {fieldErrors.description && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.description}</p>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="agent-system-prompt" className="block text-sm font-medium text-slate-700">
                System prompt <span className="text-red-600">*</span>
              </label>
              <span className="font-mono text-xs text-slate-400">
                min {MIN_SYSTEM_PROMPT_LENGTH} chars ({draft.systemPrompt.trim().length})
              </span>
            </div>
            <textarea
              id="agent-system-prompt"
              rows={5}
              required
              value={draft.systemPrompt}
              onChange={(e) => updateField("systemPrompt", e.target.value)}
              placeholder="Describe how this agent should reason, format responses, and behave..."
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
            />
            {fieldErrors.systemPrompt && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.systemPrompt}</p>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="agent-response-format" className="block text-sm font-medium text-slate-700">
                Response format
              </label>
              <select
                id="agent-response-format"
                value={draft.responseFormat}
                onChange={(e) =>
                  updateField("responseFormat", e.target.value as AgentIdentityConfig["response_format"])
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
              >
                {RESPONSE_FORMAT_OPTIONS.map((fmt) => (
                  <option key={fmt} value={fmt}>
                    {fmt}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-end pb-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={draft.isDefault}
                  onChange={(e) => updateField("isDefault", e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                />
                <span>Set as default assistant for this tenant</span>
              </label>
            </div>
          </div>
        </section>

        {/* Section 2: Model */}
        <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Model &amp; Generation</h2>
            <p className="text-xs text-slate-500">
              Select the target LLM backend and sampling settings.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="agent-provider" className="block text-sm font-medium text-slate-700">
                Provider
              </label>
              <select
                id="agent-provider"
                value={draft.provider}
                onChange={(e) =>
                  updateField("provider", e.target.value as AgentModelConfig["provider"])
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
              >
                {PROVIDER_OPTIONS.map((prov) => (
                  <option key={prov} value={prov}>
                    {prov}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="agent-model-preset" className="block text-sm font-medium text-slate-700">
                Model ID
              </label>
              <select
                id="agent-model-preset"
                value={useCustomModel ? CUSTOM_MODEL_SENTINEL : draft.modelId}
                onChange={(e) => handlePresetModelChange(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
              >
                {MODEL_PRESETS.map((preset) => (
                  <option key={preset} value={preset}>
                    {preset}
                  </option>
                ))}
                <option value={CUSTOM_MODEL_SENTINEL}>Custom model ID...</option>
              </select>

              {useCustomModel && (
                <div className="mt-2">
                  <label htmlFor="agent-custom-model" className="sr-only">
                    Custom model identifier
                  </label>
                  <input
                    id="agent-custom-model"
                    type="text"
                    value={draft.modelId}
                    onChange={(e) => updateField("modelId", e.target.value)}
                    placeholder="e.g. gpt-4o"
                    className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
                  />
                </div>
              )}

              {fieldErrors.modelId && (
                <p className="mt-1 text-xs text-red-600">{fieldErrors.modelId}</p>
              )}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="agent-temperature" className="block text-sm font-medium text-slate-700">
                Temperature
              </label>
              <input
                id="agent-temperature"
                type="number"
                step="0.1"
                min="0"
                max="2"
                value={draft.temperature}
                onChange={(e) => updateField("temperature", Number(e.target.value))}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
              />
              {fieldErrors.temperature && (
                <p className="mt-1 text-xs text-red-600">{fieldErrors.temperature}</p>
              )}
            </div>

            <div>
              <label htmlFor="agent-max-tokens" className="block text-sm font-medium text-slate-700">
                Max tokens
              </label>
              <input
                id="agent-max-tokens"
                type="number"
                step="1"
                min="1"
                max="32000"
                value={draft.maxTokens}
                onChange={(e) => updateField("maxTokens", Number(e.target.value))}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
              />
              {fieldErrors.maxTokens && (
                <p className="mt-1 text-xs text-red-600">{fieldErrors.maxTokens}</p>
              )}
            </div>

            <div className="flex items-end pb-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={draft.enableThinking}
                  onChange={(e) => updateField("enableThinking", e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
                />
                <span>Enable thinking mode</span>
              </label>
            </div>
          </div>
        </section>

        {/* Preserved Sub-configs Summary */}
        {loadedAgent && (
          <section className="flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            <div>
              <p className="font-medium text-slate-800">
                Additional configuration preserved on save
              </p>
              <p className="mt-0.5">
                {providerCount} knowledge provider(s), {toolCount} attached tool(s), structured
                output, guardrails, memory window, and advanced limits remain intact when updating
                Identity or Model settings here.
              </p>
            </div>
          </section>
        )}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 pt-4">
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSubmit(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
          >
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            <span>{mode === "create" ? "Create & Test" : "Save & Test"}</span>
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            <span>{isSaving ? "Saving..." : mode === "create" ? "Create agent" : "Save changes"}</span>
          </button>
        </div>
      </form>
    </AppShell>
  );
}
