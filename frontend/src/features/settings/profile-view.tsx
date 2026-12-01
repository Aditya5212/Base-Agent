"use client";

import React, { useState } from "react";
import { AlertCircle, Check, RefreshCw, Shield, UserPlus } from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { StatusBadge } from "@/components/layout/status-badge";
import { useLiveAnnouncer } from "@/components/providers";
import {
  PRESET_IDENTITIES,
  useMockAuth,
} from "@/features/auth/mock-auth-context";
import { ApiError } from "@/lib/api/client";
import {
  useCapabilities,
  useCurrentUser,
  useHealth,
  usePing,
  useProvisionDemoUser,
} from "@/lib/api/hooks";
import type { MockUserRole } from "@/lib/env";

export function ProfileView() {
  const { identity, switchIdentity, resetIdentity } = useMockAuth();
  const { announce } = useLiveAnnouncer();

  const [draftUserId, setDraftUserId] = useState<string | null>(null);
  const [draftRole, setDraftRole] = useState<MockUserRole | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const customUserId = draftUserId ?? identity.userId;
  const customRole = draftRole ?? identity.role;

  const meQuery = useCurrentUser();
  const pingQuery = usePing();
  const healthQuery = useHealth();
  const capabilitiesQuery = useCapabilities();
  const provisionMutation = useProvisionDemoUser();

  const meError = meQuery.error instanceof ApiError ? meQuery.error : null;
  const isUnprovisioned = meError?.status === 404;

  const handleApplyIdentity = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = customUserId.trim();
    if (!trimmed) {
      setFormError("User ID cannot be empty.");
      return;
    }
    setFormError(null);
    setDraftUserId(null);
    setDraftRole(null);
    switchIdentity({ userId: trimmed, role: customRole });
    announce(`Switched active mock tenant to ${trimmed} (${customRole}).`);
  };

  const handlePresetClick = (preset: (typeof PRESET_IDENTITIES)[number]["identity"]) => {
    setFormError(null);
    setDraftUserId(null);
    setDraftRole(null);
    switchIdentity(preset);
    announce(`Switched active mock tenant to ${preset.userId}.`);
  };

  const handleProvision = async () => {
    try {
      const created = await provisionMutation.mutateAsync({});
      await meQuery.refetch();
      announce(`Provisioned user profile for ${created.id}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to provision user";
      announce(`Provisioning failed: ${msg}`);
    }
  };

  return (
    <AppShell
      title="Settings & Profile"
      description="Configure the local mock identity header sent with every API request and inspect backend readiness."
      breadcrumbs={[
        { label: "Workspace" },
        { label: "Settings" },
        { label: "Profile" },
      ]}
    >
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Mock Identity Switcher */}
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Development Mock Identity
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Sent as <span className="font-mono text-xs">X-User-ID</span> and{" "}
                <span className="font-mono text-xs">X-User-Role</span> headers. Switching clears
                cached tenant queries immediately.
              </p>
            </div>
            <Shield className="h-5 w-5 shrink-0 text-indigo-600" aria-hidden="true" />
          </div>

          <div className="mt-4 space-y-2">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Quick Presets
            </p>
            <div className="flex flex-wrap gap-2">
              {PRESET_IDENTITIES.map((item) => {
                const isActive =
                  identity.userId === item.identity.userId &&
                  identity.role === item.identity.role;
                return (
                  <button
                    key={item.identity.userId}
                    type="button"
                    onClick={() => handlePresetClick(item.identity)}
                    aria-pressed={isActive}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
                      isActive
                        ? "border-indigo-300 bg-indigo-50 text-indigo-800"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {isActive && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <form onSubmit={handleApplyIdentity} className="mt-5 space-y-4 border-t border-slate-200 pt-4">
            <div>
              <label htmlFor="mock-user-id" className="block text-sm font-medium text-slate-800">
                Active User ID (X-User-ID)
              </label>
              <input
                id="mock-user-id"
                type="text"
                value={customUserId}
                onChange={(e) => setDraftUserId(e.target.value)}
                placeholder="e.g. ui-demo"
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="mock-user-role" className="block text-sm font-medium text-slate-800">
                Role (X-User-Role)
              </label>
              <select
                id="mock-user-role"
                value={customRole}
                onChange={(e) => setDraftRole(e.target.value as MockUserRole)}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-600/20 focus:outline-none"
              >
                <option value="user">user (ordinary builder)</option>
                <option value="admin">admin (operator access)</option>
                <option value="root">root (local administrator)</option>
              </select>
            </div>

            {formError && (
              <p role="alert" className="text-sm text-red-700">
                {formError}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className="inline-flex items-center rounded-md bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
              >
                Apply Identity
              </button>
              <button
                type="button"
                onClick={() => {
                  resetIdentity();
                  setDraftUserId(null);
                  setDraftRole(null);
                  announce("Reset mock identity to default.");
                }}
                className="inline-flex items-center rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
              >
                Reset to Default
              </button>
            </div>
          </form>
        </section>

        {/* Backend User Record (/users/me) */}
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Backend Profile (<span className="font-mono text-sm">GET /users/me</span>)
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Persisted account record and workspace counts for{" "}
                <span className="font-mono text-xs">{identity.userId}</span>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => meQuery.refetch()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${meQuery.isFetching ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              <span>Refresh</span>
            </button>
          </div>

          {meQuery.isPending && (
            <p className="mt-4 text-sm text-slate-500">Loading profile from API...</p>
          )}

          {isUnprovisioned && (
            <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-semibold">Local mock tenant is not yet persisted in PostgreSQL</p>
              <p className="mt-1 text-amber-800">
                <span className="font-mono text-xs">GET /users/me</span> returned 404 for{" "}
                <span className="font-mono text-xs">{identity.userId}</span>. Creating the user
                seeds their profile and default assistant agent.
              </p>
              {provisionMutation.isError && (
                <p role="alert" className="mt-2 text-xs text-red-700">
                  {provisionMutation.error instanceof Error
                    ? provisionMutation.error.message
                    : "Provisioning failed."}
                </p>
              )}
              <button
                type="button"
                onClick={handleProvision}
                disabled={provisionMutation.isPending}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-amber-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-60"
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {provisionMutation.isPending ? "Provisioning..." : "Provision user & default agent"}
                </span>
              </button>
            </div>
          )}

          {meQuery.isError && !isUnprovisioned && (
            <div role="alert" className="mt-4 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-900">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
              <div>
                <p className="font-medium">Unable to inspect profile</p>
                <p className="mt-0.5 text-xs text-red-800">
                  {meQuery.error instanceof Error ? meQuery.error.message : "Backend request failed."}
                </p>
              </div>
            </div>
          )}

          {meQuery.data && (
            <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-200 pt-4 text-sm">
              <div>
                <dt className="text-xs text-slate-500">User ID</dt>
                <dd className="font-mono text-slate-900">{meQuery.data.id}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Role</dt>
                <dd className="font-mono text-slate-900">{meQuery.data.role}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-xs text-slate-500">Email</dt>
                <dd className="font-mono text-slate-900">{meQuery.data.email}</dd>
              </div>
              {meQuery.data.stats && (
                <div className="col-span-2 grid grid-cols-3 gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-center">
                  <div>
                    <div className="font-mono text-base font-semibold text-slate-900">
                      {meQuery.data.stats.agents_count}
                    </div>
                    <div className="text-xs text-slate-600">Agents</div>
                  </div>
                  <div>
                    <div className="font-mono text-base font-semibold text-slate-900">
                      {meQuery.data.stats.workflows_count}
                    </div>
                    <div className="text-xs text-slate-600">Workflows</div>
                  </div>
                  <div>
                    <div className="font-mono text-base font-semibold text-slate-900">
                      {meQuery.data.stats.documents_count}
                    </div>
                    <div className="text-xs text-slate-600">Documents</div>
                  </div>
                </div>
              )}
            </dl>
          )}
        </section>

        {/* System Health & Capabilities */}
        <section className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-2">
          <h2 className="text-base font-semibold text-slate-900">
            Backend Readiness &amp; Workflow Capabilities
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Live checks against <span className="font-mono text-xs">/ping</span>,{" "}
            <span className="font-mono text-xs">/health</span>, and{" "}
            <span className="font-mono text-xs">/workflows/capabilities</span>.
          </p>

          <div className="mt-4 grid gap-4 md:grid-cols-3">
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-medium text-slate-500">Liveness (/ping)</div>
              <div className="mt-1.5">
                {pingQuery.data?.status === "pong" ? (
                  <StatusBadge tone="success" label="pong" />
                ) : pingQuery.isError ? (
                  <StatusBadge tone="failed" label="Unreachable" icon="offline" />
                ) : (
                  <StatusBadge tone="running" label="Checking" icon="spinner" />
                )}
              </div>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-medium text-slate-500">Readiness (/health)</div>
              <div className="mt-1.5">
                {healthQuery.data?.status === "healthy" ? (
                  <StatusBadge
                    tone="success"
                    label={`healthy (${healthQuery.data.environment})`}
                  />
                ) : healthQuery.data?.status === "degraded" || healthQuery.isError ? (
                  <StatusBadge tone="waiting" label="Degraded / Unavailable" />
                ) : (
                  <StatusBadge tone="running" label="Checking" icon="spinner" />
                )}
              </div>
              {healthQuery.data?.database?.details && (
                <p className="mt-1.5 font-mono text-[11px] text-amber-800">
                  {healthQuery.data.database.details}
                </p>
              )}
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-medium text-slate-500">
                Executable Node Types
              </div>
              <div className="mt-1.5 font-mono text-xs text-slate-800">
                {capabilitiesQuery.data
                  ? capabilitiesQuery.data.node_types.join(", ")
                  : capabilitiesQuery.isError
                    ? "Unavailable"
                    : "Loading..."}
              </div>
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
