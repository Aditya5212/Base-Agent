"""Chat endpoints with persistent PostgreSQL short-term memory, multimodal image support, and thread assets."""

import logging
from typing import Any, Literal
import uuid
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import StreamingResponse
from langchain_core.messages import BaseMessage
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import UserContext, get_current_user
from app.core.rate_limit import limiter
from app.core.database import get_db
from app.schemas.chat import (
    ChatMessage,
    ChatRequest,
    ChatResponse,
    DeleteThreadResponse,
    MessageToolCallItem,
    StreamEvent,
    ThreadAssetItem,
    ThreadAssetUploadResponse,
    ThreadContextResponse,
    ThreadContextUpdateRequest,
    ThreadDetailsResponse,
    ThreadHistoryResponse,
    TurnAttachmentItem,
)
from app.schemas.agent import ToolSpec
from app.services.agent import execute_agent, stream_agent_events
from app.services.agent_service import resolve_agent_for_chat
from app.services.memory import delete_thread_memory, get_thread_messages
from app.services.r2_storage import r2_storage_service
from app.services.thread_service import (
    add_thread_asset,
    delete_thread_cascade,
    get_or_create_thread,
    get_thread_assets_with_signed_urls,
    get_user_assets_with_signed_urls,
    update_thread_selected_documents,
    verify_thread_ownership,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/chat", tags=["Chat & Memory"])

# Maximum allowed thread-asset upload size: 10 MB
MAX_ASSET_SIZE_BYTES = 10 * 1024 * 1024


def _extract_message_text(msg: BaseMessage) -> str:
    """Extracts readable plain text from either string or multimodal list message content."""
    raw_content = getattr(msg, "content", "")
    if isinstance(raw_content, list):
        parts = [
            str(item.get("text", ""))
            for item in raw_content
            if isinstance(item, dict) and item.get("type") == "text" and item.get("text")
        ]
        if parts:
            return "\n".join(parts)
    text_prop = getattr(msg, "text", None)
    if isinstance(text_prop, str) and text_prop:
        return text_prop
    return str(raw_content)


def _extract_turn_attachments(msg: BaseMessage) -> list[TurnAttachmentItem]:
    """Extracts persisted per-turn attachment metadata or multimodal image URLs."""
    extra = getattr(msg, "additional_kwargs", None) or {}
    raw_attachments = extra.get("turn_attachments")
    items: list[TurnAttachmentItem] = []

    if isinstance(raw_attachments, list):
        for entry in raw_attachments:
            if not isinstance(entry, dict):
                continue
            try:
                items.append(TurnAttachmentItem.model_validate(entry))
            except Exception:
                continue

    if items:
        return items

    raw_content = getattr(msg, "content", None)
    if isinstance(raw_content, list):
        for idx, block in enumerate(raw_content, 1):
            if not isinstance(block, dict) or block.get("type") != "image_url":
                continue
            url = (block.get("image_url") or {}).get("url")
            if isinstance(url, str) and url:
                file_name = "Attached image" if url.startswith("data:") else (url.split("?")[0].rsplit("/", 1)[-1] or f"image-{idx}")
                items.append(
                    TurnAttachmentItem(
                        kind="image",
                        id=f"img-{idx}",
                        file_name=file_name,
                        url=url,
                        scope="turn",
                    )
                )
    return items


def _extract_reasoning_text(msg: BaseMessage) -> str | None:
    """Extracts persisted reasoning content when stored in additional_kwargs."""
    extra = getattr(msg, "additional_kwargs", None) or {}
    reasoning = extra.get("reasoning_content") or extra.get("reasoning")
    if isinstance(reasoning, str) and reasoning.strip():
        return reasoning
    return None


def _extract_message_tool_calls(msg: BaseMessage) -> list[MessageToolCallItem]:
    """Extracts compact tool invocation names and arguments from an AIMessage."""
    raw_calls = getattr(msg, "tool_calls", None) or []
    items: list[MessageToolCallItem] = []
    for idx, tc in enumerate(raw_calls, 1):
        if not isinstance(tc, dict):
            continue
        name = str(tc.get("name") or "").strip()
        if not name:
            continue
        call_id = str(tc.get("id") or f"call-{idx}")
        raw_args = tc.get("args")
        args = dict(raw_args) if isinstance(raw_args, dict) else {}
        items.append(MessageToolCallItem(id=call_id, name=name, args=args, status="completed"))
    return items


def _map_message_to_schema(msg: BaseMessage) -> ChatMessage:
    """Maps a LangChain BaseMessage to ChatMessage response model."""
    role = getattr(msg, "type", "unknown")
    if role == "human":
        display_role = "human"
    elif role == "ai":
        display_role = "ai"
    elif role == "system":
        display_role = "system"
    else:
        display_role = role

    return ChatMessage(
        role=display_role,
        content=_extract_message_text(msg),
        id=getattr(msg, "id", None),
        reasoning=_extract_reasoning_text(msg) if display_role == "ai" else None,
        tool_calls=_extract_message_tool_calls(msg) if display_role == "ai" else [],
        attachments=_extract_turn_attachments(msg),
    )


async def _hydrate_chat_message(msg: BaseMessage) -> ChatMessage:
    """Maps a LangChain BaseMessage to ChatMessage and refreshes signed attachment URLs."""
    mapped = _map_message_to_schema(msg)
    for item in mapped.attachments:
        if item.kind == "document" and item.document_id and not item.url:
            item.url = f"/api/v1/documents/{item.document_id}/download?inline=true"
        elif item.r2_key:
            try:
                item.url = await r2_storage_service.generate_presigned_url(item.r2_key)
            except Exception:
                item.url = item.url or r2_storage_service.get_public_url(item.r2_key)
    return mapped


async def _hydrate_history_messages(raw_messages: list[BaseMessage]) -> list[ChatMessage]:
    """Hydrates persisted messages and folds intermediate tool-call loops into unified AI turns.

    Matches streaming UX: one Assistant message carries its compact `tool_calls` badges and
    reasoning trace without exposing raw full tool output payloads unless standalone legacy tool
    messages exist without a parent AI `tool_calls` record.
    """
    result: list[ChatMessage] = []
    pending_ai: ChatMessage | None = None
    pending_tool_index: dict[str, MessageToolCallItem] = {}

    def _flush_pending_ai() -> None:
        nonlocal pending_ai, pending_tool_index
        if pending_ai is not None:
            result.append(pending_ai)
            pending_ai = None
            pending_tool_index = {}

    for raw in raw_messages:
        hydrated = await _hydrate_chat_message(raw)
        if hydrated.role == "ai":
            if pending_ai is None:
                pending_ai = hydrated
            else:
                if hydrated.content.strip():
                    pending_ai.content = (
                        f"{pending_ai.content.rstrip()}\n\n{hydrated.content}"
                        if pending_ai.content.strip()
                        else hydrated.content
                    )
                if hydrated.reasoning:
                    pending_ai.reasoning = (
                        f"{pending_ai.reasoning}\n{hydrated.reasoning}"
                        if pending_ai.reasoning
                        else hydrated.reasoning
                    )
                if hydrated.tool_calls:
                    pending_ai.tool_calls.extend(hydrated.tool_calls)
                if hydrated.id:
                    pending_ai.id = hydrated.id

            pending_tool_index = {tc.id: tc for tc in pending_ai.tool_calls}
            # Final AI message in a turn has no new tool calls -> flush unified turn
            if not hydrated.tool_calls:
                _flush_pending_ai()
            continue

        if hydrated.role == "tool":
            call_id = str(getattr(raw, "tool_call_id", "") or "")
            raw_status = str(getattr(raw, "status", "") or "").lower()
            if pending_ai is not None and call_id and call_id in pending_tool_index:
                if raw_status == "error":
                    pending_tool_index[call_id].status = "error"
                continue
            if pending_ai is not None and pending_ai.tool_calls:
                # Consume positional tool result when checkpoint stored tool_calls without matching ID
                continue
            _flush_pending_ai()
            result.append(hydrated)
            continue

        _flush_pending_ai()
        result.append(hydrated)

    _flush_pending_ai()
    return result


def _prepare_turn_agent_config(agent_config: Any, chat_request: ChatRequest) -> Any:
    """Clones *agent_config* and applies per-turn tool selections without silently
    attaching RAG tools when `use_rag` is disabled.
    """
    resolved = agent_config.model_copy(deep=True)
    if chat_request.tools is not None:
        existing_tool_ids = {t.tool_id for t in resolved.tools}
        for tool_name in chat_request.tools:
            if tool_name not in existing_tool_ids:
                resolved.tools.append(ToolSpec(tool_id=tool_name, enabled=True))
            else:
                for t in resolved.tools:
                    if t.tool_id == tool_name:
                        t.enabled = True
    elif chat_request.use_rag and not any(t.enabled for t in resolved.tools):
        resolved.tools.append(ToolSpec(tool_id="hybrid_document_search", enabled=True))
    return resolved


@router.post(
    "",
    response_model=ChatResponse,
    status_code=status.HTTP_200_OK,
    summary="Send a message to the agent",
    description="Invokes the agent with persistent conversation memory, multimodal images, and thread assets context.",
)
@limiter.limit("30/minute")
async def chat(
    request: Request,
    chat_request: ChatRequest,
    current_user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ChatResponse:
    """Executes a conversation turn and returns the agent response with updated thread context."""
    # Enforce authenticated tenant isolation (admin can override user_id if explicitly specified)
    effective_user_id = chat_request.user_id if (current_user.is_admin and chat_request.user_id != "root") else current_user.user_id
    try:
        # Ensure thread entity exists in PostgreSQL and user has access
        await get_or_create_thread(
            db,
            thread_id=chat_request.thread_id,
            user_id=effective_user_id,
            is_admin=current_user.is_admin,
        )

        # Resolve target agent and configuration (falls back to user's default agent if omitted)
        agent, agent_config = await resolve_agent_for_chat(
            db,
            user_id=effective_user_id,
            agent_id=chat_request.agent_id,
            is_admin=current_user.is_admin,
        )

        # Attach/enable requested tools (only auto-attach RAG search when use_rag=True)
        agent_config = _prepare_turn_agent_config(agent_config, chat_request)

        result, resolved_model = await execute_agent(
            message=chat_request.message,
            thread_id=chat_request.thread_id,
            user_id=effective_user_id,
            images=chat_request.images,
            document_ids=chat_request.document_ids,
            attachments=chat_request.attachments,
            model=chat_request.model,
            use_rag=chat_request.use_rag,
            rag_preset=chat_request.rag_preset,
            retrieval_mode=chat_request.retrieval_mode,
            agent_id=str(agent.id),
            agent_config=agent_config,
        )

        messages = result.get("messages", [])
        if not messages:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Agent execution produced no response messages.",
            )

        last_message = messages[-1]
        response_text = getattr(last_message, "text", None) or str(last_message.content)

        # Extract executed tool calls from message history
        executed_tool_calls: list[dict[str, Any]] = []
        for msg in messages:
            if hasattr(msg, "tool_calls") and msg.tool_calls:
                for tc in msg.tool_calls:
                    executed_tool_calls.append(
                        {
                            "id": tc.get("id"),
                            "name": tc.get("name"),
                            "args": tc.get("args"),
                        }
                    )

        return ChatResponse(
            thread_id=chat_request.thread_id,
            user_id=effective_user_id,
            agent_id=str(agent.id),
            response=response_text,
            model=resolved_model,
            history_length=len(messages),
            sources=result.get("rag_sources"),
            thread_assets=result.get("thread_assets"),
            tool_calls=executed_tool_calls if executed_tool_calls else None,
        )
    except HTTPException:
        raise
    except ValueError as val_err:
        logger.warning("Invalid chat request parameters for thread_id=%s: %s", chat_request.thread_id, val_err)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(val_err),
        )
    except Exception as exc:
        logger.error("Chat turn failed for thread_id=%s: %s", chat_request.thread_id, exc, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Chat execution failed. Please try again.",
        )


