import json
from typing import Any, Literal
import uuid
from pydantic import BaseModel, Field, field_validator


class TurnAttachmentItem(BaseModel):
    """Compact display and resource metadata for an image or document attached to a chat turn."""

    kind: Literal["image", "document"] = Field(..., description="Attachment kind: 'image' or 'document'")
    id: str = Field(..., min_length=1, description="Unique client or backend resource ID")
    file_name: str = Field(..., min_length=1, description="Display filename")
    mime_type: str | None = Field(default=None, description="Optional MIME content type")
    url: str | None = Field(default=None, description="Viewable or downloadable URL")
    document_id: str | None = Field(default=None, description="Associated Knowledge Document UUID")
    asset_id: str | None = Field(default=None, description="Associated ThreadAsset UUID")
    r2_key: str | None = Field(default=None, description="Cloudflare R2 storage key for refreshing signed URLs")
    scope: str | None = Field(default=None, description="Origin scope hint (e.g. 'thread', 'global', 'uploaded')")

    @field_validator("url")
    @classmethod
    def validate_safe_url(cls, value: str | None) -> str | None:
        """Rejects unsafe URI schemes such as javascript: before storing or rendering links."""
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        allowed_prefixes = ("http://", "https://", "/api/", "data:image/")
        if not cleaned.lower().startswith(allowed_prefixes):
            raise ValueError("Attachment URL must use http(s), /api/, or data:image/ scheme")
        return cleaned


class ChatRequest(BaseModel):
    """Request payload for sending a message to the agent."""

    message: str = Field(..., min_length=1, description="User prompt or message text")
    thread_id: str = Field(
        default_factory=lambda: str(uuid.uuid4()),
        description="Thread ID organizing conversation memory. Provide existing ID to continue conversation.",
    )
    user_id: str = Field(default="root", description="Identifier of the user (defaults to 'root')")
    images: list[str] = Field(
        default_factory=list,
        description="Optional image URLs, presigned URLs, base64 strings, or R2 keys for multimodal vision input",
    )
    document_ids: list[str] = Field(
        default_factory=list,
        description="Optional document IDs (e.g. selected from the global registry) to include in RAG context",
    )
    attachments: list[TurnAttachmentItem] = Field(
        default_factory=list,
        description="Optional metadata describing images/documents attached to this turn for history rendering",
    )
    model: str | None = Field(
        default=None,
        description="Optional model override (e.g. 'DeepSeek-V4.1-Flash-1017' or 'DeepSeek-V4-Pro-0813')",
    )
    use_rag: bool = Field(
        default=False,
        description="Whether to retrieve relevant passages from user documents via hybrid search",
    )
    rag_preset: Literal["balanced", "high_precision", "high_recall"] | None = Field(
        default=None,
        description="RAG precision/recall preset: high_precision, balanced, high_recall",
    )
    retrieval_mode: Literal["hybrid", "lightrag", "multi_query"] | None = Field(
        default=None,
        description="RAG retrieval strategy: hybrid (dense+sparse), lightrag (graph), multi_query (parallel queries)",
    )
    agent_id: str | None = Field(
        default=None,
        description="Optional agent UUID. If omitted, the user's default agent is resolved.",
    )
    tools: list[str] | None = Field(
        default=None,
        description="Optional list of tools to enable for this turn (e.g. 'hybrid_document_search', 'graph_rag_search', 'multi_query_search', 'all_rag_tools', 'calculator')",
    )

    @field_validator("thread_id")
    @classmethod
    def reject_reserved_namespace(cls, value: str) -> str:
        if value.startswith("workflow:"):
            raise ValueError("Reserved workflow checkpoint namespace")
        return value


class MessageToolCallItem(BaseModel):
    """Compact summary of a tool invocation shown on an assistant message."""

    id: str = Field(..., description="Tool call identifier")
    name: str = Field(..., description="Invoked tool name")
    args: dict[str, Any] = Field(default_factory=dict, description="Tool invocation arguments")
    status: Literal["completed", "error"] = Field(
        default="completed",
        description="Execution status derived from matching tool output message",
    )


