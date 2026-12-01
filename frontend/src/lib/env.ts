export type MockUserRole = "user" | "admin" | "root";

const DEFAULT_API_BASE_URL = "http://localhost:8000/api/v1";
const DEFAULT_USER_ID = "ui-demo";
const DEFAULT_USER_ROLE: MockUserRole = "user";

function normalizeBaseUrl(raw: string | undefined): string {
  const candidate = (raw || DEFAULT_API_BASE_URL).trim().replace(/\/+$/, "");
  if (!candidate) {
    return DEFAULT_API_BASE_URL;
  }
  return candidate;
}

function normalizeDefaultRole(raw: string | undefined): MockUserRole {
  const value = (raw || DEFAULT_USER_ROLE).trim().toLowerCase();
  if (value === "admin" || value === "root") {
    return value;
  }
  return "user";
}

export const env = {
  apiBaseUrl: normalizeBaseUrl(process.env.NEXT_PUBLIC_API_BASE_URL),
  defaultUserId: (process.env.NEXT_PUBLIC_DEFAULT_USER_ID || DEFAULT_USER_ID).trim() || DEFAULT_USER_ID,
  defaultUserRole: normalizeDefaultRole(process.env.NEXT_PUBLIC_DEFAULT_USER_ROLE),
} as const;
