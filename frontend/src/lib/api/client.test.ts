import { describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch } from "./client";
import type { MockIdentity } from "./types";

const demoIdentity: MockIdentity = {
  userId: "ui-demo",
  role: "user",
  email: "ui-demo@baseagent.local",
};

describe("apiFetch", () => {
  it("injects mock identity headers and parses JSON success", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ status: "pong" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const res = await apiFetch<{ status: string }>("/ping", {
      identity: demoIdentity,
      baseUrl: "http://localhost:8000/api/v1",
    });

    expect(res.status).toBe("pong");
    const [, init] = fetchSpy.mock.calls[0];
    const headers = init?.headers as Headers;
    expect(headers.get("X-User-ID")).toBe("ui-demo");
    expect(headers.get("X-User-Role")).toBe("user");
    expect(headers.get("X-User-Email")).toBe("ui-demo@baseagent.local");
  });

  it("does not force Content-Type on FormData uploads", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const formData = new FormData();
    formData.append("file", new Blob(["hello"], { type: "text/plain" }), "notes.txt");

    await apiFetch("/documents/upload", {
      identity: demoIdentity,
      method: "POST",
      body: formData,
      baseUrl: "http://localhost:8000/api/v1",
    });

    const [, init] = fetchSpy.mock.calls[0];
    const headers = init?.headers as Headers;
    expect(headers.has("Content-Type")).toBe(false);
  });

  it("normalizes 422 validation error arrays and string details", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          detail: [{ loc: ["body", "name"], msg: "Field required", type: "missing" }],
        }),
        { status: 422, headers: { "content-type": "application/json" } },
      ),
    );

    await expect(
      apiFetch("/agents", {
        identity: demoIdentity,
        method: "POST",
        json: {},
        baseUrl: "http://localhost:8000/api/v1",
      }),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 422,
      kind: "validation",
      message: "body.name: Field required",
      validationErrors: [{ loc: ["body", "name"], msg: "Field required", type: "missing" }],
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: "Database initializing" }), {
        status: 503,
        headers: { "content-type": "application/json" },
      }),
    );

    let captured: ApiError | null = null;
    try {
      await apiFetch("/agents", {
        identity: demoIdentity,
        baseUrl: "http://localhost:8000/api/v1",
      });
    } catch (err) {
      captured = err as ApiError;
    }

    expect(captured).toBeInstanceOf(ApiError);
    expect(captured?.status).toBe(503);
    expect(captured?.kind).toBe("degraded");
    expect(captured?.isServiceOutage).toBe(true);
    expect(captured?.message).toBe("Database initializing");
  });

  it("normalizes network failures into status 0 outage errors", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(
      apiFetch("/agents", {
        identity: demoIdentity,
        baseUrl: "http://localhost:8000/api/v1",
      }),
    ).rejects.toMatchObject({
      status: 0,
      kind: "network",
      isServiceOutage: true,
    });
  });
});
