/**
 * sse-decoder.ts
 * Incremental Server-Sent Events (SSE) parser and streaming transport for POST /chat/stream.
 *
 * Handles arbitrary chunk boundaries (\r\n or \n), buffered guarded answers emitted on `end`,
 * and backend `event: error` envelopes delivered inside HTTP 200 stream bodies.
 */

import { apiStreamFetch } from "@/lib/api/client";
import type { ChatRequest, MockIdentity } from "@/lib/api/types";

// ---- Constants -----------------------------------------------------------

// Guard against hung upstream LLM responses while giving long thinking runs headroom.
const DEFAULT_STREAM_TIMEOUT_MS = 120_000;

// ---- Types ---------------------------------------------------------------

export interface SseTokenEvent {
  type: "token";
  delta: string;
  node?: string;
}

export interface SseReasoningEvent {
  type: "reasoning";
  delta: string;
  node?: string;
}

export interface SseToolCallStartEvent {
  type: "tool_call_start";
  call_id?: string | null;
  name: string;
  args: Record<string, unknown>;
  node?: string;
}

export interface SseToolCallEndEvent {
  type: "tool_call_end";
  call_id?: string | null;
  name: string;
  status: "completed" | "error" | string;
  preview?: string | null;
  node?: string;
}

export interface SseEndEvent {
  type: "end";
  thread_id: string;
  user_id: string;
  response: string;
  model: string;
  history_length: number;
  agent_id?: string | null;
  sources?: Array<Record<string, unknown>> | null;
}

export interface SseErrorEvent {
  type: "error";
  error: string;
}

export type ParsedSseEvent =
  | SseTokenEvent
  | SseReasoningEvent
  | SseToolCallStartEvent
  | SseToolCallEndEvent
  | SseEndEvent
  | SseErrorEvent;

export interface StreamChatHandlers {
  onToken?: (event: SseTokenEvent) => void;
  onReasoning?: (event: SseReasoningEvent) => void;
  onToolCallStart?: (event: SseToolCallStartEvent) => void;
  onToolCallEnd?: (event: SseToolCallEndEvent) => void;
  onEnd?: (event: SseEndEvent) => void;
}

export class SseStreamError extends Error {
  readonly code: "stream_error" | "malformed_frame" | "incomplete_stream" | "timeout";

  constructor(
    message: string,
    code: SseStreamError["code"],
  ) {
    super(message);
    this.name = "SseStreamError";
    this.code = code;
  }
}

export interface SseFrameParser {
  push: (chunk: string) => ParsedSseEvent[];
  flush: () => ParsedSseEvent[];
}

// ---- Public API ----------------------------------------------------------

/**
 * Builds an incremental SSE parser that buffers incomplete frames across chunks.
 */
export function createSseFrameParser(): SseFrameParser {
  let buffer = "";

  return {
    push(chunk: string): ParsedSseEvent[] {
      if (!chunk) {
        return [];
      }
      buffer += chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      const { frames, remainder } = splitCompleteFrames(buffer);
      buffer = remainder;
      return frames
        .map((frame) => parseSseEventFrame(frame))
        .filter((event): event is ParsedSseEvent => event !== null);
    },

    flush(): ParsedSseEvent[] {
      const trimmed = buffer.trim();
      buffer = "";
      if (!trimmed) {
        return [];
      }
      const parsed = parseSseEventFrame(trimmed);
      return parsed ? [parsed] : [];
    },
  };
}

/**
 * Parses one complete SSE frame block (`event:` / `data:` lines) into a typed event.
 * Throws `SseStreamError` if `data:` JSON is malformed.
 */
