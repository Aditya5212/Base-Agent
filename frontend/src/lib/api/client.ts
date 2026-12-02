import { env } from "@/lib/env";
import type { MockIdentity, ValidationIssue } from "./types";

export type ApiErrorKind =
  | "network"
  | "degraded"
  | "rate_limit"
  | "validation"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "server"
  | "unknown";

export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;
  readonly validationErrors: ValidationIssue[];
  readonly payload: unknown;

  constructor(params: {
    message: string;
    status: number;
    kind: ApiErrorKind;
    validationErrors?: ValidationIssue[];
    payload?: unknown;
  }) {
    super(params.message);
    this.name = "ApiError";
    this.status = params.status;
    this.kind = params.kind;
    this.validationErrors = params.validationErrors ?? [];
    this.payload = params.payload;
  }

  get isServiceOutage(): boolean {
    return this.status === 0 || this.status === 503 || this.status >= 500;
  }
}

function classifyStatus(status: number): ApiErrorKind {
  if (status === 0) return "network";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 422) return "validation";
  if (status === 429) return "rate_limit";
  if (status === 503) return "degraded";
  if (status >= 500) return "server";
  return "unknown";
}

function parseFastApiErrors(
  status: number,
  payload: unknown,
  fallbackText: string,
): { message: string; validationErrors: ValidationIssue[] } {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    const detail = record.detail;

    if (typeof detail === "string" && detail.trim()) {
      return { message: detail.trim(), validationErrors: [] };
    }

    if (Array.isArray(detail)) {
      const issues: ValidationIssue[] = detail
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item) => ({
          loc: Array.isArray(item.loc)
            ? item.loc.filter((part): part is string | number => typeof part === "string" || typeof part === "number")
            : [],
          msg: typeof item.msg === "string" ? item.msg : "Validation error",
          type: typeof item.type === "string" ? item.type : undefined,
        }));
      const summary =
        issues.length > 0
          ? issues
              .map((issue) => (issue.loc.length > 0 ? `${issue.loc.join(".")}: ${issue.msg}` : issue.msg))
              .join("; ")
          : `Request validation failed (${status})`;
      return { message: summary, validationErrors: issues };
    }

    if (record.status === "degraded") {
      const db = record.database as Record<string, unknown> | undefined;
      const details = typeof db?.details === "string" && db.details ? `: ${db.details}` : "";
      return {
        message: `Backend service is initializing or degraded (503)${details}`,
        validationErrors: [],
      };
    }
  }

  return {
    message: fallbackText || `Request failed with HTTP ${status}`,
    validationErrors: [],
  };
}

export function buildIdentityHeaders(identity: MockIdentity): Record<string, string> {
  const headers: Record<string, string> = {
    "X-User-ID": identity.userId,
    "X-User-Role": identity.role,
  };
  if (identity.email) {
    headers["X-User-Email"] = identity.email;
  }
  return headers;
}

export interface ApiFetchOptions extends Omit<RequestInit, "body"> {
  identity: MockIdentity;
  json?: unknown;
  body?: BodyInit | null;
  baseUrl?: string;
  query?: Record<string, string | number | boolean | undefined | null>;
}

export function buildApiUrl(
  path: string,
  query?: Record<string, string | number | boolean | undefined | null>,
  baseUrl: string = env.apiBaseUrl,
): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(`${baseUrl}${normalizedPath}`, typeof window !== "undefined" ? window.location.origin : "http://localhost");
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url.toString();
}

function buildPreparedRequest(path: string, options: ApiFetchOptions): {
  url: string;
  init: RequestInit;
} {
  const { identity, json, body, baseUrl, query, headers: customHeaders, ...init } = options;
  const url = buildApiUrl(path, query, baseUrl);
  const headers = new Headers(customHeaders);

  for (const [k, v] of Object.entries(buildIdentityHeaders(identity))) {
    if (!headers.has(k)) {
      headers.set(k, v);
    }
  }

  let resolvedBody: BodyInit | null | undefined = body;
  if (json !== undefined) {
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    resolvedBody = JSON.stringify(json);
  }
  // Never override Content-Type for FormData so the browser supplies the multipart boundary.
  if (typeof FormData !== "undefined" && resolvedBody instanceof FormData) {
    headers.delete("Content-Type");
  }

  return {
    url,
    init: {
      ...init,
      headers,
      body: resolvedBody,
    },
  };
}

async function readResponsePayload(response: Response): Promise<{
  payload: unknown;
  fallbackText: string;
}> {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  let payload: unknown = null;
  let fallbackText = response.statusText || "";

  if (contentType.includes("application/json")) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  } else {
    try {
      const text = await response.text();
      if (text) {
        fallbackText = text;
        payload = text;
      }
    } catch {
      payload = null;
    }
  }

  return { payload, fallbackText };
}

async function performFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    const errMessage = err instanceof Error ? err.message : "Network connection failed";
    throw new ApiError({
      message: `API unreachable: ${errMessage}`,
      status: 0,
      kind: "network",
      payload: err,
    });
  }
}

async function throwIfErrorResponse(response: Response): Promise<void> {
  if (response.ok) {
    return;
  }
  const { payload, fallbackText } = await readResponsePayload(response);
  const parsed = parseFastApiErrors(response.status, payload, fallbackText);
  throw new ApiError({
    message: parsed.message,
    status: response.status,
    kind: classifyStatus(response.status),
    validationErrors: parsed.validationErrors,
    payload,
  });
}

export async function apiStreamFetch(path: string, options: ApiFetchOptions): Promise<Response> {
  const headers = new Headers(options.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "text/event-stream");
  }
  const { url, init } = buildPreparedRequest(path, {
    ...options,
    headers,
  });

  const response = await performFetch(url, init);
  await throwIfErrorResponse(response);
  return response;
}

export async function apiBlobFetch(
  path: string,
  options: ApiFetchOptions,
): Promise<{ blob: Blob; filename: string | null; contentType: string }> {
  const { url, init } = buildPreparedRequest(path, options);
  const response = await performFetch(url, init);
  await throwIfErrorResponse(response);

  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") ?? "";
  const match = disposition.match(/filename="?([^"]+)"?/i);
  return {
    blob,
    filename: match ? match[1] : null,
    contentType: response.headers.get("content-type") ?? "application/octet-stream",
  };
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions): Promise<T> {
  const { url, init } = buildPreparedRequest(path, options);
  const response = await performFetch(url, init);

  if (response.status === 204) {
    return undefined as T;
  }

  const { payload, fallbackText } = await readResponsePayload(response);

  if (!response.ok) {
    const parsed = parseFastApiErrors(response.status, payload, fallbackText);
    throw new ApiError({
      message: parsed.message,
      status: response.status,
      kind: classifyStatus(response.status),
      validationErrors: parsed.validationErrors,
      payload,
    });
  }

  return payload as T;
}