@router.post(
    "/stream",
    summary="Stream agent response via Server-Sent Events (SSE)",
    description=(
        "Streams real-time token and reasoning updates from LangGraph event streaming (v3) "
        "with persistent PostgreSQL short-term memory, multimodal image support, and thread assets."
    ),
)
@limiter.limit("20/minute")
async def chat_stream(
    request: Request,
    chat_request: ChatRequest,
    current_user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Streams conversation turn tokens and completion metadata using Server-Sent Events (SSE)."""
    # Enforce authenticated tenant isolation
    effective_user_id = chat_request.user_id if (current_user.is_admin and chat_request.user_id != "root") else current_user.user_id
    # Ensure thread entity exists in PostgreSQL before streaming begins
    await get_or_create_thread(
        db,
        thread_id=chat_request.thread_id,
        user_id=effective_user_id,
        is_admin=current_user.is_admin,
    )

    # Resolve target agent and configuration (falls back to user's default agent if omitted)
    agent, agent_config = await resolve_agent_for_chat(
        db,
        user_id=effective_user_id,
        agent_id=chat_request.agent_id,
        is_admin=current_user.is_admin,
    )

    # Attach/enable requested tools (only auto-attach RAG search when use_rag=True)
    agent_config = _prepare_turn_agent_config(agent_config, chat_request)

    async def sse_event_generator():
        try:
            async for event in stream_agent_events(
                message=chat_request.message,
                thread_id=chat_request.thread_id,
                user_id=effective_user_id,
                images=chat_request.images,
                document_ids=chat_request.document_ids,
                attachments=chat_request.attachments,
                model=chat_request.model,
                use_rag=chat_request.use_rag,
                rag_preset=chat_request.rag_preset,
                retrieval_mode=chat_request.retrieval_mode,
                agent_id=str(agent.id),
                agent_config=agent_config,
            ):
                yield event.to_sse()
        except Exception as exc:
            logger.error(
                "Streaming endpoint error for thread_id=%s: %s",
                chat_request.thread_id,
                exc,
                exc_info=True,
            )
            yield StreamEvent.error(error=f"Streaming execution failed: {exc}").to_sse()

    return StreamingResponse(
        sse_event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post(
    "/{thread_id}/assets",
    response_model=ThreadAssetUploadResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Upload an image or document to a conversation thread",
    description="Uploads an asset to Cloudflare R2, associates it with the conversation thread, and returns a signed URL.",
)
@limiter.limit("20/minute")
async def upload_thread_asset(
    request: Request,
    thread_id: str,
    file: UploadFile = File(..., description="Image or document attachment"),
    user_id: str = Form(default="root", description="User ID associated with the thread"),
    current_user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ThreadAssetUploadResponse:
    """Uploads an image or document asset scoped directly to a conversation session."""
    effective_user_id = user_id if (current_user.is_admin and user_id != "root") else current_user.user_id
    # Verify thread ownership
    await verify_thread_ownership(
        db,
        thread_id=thread_id,
        user_id=effective_user_id,
        is_admin=current_user.is_admin,
        allow_missing=True,
        check_deleting=True,
    )
    # Stream the upload in chunks and enforce size limit before sending to R2,
    # avoiding reading an arbitrarily large file into memory all at once.
    chunks: list[bytes] = []
    total_read = 0
    chunk_size = 64 * 1024  # 64 KB read window

    while True:
        chunk = await file.read(chunk_size)
        if not chunk:
            break
        total_read += len(chunk)
        if total_read > MAX_ASSET_SIZE_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Asset exceeds maximum allowed size of {MAX_ASSET_SIZE_BYTES // (1024 * 1024)} MB.",
            )
        chunks.append(chunk)

    contents = b"".join(chunks)
    if not contents:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file is empty.")

    file_name = file.filename or "attachment"
    content_type = file.content_type or "application/octet-stream"
    asset_id = uuid.uuid4()
    r2_key = f"threads/{thread_id}/{asset_id}_{file_name}"

    try:
        await r2_storage_service.upload_file(
            file_data=contents,
            file_key=r2_key,
            content_type=content_type,
        )
    except Exception as exc:
        logger.error("Failed to upload thread asset to R2: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Storage upload failed. Please try again.",
        )

    try:
        asset = await add_thread_asset(
            db=db,
            thread_id=thread_id,
            user_id=effective_user_id,
            file_name=file_name,
            r2_key=r2_key,
            mime_type=content_type,
            file_size=len(contents),
        )
    except Exception as exc:
        logger.error("Failed to add thread asset to database after R2 upload: %s", exc)
        try:
            await r2_storage_service.delete_file(r2_key)
        except Exception as r2_cleanup_exc:
            logger.warning("Failed to clean up orphaned R2 asset '%s': %s", r2_key, r2_cleanup_exc)
        if isinstance(exc, HTTPException):
            raise
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to register thread asset in database.",
        )

    presigned_url = await r2_storage_service.generate_presigned_url(r2_key)

    return ThreadAssetUploadResponse(
        id=str(asset.id),
        thread_id=thread_id,
        file_name=file_name,
        asset_type=asset.asset_type,
        r2_key=r2_key,
        presigned_url=presigned_url,
        message=f"Asset '{file_name}' uploaded and bound to thread {thread_id}.",
    )


@router.get(
    "/assets",
    response_model=list[ThreadAssetItem],
    summary="List uploaded media and assets across all user threads",
    description="Retrieves uploaded images/assets owned by the authenticated user across conversations for global selection.",
)
async def list_user_assets(
    asset_type: Literal["image", "document"] | None = Query(
        default=None,
        description="Optional filter ('image' or 'document')",
    ),
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    current_user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ThreadAssetItem]:
    """Returns uploaded assets owned by the authenticated user across all threads."""
    raw_assets = await get_user_assets_with_signed_urls(
        user_id=current_user.user_id,
        asset_type=asset_type,
        limit=limit,
        offset=offset,
        db=db,
    )
    return [ThreadAssetItem(**a) for a in raw_assets]


@router.get(
    "/{thread_id}/assets",
    response_model=list[ThreadAssetItem],
    summary="List uploaded assets for a conversation thread",
    description="Retrieves all uploaded images and documents attached to this thread with active presigned URLs.",
)
async def list_thread_assets(
    thread_id: str,
    current_user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ThreadAssetItem]:
    """Returns all assets attached to the specified thread with active presigned URLs."""
    await verify_thread_ownership(
        db,
        thread_id=thread_id,
        user_id=current_user.user_id,
        is_admin=current_user.is_admin,
        allow_missing=True,
        check_deleting=True,
    )
    raw_assets = await get_thread_assets_with_signed_urls(thread_id, db=db)
    return [ThreadAssetItem(**a) for a in raw_assets]


@router.put(
    "/{thread_id}/context",
    response_model=ThreadContextResponse,
    summary="Update documents selected into a thread's context",
    description="Persists selected global/library document IDs attached to the conversation thread.",
)
async def update_thread_context(
    thread_id: str,
    payload: ThreadContextUpdateRequest,
    current_user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ThreadContextResponse:
    """Persists the list of global/registry document UUIDs selected into this thread's context."""
    await verify_thread_ownership(
        db,
        thread_id=thread_id,
        user_id=current_user.user_id,
        is_admin=current_user.is_admin,
        allow_missing=True,
        check_deleting=True,
    )
    updated_ids = await update_thread_selected_documents(
        db,
        thread_id=thread_id,
        user_id=current_user.user_id,
        selected_document_ids=payload.selected_document_ids,
        is_admin=current_user.is_admin,
    )
    return ThreadContextResponse(
        thread_id=thread_id,
        selected_document_ids=updated_ids,
    )


@router.get(
    "/{thread_id}/details",
    response_model=ThreadDetailsResponse,
    summary="Get conversation thread details and metadata",
    description="Returns thread metadata, title, selected context documents, and active uploaded assets.",
)
async def get_thread_details(
    thread_id: str,
    user_id: str = "root",
    current_user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ThreadDetailsResponse:
    """Returns thread metadata, ownership, and current assets."""
    effective_user_id = user_id if (current_user.is_admin and user_id != "root") else current_user.user_id
    thread = await get_or_create_thread(
        db,
        thread_id=thread_id,
        user_id=effective_user_id,
        is_admin=current_user.is_admin,
    )
    raw_assets = await get_thread_assets_with_signed_urls(thread_id, db=db)
    asset_items = [ThreadAssetItem(**a) for a in raw_assets]
    metadata = thread.metadata_json or {}
    raw_selected = metadata.get("selected_document_ids") if isinstance(metadata, dict) else []
    selected_document_ids = [str(item) for item in raw_selected] if isinstance(raw_selected, list) else []

    return ThreadDetailsResponse(
        id=thread.id,
        user_id=thread.user_id,
        title=thread.title,
        metadata=metadata,
        is_pinned=thread.is_pinned,
        is_archived=thread.is_archived,
        selected_document_ids=selected_document_ids,
        assets=asset_items,
    )


@router.get(
    "/{thread_id}/history",
    response_model=ThreadHistoryResponse,
    summary="Retrieve thread conversation history",
    description="Fetches all stored short-term memory messages for a given thread from PostgreSQL.",
)
async def get_history(
    thread_id: str,
    current_user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ThreadHistoryResponse:
    """Returns the full chronological message history stored in PostgreSQL for the thread."""
    await verify_thread_ownership(
        db,
        thread_id=thread_id,
        user_id=current_user.user_id,
        is_admin=current_user.is_admin,
        allow_missing=True,
        check_deleting=True,
    )
    try:
        raw_messages = await get_thread_messages(thread_id)
        chat_messages = await _hydrate_history_messages(raw_messages)

        return ThreadHistoryResponse(
            thread_id=thread_id,
            total_messages=len(chat_messages),
            messages=chat_messages,
        )
    except Exception as exc:
        logger.error("Failed to fetch history for thread_id=%s: %s", thread_id, exc)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to retrieve thread history. Please try again.",
        )


@router.delete(
    "/{thread_id}",
    response_model=DeleteThreadResponse,
    summary="Clear thread memory and assets",
    description="Deletes all persisted checkpoint memory records, thread-scoped documents, and thread media assets.",
)
async def clear_memory(
    thread_id: str,
    current_user: UserContext = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DeleteThreadResponse:
    """Removes all checkpoint data, thread-scoped documents, and assets for the specified thread."""
    await verify_thread_ownership(
        db,
        thread_id=thread_id,
        user_id=current_user.user_id,
        is_admin=current_user.is_admin,
        allow_missing=True,
        check_deleting=False,
    )
    try:
        success = await delete_thread_cascade(db, thread_id=thread_id, user_id=current_user.user_id)
    except RuntimeError as rerr:
        logger.error("Cascade deletion of thread %s failed: %s", thread_id, rerr)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(rerr),
        )
    if not success:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Could not delete memory and assets for thread {thread_id}",
        )

    return DeleteThreadResponse(
        thread_id=thread_id,
        deleted=True,
        message=f"Memory, documents, and assets for thread {thread_id} successfully cleared.",
    )