class ChatMessage(BaseModel):
    """Representation of an individual message in conversation history."""

    role: str = Field(..., description="Role of the sender (human, ai, system)")
    content: str = Field(..., description="Message text content")
    id: str | None = Field(default=None, description="Optional message identifier")
    reasoning: str | None = Field(
        default=None,
        description="Optional reasoning/thinking trace associated with an assistant turn",
    )
    tool_calls: list[MessageToolCallItem] = Field(
        default_factory=list,
        description="Compact tool invocations executed during this assistant turn",
    )
    attachments: list[TurnAttachmentItem] = Field(
        default_factory=list,
        description="Uploaded or selected images/documents attached on this message turn",
    )


class ChatResponse(BaseModel):
    """Response returned from a chat execution turn."""

    thread_id: str = Field(..., description="Thread ID of the conversation")
    user_id: str = Field(..., description="User ID associated with the conversation")
    agent_id: str | None = Field(default=None, description="Agent ID configured for this conversation turn")
    response: str = Field(..., description="Agent response message")
    model: str = Field(..., description="Model version used for generating the response")
    history_length: int = Field(..., description="Total number of messages currently stored in thread state")
    sources: list[dict[str, Any]] | None = Field(
        default=None,
        description="Retrieved document sources when RAG is enabled",
    )
    thread_assets: list[dict[str, Any]] | None = Field(
        default=None,
        description="Uploaded assets (images, documents) associated with this thread with fresh signed URLs",
    )
    tool_calls: list[dict[str, Any]] | None = Field(
        default=None,
        description="List of tool calls executed during this conversation turn",
    )



class ThreadAssetItem(BaseModel):
    """Uploaded asset (image or document) associated with a conversation thread."""

    id: str = Field(..., description="Unique asset UUID")
    thread_id: str = Field(..., description="Associated thread ID")
    asset_type: str = Field(..., description="Type of asset ('image' or 'document')")
    file_name: str = Field(..., description="Original file name")
    mime_type: str = Field(..., description="MIME content type")
    file_size: int = Field(..., description="File size in bytes")
    r2_key: str | None = Field(default=None, description="Cloudflare R2 storage key")
    presigned_url: str | None = Field(default=None, description="Active presigned download/view URL")
    created_at: str | None = Field(default=None, description="Creation timestamp")
    metadata: dict[str, Any] = Field(default_factory=dict, description="Metadata dictionary")


class ThreadContextUpdateRequest(BaseModel):
    """Request payload for persisting selected global/registry documents into a thread's context."""

    selected_document_ids: list[str] = Field(
        default_factory=list,
        description="Ordered list of document UUIDs added to this thread's retrieval context",
    )


class ThreadContextResponse(BaseModel):
    """Response reflecting the persisted document context attached to a thread."""

    thread_id: str = Field(..., description="Thread ID")
    selected_document_ids: list[str] = Field(
        default_factory=list,
        description="Active document UUIDs attached to this thread",
    )


class ThreadAssetUploadResponse(BaseModel):
    """Response returned upon uploading an asset to a thread."""

    id: str = Field(..., description="Unique asset UUID")
    thread_id: str = Field(..., description="Associated thread ID")
    file_name: str = Field(..., description="Original file name")
    asset_type: str = Field(..., description="Detected asset type ('image' or 'document')")
    r2_key: str = Field(..., description="Cloudflare R2 storage key")
    presigned_url: str = Field(..., description="Presigned URL for immediate client viewing/downloading")
    message: str = Field(..., description="Status summary")


class ThreadDetailsResponse(BaseModel):
    """Detailed representation of a conversation thread including its uploaded assets."""

    id: str = Field(..., description="Thread ID")
    user_id: str = Field(..., description="Owner user ID")
    title: str = Field(..., description="Conversation title")
    metadata: dict[str, Any] = Field(default_factory=dict, description="Thread metadata dictionary")
    is_pinned: bool = Field(default=False, description="Whether thread is pinned")
    is_archived: bool = Field(default=False, description="Whether thread is archived")
    selected_document_ids: list[str] = Field(
        default_factory=list,
        description="Document UUIDs explicitly added from the global/user library to this thread",
    )
    assets: list[ThreadAssetItem] = Field(default_factory=list, description="Uploaded images and documents in this thread")