export function parseSseEventFrame(frame: string): ParsedSseEvent | null {
  const lines = frame.split("\n");
  let eventName = "";
  const dataLines: string[] = [];

  for (const rawLine of lines) {
    if (!rawLine || rawLine.startsWith(":")) {
      continue;
    }
    if (rawLine.startsWith("event:")) {
      eventName = rawLine.slice("event:".length).trim();
      continue;
    }
    if (rawLine.startsWith("data:")) {
      const value = rawLine.slice("data:".length);
      dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  const rawPayload = dataLines.join("\n");
  const parsed = parseJsonPayload(rawPayload);
  const eventType =
    typeof parsed.type === "string" && parsed.type ? parsed.type : eventName;

  if (eventType === "token") {
    return {
      type: "token",
      delta: typeof parsed.delta === "string" ? parsed.delta : "",
      node: typeof parsed.node === "string" ? parsed.node : undefined,
    };
  }

  if (eventType === "reasoning") {
    return {
      type: "reasoning",
      delta: typeof parsed.delta === "string" ? parsed.delta : "",
      node: typeof parsed.node === "string" ? parsed.node : undefined,
    };
  }

  if (eventType === "tool_call_start") {
    return {
      type: "tool_call_start",
      call_id: typeof parsed.call_id === "string" ? parsed.call_id : null,
      name: typeof parsed.name === "string" ? parsed.name : "tool",
      args:
        parsed.args && typeof parsed.args === "object" && !Array.isArray(parsed.args)
          ? (parsed.args as Record<string, unknown>)
          : {},
      node: typeof parsed.node === "string" ? parsed.node : undefined,
    };
  }

  if (eventType === "tool_call_end") {
    return {
      type: "tool_call_end",
      call_id: typeof parsed.call_id === "string" ? parsed.call_id : null,
      name: typeof parsed.name === "string" ? parsed.name : "tool",
      status: typeof parsed.status === "string" ? parsed.status : "completed",
      preview: typeof parsed.preview === "string" ? parsed.preview : null,
      node: typeof parsed.node === "string" ? parsed.node : undefined,
    };
  }

  if (eventType === "end") {
    return {
      type: "end",
      thread_id: typeof parsed.thread_id === "string" ? parsed.thread_id : "",
      user_id: typeof parsed.user_id === "string" ? parsed.user_id : "",
      response: typeof parsed.response === "string" ? parsed.response : "",
      model: typeof parsed.model === "string" ? parsed.model : "",
      history_length:
        typeof parsed.history_length === "number" ? parsed.history_length : 0,
      agent_id: typeof parsed.agent_id === "string" ? parsed.agent_id : null,
      sources: Array.isArray(parsed.sources)
        ? (parsed.sources as Array<Record<string, unknown>>)
        : null,
    };
  }

  if (eventType === "error") {
    const message =
      typeof parsed.error === "string" && parsed.error.trim()
        ? parsed.error
        : "Streaming execution returned an error event.";
    return {
      type: "error",
      error: message,
    };
  }

  return null;
}

/**
 * Executes `POST /api/v1/chat/stream`, incrementally decodes SSE frames, and resolves
 * with the authoritative `SseEndEvent`. Surfaces HTTP errors, mid-stream `event: error`,
 * timeouts, and truncated streams without `end` as typed errors.
 */
export async function streamChatMessage(
  identity: MockIdentity,
  payload: ChatRequest,
  handlers: StreamChatHandlers = {},
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<SseEndEvent> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timerId =
    timeoutMs > 0
      ? globalThis.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  try {
    const response = await apiStreamFetch("/chat/stream", {
      identity,
      method: "POST",
      json: payload,
      signal: controller.signal,
    });

    if (!response.body) {
      throw new SseStreamError(
        "Streaming response did not expose a readable body.",
        "incomplete_stream",
      );
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    const parser = createSseFrameParser();
    let endEvent: SseEndEvent | null = null;

    const dispatch = (events: ParsedSseEvent[]) => {
      for (const evt of events) {
        if (evt.type === "reasoning") {
          handlers.onReasoning?.(evt);
        } else if (evt.type === "tool_call_start") {
          handlers.onToolCallStart?.(evt);
        } else if (evt.type === "tool_call_end") {
          handlers.onToolCallEnd?.(evt);
        } else if (evt.type === "token") {
          handlers.onToken?.(evt);
        } else if (evt.type === "end") {
          endEvent = evt;
          handlers.onEnd?.(evt);
        } else if (evt.type === "error") {
          throw new SseStreamError(evt.error, "stream_error");
        }
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      const chunkText = decoder.decode(value, { stream: true });
      dispatch(parser.push(chunkText));
    }

    const trailingText = decoder.decode();
    if (trailingText) {
      dispatch(parser.push(trailingText));
    }
    dispatch(parser.flush());

    if (!endEvent) {
      throw new SseStreamError(
        "Chat stream ended before emitting a final completion frame.",
        "incomplete_stream",
      );
    }

    return endEvent;
  } catch (err) {
    if (timedOut) {
      throw new SseStreamError(
        `Chat stream timed out after ${Math.round(timeoutMs / 1000)}s.`,
        "timeout",
      );
    }
    throw err;
  } finally {
    if (timerId !== undefined) {
      globalThis.clearTimeout(timerId);
    }
    options.signal?.removeEventListener("abort", onExternalAbort);
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // Ignore stream cancellation errors during cleanup.
      }
    }
  }
}

// ---- Internal helpers ----------------------------------------------------

function splitCompleteFrames(buffer: string): {
  frames: string[];
  remainder: string;
} {
  const frames: string[] = [];
  let cursor = 0;

  while (true) {
    const boundary = buffer.indexOf("\n\n", cursor);
    if (boundary === -1) {
      break;
    }
    const frame = buffer.slice(cursor, boundary);
    if (frame.trim()) {
      frames.push(frame);
    }
    cursor = boundary + 2;
  }

  return {
    frames,
    remainder: buffer.slice(cursor),
  };
}

function parseJsonPayload(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SseStreamError(
      "Received malformed JSON payload inside SSE frame.",
      "malformed_frame",
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SseStreamError(
      "Expected object payload inside SSE frame.",
      "malformed_frame",
    );
  }

  return parsed as Record<string, unknown>;
}
