/**
 * configure-agent-panel.tsx
 * Collapsible VS Code-style left side panel for editing Agent settings inside Playground.
 *
 * Reuses `agent-config-mapper.ts` so full `AgentConfig` sub-sections remain intact on PUT,
 * without forcing the user to navigate away from their active conversation.
 */

"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Save,
  X,
} from "lucide-react";

import { useLiveAnnouncer } from "@/components/providers";
import { ApiError } from "@/lib/api/client";
import { useUpdateAgent } from "@/lib/api/hooks";
import type { AgentIdentityConfig, AgentModelConfig, AgentResponse } from "@/lib/api/types";

import {
  agentToDraft,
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

export interface ConfigureAgentPanelProps {
  agent: AgentResponse | null;
  isLoading: boolean;
  onClose: () => void;
}

// ---- Public API ----------------------------------------------------------

/**
 * Renders the scrollable left configuration drawer beside the Playground transcript.
 */
export function ConfigureAgentPanel({
  agent,
  isLoading,
  onClose,
}: ConfigureAgentPanelProps) {
  if (isLoading || !agent) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-white">
        <PanelHeader agentId={agent?.id} onClose={onClose} />
        <div className="flex-1 space-y-3 overflow-y-auto p-4" aria-busy="true">
          <div className="h-4 w-32 animate-pulse rounded bg-slate-200" />
          <div className="h-24 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-16 w-full animate-pulse rounded bg-slate-100" />
        </div>
      </div>
    );
  }

  return (
    <ConfigureAgentForm
      key={agent.id}
      agent={agent}
      onClose={onClose}
    />
  );
}

// ---- Internal helpers ----------------------------------------------------