class ThreadHistoryResponse(BaseModel):
    """Response containing persisted short-term memory history for a thread."""

    thread_id: str = Field(..., description="Thread ID")
    total_messages: int = Field(..., description="Total number of messages in memory")
    messages: list[ChatMessage] = Field(..., description="List of messages in chronological order")


class DeleteThreadResponse(BaseModel):
    """Response returned after deleting a thread's memory."""

    thread_id: str = Field(..., description="Thread ID that was deleted")
    deleted: bool = Field(..., description="Whether memory was deleted successfully")
    message: str = Field(..., description="Status description")


class StreamEventType:
    """Standard SSE event type constants."""

    TOKEN = "token"
    REASONING = "reasoning"
    TOOL_CALL_START = "tool_call_start"
    TOOL_CALL_END = "tool_call_end"
    END = "end"
    ERROR = "error"


class StreamEvent(BaseModel):
    """Standardized event envelope for Server-Sent Events (SSE) streaming."""

    event: str = Field(..., description="Event type: token, reasoning, tool_call_start, tool_call_end, end, or error")
    data: dict[str, Any] = Field(..., description="Structured payload dictionary")

    def to_sse(self) -> str:
        """Serializes event to Server-Sent Events wire format."""
        payload = json.dumps(self.data)
        return f"event: {self.event}\ndata: {payload}\n\n"

    @classmethod
    def token(cls, delta: str, node: str = "chat_node") -> "StreamEvent":
        """Factory for text token deltas."""
        return cls(
            event=StreamEventType.TOKEN,
            data={"type": StreamEventType.TOKEN, "delta": delta, "node": node},
        )

    @classmethod
    def reasoning(cls, delta: str, node: str = "chat_node") -> "StreamEvent":
        """Factory for reasoning/thinking token deltas."""
        return cls(
            event=StreamEventType.REASONING,
            data={"type": StreamEventType.REASONING, "delta": delta, "node": node},
        )

    @classmethod
    def tool_call_start(
        cls,
        name: str,
        args: dict[str, Any] | None = None,
        call_id: str | None = None,
        node: str = "chat_node",
    ) -> "StreamEvent":
        """Factory for live tool-call start notifications during agent execution."""
        return cls(
            event=StreamEventType.TOOL_CALL_START,
            data={
                "type": StreamEventType.TOOL_CALL_START,
                "call_id": call_id,
                "name": name,
                "args": args or {},
                "node": node,
            },
        )

    @classmethod
    def tool_call_end(
        cls,
        name: str,
        status: str = "completed",
        preview: str | None = None,
        call_id: str | None = None,
        node: str = "chat_node",
    ) -> "StreamEvent":
        """Factory for live tool-call completion notifications during agent execution."""
        return cls(
            event=StreamEventType.TOOL_CALL_END,
            data={
                "type": StreamEventType.TOOL_CALL_END,
                "call_id": call_id,
                "name": name,
                "status": status,
                "preview": preview,
                "node": node,
            },
        )

    @classmethod
    def end(
        cls,
        thread_id: str,
        user_id: str,
        response: str,
        model: str,
        history_length: int,
        sources: list[dict[str, Any]] | None = None,
        agent_id: str | None = None,
    ) -> "StreamEvent":
        """Factory for final turn completion event."""
        data: dict[str, Any] = {
            "type": StreamEventType.END,
            "thread_id": thread_id,
            "user_id": user_id,
            "response": response,
            "model": model,
            "history_length": history_length,
        }
        if agent_id is not None:
            data["agent_id"] = agent_id
        if sources is not None:
            data["sources"] = sources
        return cls(event=StreamEventType.END, data=data)

    @classmethod
    def error(cls, error: str) -> "StreamEvent":
        """Factory for streaming error event."""
        return cls(
            event=StreamEventType.ERROR,
            data={"type": StreamEventType.ERROR, "error": error},
        )

