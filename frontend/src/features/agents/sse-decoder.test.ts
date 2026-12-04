/**
 * sse-decoder.test.ts
 * Unit tests for incremental SSE frame parsing, buffered `end` reconciliation, and error handling.
 */

import { describe, expect, it, vi } from "vitest";

import type { MockIdentity } from "@/lib/api/types";

import {
  createSseFrameParser,
  SseStreamError,
  streamChatMessage,
} from "./sse-decoder";

const TEST_IDENTITY: MockIdentity = {
  userId: "ui-demo",
  role: "user",
  email: "ui-demo@baseagent.local",
};

function createChunkedStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe("sse-decoder", () => {
  it("parses frames split across arbitrary chunk boundaries and CRLF newlines", () => {
    const parser = createSseFrameParser();

    expect(parser.push('event: reasoning\r\ndata: {"type":"reasoning","del')).toEqual([]);

    const first = parser.push(
      'ta":"Thinking..."}\r\n\r\nevent: token\r\ndata: {"type":"token","delta":"Hello"}\r\n',
    );
    expect(first).toEqual([{ type: "reasoning", delta: "Thinking...", node: undefined }]);

    const second = parser.push('\r\nevent: end\r\ndata: {"type":"end","thread_id":"t1","user_id":"ui-demo","response":"Hello","model":"deepseek-flash","history_length":2}\r\n\r\n');
    expect(second).toHaveLength(2);
    expect(second[0]).toEqual({ type: "token", delta: "Hello", node: undefined });
    expect(second[1]).toMatchObject({
      type: "end",
      thread_id: "t1",
      response: "Hello",
      history_length: 2,
    });
  });

  it("handles buffered guarded responses emitted on `end` without token deltas", async () => {
    const stream = createChunkedStream([
      'event: end\ndata: {"type":"end","thread_id":"t-buf","user_id":"ui-demo","response":"Guarded JSON response","model":"deepseek-flash","history_length":2}\n\n',
    ]);

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );

    const tokenDeltas: string[] = [];
    let endResponse = "";

    const result = await streamChatMessage(
      TEST_IDENTITY,
      { thread_id: "t-buf", user_id: "ui-demo", message: "hello", use_rag: false },
      {
        onToken: (evt) => tokenDeltas.push(evt.delta),
        onEnd: (evt) => {
          endResponse = evt.response;
        },
      },
    );

    expect(tokenDeltas).toEqual([]);
    expect(endResponse).toBe("Guarded JSON response");
    expect(result.response).toBe("Guarded JSON response");
  });

  it("surfaces `event: error` frames inside an HTTP 200 stream", async () => {
    const stream = createChunkedStream([
      'event: token\ndata: {"type":"token","delta":"Partial "}\n\n',
      'event: error\ndata: {"type":"error","error":"Provider timeout"}\n\n',
    ]);

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );

    await expect(
      streamChatMessage(TEST_IDENTITY, {
        thread_id: "t-err",
        user_id: "ui-demo",
        message: "hello",
        use_rag: false,
      }),
    ).rejects.toThrowError(SseStreamError);
  });

  it("rejects streams that close before emitting an `end` frame", async () => {
    const stream = createChunkedStream([
      'event: token\ndata: {"type":"token","delta":"Cut off"}\n\n',
    ]);

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );

    await expect(
      streamChatMessage(TEST_IDENTITY, {
        thread_id: "t-eof",
        user_id: "ui-demo",
        message: "hello",
        use_rag: false,
      }),
    ).rejects.toMatchObject({
      name: "SseStreamError",
      code: "incomplete_stream",
    });
  });

  it("dispatches live `tool_call_start` and `tool_call_end` frames before tokens", async () => {
    const stream = createChunkedStream([
      'event: tool_call_start\ndata: {"type":"tool_call_start","call_id":"tc-1","name":"hybrid_document_search","args":{"query":"linear algebra"}}\n\n',
      'event: tool_call_end\ndata: {"type":"tool_call_end","call_id":"tc-1","name":"hybrid_document_search","status":"completed","preview":"Found 5 chunks"}\n\n',
      'event: token\ndata: {"type":"token","delta":"Summary ready."}\n\n',
      'event: end\ndata: {"type":"end","thread_id":"t-tools","user_id":"ui-demo","response":"Summary ready.","model":"deepseek-flash","history_length":2}\n\n',
    ]);

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );

    const events: string[] = [];
    const result = await streamChatMessage(
      TEST_IDENTITY,
      { thread_id: "t-tools", user_id: "ui-demo", message: "explore", use_rag: true },
      {
        onToolCallStart: (evt) => events.push(`start:${evt.name}`),
        onToolCallEnd: (evt) => events.push(`end:${evt.name}:${evt.status}`),
        onToken: (evt) => events.push(`token:${evt.delta}`),
      },
    );

    expect(events).toEqual([
      "start:hybrid_document_search",
      "end:hybrid_document_search:completed",
      "token:Summary ready.",
    ]);
    expect(result.response).toBe("Summary ready.");
  });
});