function PanelHeader({
  agentId,
  onClose,
}: {
  agentId?: string;
  onClose: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-3.5 py-2.5">
      <div className="min-w-0">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
          Configure Agent
        </h2>
      </div>
      <div className="flex items-center gap-1">
        {agentId && (
          <Link
            href={`/agents/${agentId}`}
            title="Open full configuration page"
            aria-label="Open full configuration page"
            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close configure agent panel"
          className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function ConfigureAgentForm({
  agent,
  onClose,
}: {
  agent: AgentResponse;
  onClose: () => void;
}) {
  const { announce } = useLiveAnnouncer();
  const updateMutation = useUpdateAgent(agent.id);

  const [draft, setDraft] = useState<AgentEditorDraft>(() => agentToDraft(agent));
  const [useCustomModel, setUseCustomModel] = useState<boolean>(() => {
    const modelId = agent.config?.model?.model_id ?? "deepseek-flash";
    return !MODEL_PRESETS.includes(modelId as (typeof MODEL_PRESETS)[number]);
  });
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<AgentDraftField, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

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

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setSavedNotice(null);

    const validation = validateAgentDraft(draft);
    if (Object.keys(validation).length > 0) {
      setFieldErrors(validation);
      setSubmitError("Resolve highlighted validation errors before saving.");
      announce("Agent configuration has validation errors.");
      return;
    }

    try {
      const updated = await updateMutation.mutateAsync(buildAgentUpdatePayload(draft, agent));
      setSavedNotice(`Saved v${updated.version}`);
      announce(`Updated configuration for ${updated.name}.`);
    } catch (err) {
      if (err instanceof ApiError && err.validationErrors.length > 0) {
        setFieldErrors((prev) => ({
          ...prev,
          ...mapValidationIssuesToFields(err.validationErrors),
        }));
      }
      const message = err instanceof Error ? err.message : "Failed to update agent.";
      setSubmitError(message);
      announce(`Could not update agent: ${message}`);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSave(e)}
      noValidate
      className="flex h-full min-h-0 flex-col bg-white"
    >
      <PanelHeader agentId={agent.id} onClose={onClose} />

      <div className="flex-1 min-h-0 space-y-3.5 overflow-y-auto p-3.5 text-xs">
        {submitError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded border border-red-200 bg-red-50 p-2.5 text-red-900"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" aria-hidden="true" />
            <span>{submitError}</span>
          </div>
        )}

        {savedNotice && (
          <div
            role="status"
            className="flex items-center gap-2 rounded border border-emerald-200 bg-emerald-50 p-2.5 text-emerald-900"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
            <span>{savedNotice}</span>
          </div>
        )}

        <div>
          <label htmlFor="side-agent-name" className="block font-medium text-slate-700">
            Name
          </label>
          <input
            id="side-agent-name"
            type="text"
            value={draft.name}
            onChange={(e) => updateField("name", e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
          {fieldErrors.name && <p className="mt-1 text-red-600">{fieldErrors.name}</p>}
        </div>

        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="side-agent-prompt" className="block font-medium text-slate-700">
              System prompt
            </label>
            <span className="font-mono text-[11px] text-slate-400">
              {draft.systemPrompt.trim().length}/{MIN_SYSTEM_PROMPT_LENGTH}+
            </span>
          </div>
          <textarea
            id="side-agent-prompt"
            rows={5}
            value={draft.systemPrompt}
            onChange={(e) => updateField("systemPrompt", e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs leading-relaxed text-slate-900 focus:border-indigo-500 focus:outline-none"
          />
          {fieldErrors.systemPrompt && (
            <p className="mt-1 text-red-600">{fieldErrors.systemPrompt}</p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label htmlFor="side-agent-locale" className="block font-medium text-slate-700">
              Locale
            </label>
            <input
              id="side-agent-locale"
              type="text"
              value={draft.locale}
              onChange={(e) => updateField("locale", e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="side-agent-format" className="block font-medium text-slate-700">
              Format
            </label>
            <select
              id="side-agent-format"
              value={draft.responseFormat}
              onChange={(e) =>
                updateField(
                  "responseFormat",
                  e.target.value as AgentIdentityConfig["response_format"],
                )
              }
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            >
              {RESPONSE_FORMAT_OPTIONS.map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label htmlFor="side-agent-provider" className="block font-medium text-slate-700">
              Provider
            </label>
            <select
              id="side-agent-provider"
              value={draft.provider}
              onChange={(e) =>
                updateField("provider", e.target.value as AgentModelConfig["provider"])
              }
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            >
              {PROVIDER_OPTIONS.map((prov) => (
                <option key={prov} value={prov}>
                  {prov}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="side-agent-model" className="block font-medium text-slate-700">
              Model ID
            </label>
            <select
              id="side-agent-model"
              value={useCustomModel ? CUSTOM_MODEL_SENTINEL : draft.modelId}
              onChange={(e) => {
                if (e.target.value === CUSTOM_MODEL_SENTINEL) {
                  setUseCustomModel(true);
                  updateField("modelId", "");
                } else {
                  setUseCustomModel(false);
                  updateField("modelId", e.target.value);
                }
              }}
              className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            >
              {MODEL_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {preset}
                </option>
              ))}
              <option value={CUSTOM_MODEL_SENTINEL}>Custom...</option>
            </select>
          </div>
        </div>

        {useCustomModel && (
          <div>
            <label htmlFor="side-custom-model" className="block font-medium text-slate-700">
              Custom Model ID
            </label>
            <input
              id="side-custom-model"
              type="text"
              value={draft.modelId}
              onChange={(e) => updateField("modelId", e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
            {fieldErrors.modelId && <p className="mt-1 text-red-600">{fieldErrors.modelId}</p>}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label htmlFor="side-agent-temp" className="block font-medium text-slate-700">
              Temperature
            </label>
            <input
              id="side-agent-temp"
              type="number"
              step="0.1"
              min="0"
              max="2"
              value={draft.temperature}
              onChange={(e) => updateField("temperature", Number(e.target.value))}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
            {fieldErrors.temperature && (
              <p className="mt-1 text-red-600">{fieldErrors.temperature}</p>
            )}
          </div>

          <div>
            <label htmlFor="side-agent-tokens" className="block font-medium text-slate-700">
              Max tokens
            </label>
            <input
              id="side-agent-tokens"
              type="number"
              min="1"
              max="32000"
              value={draft.maxTokens}
              onChange={(e) => updateField("maxTokens", Number(e.target.value))}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
            {fieldErrors.maxTokens && (
              <p className="mt-1 text-red-600">{fieldErrors.maxTokens}</p>
            )}
          </div>
        </div>

        <label className="flex cursor-pointer items-center gap-2 pt-1 text-slate-700">
          <input
            type="checkbox"
            checked={draft.enableThinking}
            onChange={(e) => updateField("enableThinking", e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
          />
          <span>Enable thinking / reasoning mode</span>
        </label>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2.5">
        <span className="font-mono text-[11px] text-slate-500">v{agent.version}</span>
        <button
          type="submit"
          disabled={updateMutation.isPending}
          className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-indigo-700 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
        >
          <Save className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{updateMutation.isPending ? "Saving..." : "Save changes"}</span>
        </button>
      </div>
    </form>
  );
}
