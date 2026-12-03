/**
 * knowledge-upload-form.tsx
 * Scope-aware multipart document upload control for the Knowledge Library.
 *
 * Places upload scope (`Global` vs `Thread`), chunking preset, and LightRAG graph toggle
 * directly beside the file selector so documents are never accidentally mis-scoped.
 */

"use client";

import React, { useRef, useState } from "react";
import { AlertCircle, CheckCircle2, FileUp } from "lucide-react";

import { useLiveAnnouncer } from "@/components/providers";
import { InfoHint } from "@/components/ui/info-hint";
import type { RecentThreadEntry } from "@/features/agents/recent-threads";
import { useUploadDocument } from "@/lib/api/hooks";
import type { RagPreset } from "@/lib/api/types";

import { RAG_PRESETS, validateDocumentFile } from "./knowledge-helpers";

// ---- Types ---------------------------------------------------------------

export interface KnowledgeUploadFormProps {
  defaultScope?: "global" | "thread";
  defaultThreadId?: string;
  recentThreads?: RecentThreadEntry[];
  onUploaded?: (documentId: string) => void;
}

// ---- Public API ----------------------------------------------------------

/**
 * Renders the document upload and background indexing trigger form.
 */
export function KnowledgeUploadForm({
  defaultScope = "global",
  defaultThreadId = "",
  recentThreads = [],
  onUploaded,
}: KnowledgeUploadFormProps) {
  const { announce } = useLiveAnnouncer();
  const uploadMutation = useUploadDocument();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [scope, setScope] = useState<"global" | "thread">(defaultScope);
  const [threadIdInput, setThreadIdInput] = useState(defaultThreadId);
  const [preset, setPreset] = useState<RagPreset>("balanced");
  const [indexGraph, setIndexGraph] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    setSuccessMessage(null);

    const fileError = validateDocumentFile(selectedFile);
    if (fileError) {
      setValidationError(fileError);
      return;
    }

    const trimmedThread = scope === "thread" ? threadIdInput.trim() : "";
    if (scope === "thread" && !trimmedThread) {
      setValidationError("Provide a target Thread ID when uploading to Thread scope.");
      return;
    }

    try {
      const response = await uploadMutation.mutateAsync({
        file: selectedFile as File,
        threadId: trimmedThread || undefined,
        preset,
        indexGraph,
      });

      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      setSuccessMessage(
        `Queued "${response.file_name}" (${response.status}) — polling status automatically.`,
      );
      announce(`Uploaded ${response.file_name}; status ${response.status}.`);
      onUploaded?.(response.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Upload failed.";
      setValidationError(msg);
      announce(`Document upload failed: ${msg}`);
    }
  };

  const displayError = validationError;

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="space-y-3 rounded-lg border border-slate-200 bg-white p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">Upload &amp; Index Document</h2>
          <p className="text-xs text-slate-500">
            Supports PDF, DOCX, XLSX, HTML, TXT, and Markdown up to 25 MB.
          </p>
        </div>
      </div>

      {displayError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <span>{displayError}</span>
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
          <span>{successMessage}</span>
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-12 md:items-end">
        <div className="md:col-span-4">
          <div className="flex items-center gap-1">
            <label htmlFor="kb-upload-file" className="block text-xs font-medium text-slate-700">
              Document file
            </label>
            <InfoHint
              label="Upload format and size details"
              description="Parsed via Microsoft MarkItDown into section-aware chunks and stored in Cloudflare R2 (max 25 MB). Supports PDF, DOCX, XLSX, HTML, TXT, and Markdown."
            />
          </div>
          <input
            ref={fileInputRef}
            id="kb-upload-file"
            type="file"
            onChange={(e) => {
              setSelectedFile(e.target.files?.[0] ?? null);
              setValidationError(null);
              setSuccessMessage(null);
            }}
            className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 file:mr-2.5 file:rounded file:border-0 file:bg-indigo-50 file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-indigo-700 hover:file:bg-indigo-100"
          />
        </div>

        <div className="md:col-span-2">
          <div className="flex items-center gap-1">
            <label htmlFor="kb-upload-scope" className="block text-xs font-medium text-slate-700">
              Scope
            </label>
            <InfoHint
              label="Visibility rules help"
              description="Global library documents can be retrieved across every chat. Thread isolated documents are restricted strictly to the selected conversation thread."
            />
          </div>
          <select
            id="kb-upload-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as "global" | "thread")}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          >
            <option value="global">Global library</option>
            <option value="thread">Thread isolated</option>
          </select>
        </div>

        {scope === "thread" && (
          <div className="md:col-span-3">
            <div className="flex items-center gap-1">
              <label
                htmlFor="kb-upload-thread-id"
                className="block text-xs font-medium text-slate-700"
              >
                Target thread ID
              </label>
              <InfoHint
                label="Conversation namespace binding"
                description="Binds the document exclusively to this thread's namespace. Deleting the thread removes its thread-scoped documents."
              />
            </div>
            <input
              id="kb-upload-thread-id"
              type="text"
              list="kb-recent-thread-options"
              value={threadIdInput}
              onChange={(e) => setThreadIdInput(e.target.value)}
              placeholder="Paste or select thread ID..."
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
            {recentThreads.length > 0 && (
              <datalist id="kb-recent-thread-options">
                {recentThreads.map((entry) => (
                  <option key={entry.threadId} value={entry.threadId}>
                    {entry.preview}
                  </option>
                ))}
              </datalist>
            )}
          </div>
        )}

        <div className={scope === "thread" ? "md:col-span-2" : "md:col-span-3"}>
          <div className="flex items-center gap-1">
            <label htmlFor="kb-upload-preset" className="block text-xs font-medium text-slate-700">
              Chunking preset
            </label>
            <InfoHint
              label="Chunk size and overlap details"
              description="Controls token chunk size and overlap: High precision creates finer exact-match chunks; High recall keeps larger surrounding context; Balanced is the general default."
            />
          </div>
          <select
            id="kb-upload-preset"
            value={preset}
            onChange={(e) => setPreset(e.target.value as RagPreset)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
          >
            {RAG_PRESETS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 md:col-span-3">
          <div className="inline-flex items-center gap-1.5">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={indexGraph}
                onChange={(e) => setIndexGraph(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-600"
              />
              <span>Graph index</span>
            </label>
            <InfoHint
              label="LightRAG extraction details"
              description="Also extracts entities and relationships into a LightRAG knowledge graph for multi-hop reasoning. Adds LLM extraction time and cost beyond standard hybrid vector + keyword indexing."
              align="right"
            />
          </div>

          <button
            type="submit"
            disabled={uploadMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-xs hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
          >
            <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{uploadMutation.isPending ? "Uploading..." : "Upload & Index"}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
