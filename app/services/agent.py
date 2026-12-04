"""Single-node LangGraph conversational agent with persistent memory.

Implements the architecture specified in AGENTS.md:
- State schema: AgentState with messages, user_id, thread_id
- Graph topology: START -> chat_node -> END
- Persistence: AsyncPostgresSaver checkpointer
- Model Provider: DeepSeek via OpenAI-compatible endpoint
"""

import asyncio
from collections.abc import AsyncGenerator, Sequence
import logging
from typing import Annotated, Any, TypedDict

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from langgraph.graph.state import CompiledStateGraph

from app.core.config import settings
from app.core.llm import DEFAULT_MODEL, get_llm
from app.core.rag.factory import get_provider
from app.core.rag.protocols import RetrievalQuery
from app.core.rag.workspace import agent_workspace, thread_workspace, user_workspace
from app.core.rag_config import RAGPreset, get_rag_config
from app.schemas.agent import AgentConfig
from app.schemas.chat import StreamEvent
from app.services.memory import get_checkpointer, validate_chat_thread_id
from app.services.agent_execution import (
    ALL_RAG_TOOL_IDS,
    check_agent_input,
    invoke_agent,
    reset_stream_event_queue,
    set_stream_event_queue,
    validate_runtime_config,
)
from app.services.multi_query import multi_query_hybrid_search
from app.services.r2_storage import r2_storage_service
from app.services.retrieval_service import query_graph_rag_dual_layer
from app.services.retriever import hybrid_search
from app.services.thread_service import (
    format_thread_assets_context,
    get_thread_assets_with_signed_urls,
    get_thread_selected_document_ids,
)

logger = logging.getLogger(__name__)

DEFAULT_SYSTEM_PROMPT = (
    "You are Base Agent, an intelligent and helpful AI assistant powered by DeepSeek. "
    "You have persistent conversation memory and recall previous context within this thread."
)


def _normalize_agent_config(cfg: Any) -> AgentConfig:
    """Safely normalizes raw dicts or AgentConfig instances into a validated AgentConfig."""
    if isinstance(cfg, AgentConfig):
        return cfg
    if isinstance(cfg, dict):
        return AgentConfig.model_validate(cfg)
    return AgentConfig()


class AgentState(TypedDict, total=False):
    """LangGraph agent state schema matching AGENTS.md with thread asset context."""

    messages: Annotated[Sequence[BaseMessage], add_messages]
    user_id: str
    thread_id: str
    rag_context: str | None
    rag_sources: list[dict[str, Any]]
    thread_assets: list[dict[str, Any]]
    thread_assets_context: str | None
    knowledge_base_context: str | None


async def get_user_knowledge_base_context(
    user_id: str,
    thread_id: str | None = None,
    selected_document_ids: list[str] | None = None,
) -> str:
    """Queries user's indexed documents and formats an informative context string for the LLM."""
    try:
        from app.core.database import AsyncSessionLocal
        from app.models.document import Document, DocumentStatus
        from app.schemas.storage import format_bytes
        from sqlalchemy import or_, select
        import uuid

        selected_uuids: list[uuid.UUID] = []
        for raw_id in selected_document_ids or []:
            try:
                selected_uuids.append(uuid.UUID(str(raw_id).strip()))
            except ValueError:
                continue

        async with AsyncSessionLocal() as session:
            scope_parts: list[Any] = [Document.thread_id.is_(None)]
            if thread_id:
                scope_parts.append(Document.thread_id == thread_id)
            if selected_uuids:
                scope_parts.append(Document.id.in_(selected_uuids))

            stmt = (
                select(Document)
                .where(
                    Document.user_id == user_id,
                    Document.status == DocumentStatus.INDEXED,
                    or_(*scope_parts),
                )
                .order_by(Document.created_at.desc())
                .limit(50)
            )
            res = await session.execute(stmt)
            docs = res.scalars().all()
            if not docs:
                return ""

            selected_str_set = {str(u) for u in selected_uuids}
            selected_docs = [d for d in docs if str(d.id) in selected_str_set]
            thread_docs = [d for d in docs if d.thread_id == thread_id and str(d.id) not in selected_str_set] if thread_id else []
            global_docs = [d for d in docs if not d.thread_id and str(d.id) not in selected_str_set]

            lines = ["=== Available Knowledge Base Documents ==="]
            if selected_docs:
                lines.append("Documents explicitly selected/added to this conversation context:")
                for d in selected_docs:
                    size_str = format_bytes(d.file_size) if d.file_size else ""
                    lines.append(f'- [Selected Context Document] "{d.file_name}" ({size_str} | document_id={d.id})')

            if thread_docs:
                lines.append("Documents uploaded to this conversation thread:")
                for d in thread_docs:
                    size_str = format_bytes(d.file_size) if d.file_size else ""
                    lines.append(f'- [Thread Document] "{d.file_name}" ({size_str} | document_id={d.id})')

            if global_docs:
                lines.append("Documents in user's global knowledge base:")
                for d in global_docs:
                    size_str = format_bytes(d.file_size) if d.file_size else ""
                    lines.append(f'- [Global Document] "{d.file_name}" ({size_str} | document_id={d.id})')

            lines.append(
                "You have access to RAG research tools (e.g. `hybrid_document_search`, `multi_query_search`, and `read_document_chunks`). "
                "Use `hybrid_document_search` for targeted searches and `read_document_chunks(document_id=..., start_chunk=0, limit=10)` "
                "to explore or read a document sequentially across its chunks."
            )
            lines.append("==========================================")
            return "\n".join(lines)
    except Exception as exc:
        logger.warning("Could not fetch user knowledge base context for user %s: %s", user_id, exc)
        return ""


async def retrieve_node(state: AgentState, config: RunnableConfig) -> dict[str, Any]:
    """Retrieves relevant document passages via hybrid search and fetches uploaded thread assets."""
    configurable = config.get("configurable", {})
    thread_id = state.get("thread_id") or configurable.get("thread_id")
    user_id = state.get("user_id") or configurable.get("user_id", "root")
    agent_id = configurable.get("agent_id")
    agent_config = _normalize_agent_config(configurable.get("agent_config"))
    validate_runtime_config(agent_config)
    check_agent_input(list(state.get("messages", [])), agent_config)

    # 1. Fetch thread assets (uploaded images, documents) with signed URLs
    thread_assets = []
    thread_assets_context = ""
    if thread_id:
        try:
            thread_assets = await get_thread_assets_with_signed_urls(thread_id)
            thread_assets_context = format_thread_assets_context(thread_assets)
        except Exception as exc:
            logger.warning("Could not fetch thread assets for thread %s: %s", thread_id, exc)

    use_rag = configurable.get("use_rag", False)
    has_rag_tools = any(
        t.enabled and t.tool_id in ALL_RAG_TOOL_IDS
        for t in agent_config.tools
    )

    selected_document_ids: list[str] = [
        str(doc_id).strip()
        for doc_id in (configurable.get("selected_document_ids") or [])
        if str(doc_id).strip()
    ]
    if thread_id and (use_rag or has_rag_tools) and not selected_document_ids:
        try:
            selected_document_ids = await get_thread_selected_document_ids(thread_id)
        except Exception as exc:
            logger.warning("Could not load selected document IDs for thread %s: %s", thread_id, exc)

    # 2. Fetch user knowledge base document inventory only when RAG or RAG tools are enabled
    kb_context = (
        await get_user_knowledge_base_context(
            user_id,
            thread_id=thread_id,
            selected_document_ids=selected_document_ids,
        )
        if (use_rag or has_rag_tools)
        else ""
    )

    if not use_rag:
        return {
            "rag_context": None,
            "rag_sources": [],
            "thread_assets": thread_assets,
            "thread_assets_context": thread_assets_context,
            "knowledge_base_context": kb_context,
        }

    active_providers = [provider for provider in agent_config.knowledge_providers if provider.enabled]
    if not active_providers:
        raise ValueError("No knowledge provider is enabled for this agent")
    selected_provider = active_providers[0]

    messages = state.get("messages", [])
    last_human_msg = next(
        (m for m in reversed(messages) if isinstance(m, HumanMessage)),
        None,
    )
    if not last_human_msg:
        return {
            "rag_context": None,
            "rag_sources": [],
            "thread_assets": thread_assets,
            "thread_assets_context": thread_assets_context,
            "knowledge_base_context": kb_context,
        }

    # Extract text from content (handling plain string or multimodal list of blocks)
    if isinstance(last_human_msg.content, str):
        query_text = last_human_msg.content
    elif isinstance(last_human_msg.content, list):
        query_text = " ".join(
            item.get("text", "")
            for item in last_human_msg.content
            if isinstance(item, dict) and item.get("type") == "text"
        )
    else:
        query_text = str(last_human_msg.content)

    preset = configurable.get("rag_preset")
    if not preset and agent_config and agent_config.knowledge_providers:
        for p in agent_config.knowledge_providers:
            if p.enabled and p.mode:
                preset = p.mode
                break
    preset = preset or RAGPreset.BALANCED
    rag_cfg = get_rag_config(preset, top_k_final=selected_provider.top_k,
                             top_k_dense=max(20, selected_provider.top_k), top_k_sparse=max(20, selected_provider.top_k))

    retrieval_mode = configurable.get("retrieval_mode")
    if not retrieval_mode and agent_config and agent_config.knowledge_providers:
        for p in agent_config.knowledge_providers:
            if p.enabled:
                if p.name == "lightrag":
                    retrieval_mode = "lightrag"
                    break
                if p.mode in ("multi_query", "deep_research"):
                    retrieval_mode = p.mode
                    break
    retrieval_mode = (retrieval_mode or "hybrid").lower().strip()

    # 1. Knowledge Graph mode (Dual-Layer: Thread workspace + Global user fallback)
    if retrieval_mode in ("lightrag", "graph", "knowledge_graph"):
        try:
            mode_param = selected_provider.mode if selected_provider.mode in {"mix", "local", "global", "hybrid", "naive"} else "mix"
            formatted_context, graph_sources_raw = await query_graph_rag_dual_layer(
                user_id=user_id,
                query=query_text,
                mode=mode_param,
                top_k=selected_provider.top_k,
                thread_id=thread_id,
            )
            if not formatted_context:
                return {
                    "rag_context": None,
                    "rag_sources": [],
                    "thread_assets": thread_assets,
                    "thread_assets_context": thread_assets_context,
                    "knowledge_base_context": kb_context,
                }
            graph_sources = [
                {
                    "source_id": idx,
                    "document_id": None,
                    "chunk_id": item.get("chunk_id"),
                    "filename": item.get("source", "Knowledge Graph"),
                    "section": item.get("scope"),
                    "preview": item.get("preview", ""),
                    "content": item.get("content", ""),
                    "view_url": None,
                    "download_url": None,
                    "metadata": item.get("metadata", {}),
                }
                for idx, item in enumerate(graph_sources_raw, 1)
            ]
            return {
                "rag_context": formatted_context,
                "rag_sources": graph_sources,
                "thread_assets": thread_assets,
                "thread_assets_context": thread_assets_context,
                "knowledge_base_context": kb_context,
            }
        except Exception as exc:
            logger.error("Error during LightRAG retrieval in retrieve_node: %s", exc, exc_info=True)
            raise RuntimeError("Graph retrieval is unavailable") from exc

    # 2. Multi-Query or Standard Hybrid Search
    try:
        if retrieval_mode in ("multi_query", "multiquery", "multi_query_search"):
            fused_docs = await multi_query_hybrid_search(
                queries=[query_text],
                user_id=user_id,
                preset=preset,
                top_k_final=selected_provider.top_k,
                thread_id=thread_id,
                selected_document_ids=selected_document_ids or None,
            )
        else:
            # Search documents with thread-aware scoping
            fused_docs = await hybrid_search(
                query=query_text,
                config=rag_cfg,
                filter_dict={"user_id": user_id},
                thread_id=thread_id,
                selected_document_ids=selected_document_ids or None,
            )
    except Exception as exc:
        logger.error("Error during RAG retrieval in retrieve_node: %s", exc, exc_info=True)
        raise RuntimeError("Knowledge retrieval is unavailable") from exc

    if not fused_docs:
        return {
            "rag_context": None,
            "rag_sources": [],
            "thread_assets": thread_assets,
            "thread_assets_context": thread_assets_context,
            "knowledge_base_context": kb_context,
        }

    context_blocks = []
    sources = []
    for idx, doc in enumerate(fused_docs, 1):
        filename = doc.metadata.get("filename") or doc.metadata.get("source") or "Document"
        doc_id = str(doc.metadata.get("document_id") or "")
        chunk_id = str(doc.metadata.get("id") or doc.metadata.get("chunk_id") or f"c_{idx}")
        r2_key = doc.metadata.get("r2_key") or doc.metadata.get("file_key")
        headers = [v for k, v in doc.metadata.items() if k.startswith("header_")]
        section_str = f" | Section: {' > '.join(headers)}" if headers else ""
        context_blocks.append(f"[Source {idx}: {filename}{section_str}]\n{doc.page_content}")

        view_url = None
        download_url = None
        if doc_id:
            view_url = f"/api/v1/documents/{doc_id}/download?inline=true"
            download_url = f"/api/v1/documents/{doc_id}/download"
        elif r2_key:
            try:
                view_url = await r2_storage_service.generate_presigned_url(r2_key, inline=True, filename=filename)
                download_url = await r2_storage_service.generate_presigned_url(r2_key, inline=False, filename=filename)
            except Exception:
                pass

        sources.append({
            "source_id": idx,
            "document_id": doc_id or None,
            "chunk_id": chunk_id,
            "filename": filename,
            "section": " > ".join(headers) if headers else None,
            "preview": doc.page_content[:150],
            "content": doc.page_content,
            "view_url": view_url,
            "download_url": download_url,
            "metadata": doc.metadata,
        })

    formatted_context = "\n\n---\n\n".join(context_blocks)
    return {
        "rag_context": formatted_context,
        "rag_sources": sources,
        "thread_assets": thread_assets,
        "thread_assets_context": thread_assets_context,
        "knowledge_base_context": kb_context,
    }


async def chat_node(state: AgentState, config: RunnableConfig) -> dict[str, Any]:
    """Chat node: receives message history, thread assets, and RAG context, invokes DeepSeek LLM."""
    messages = list(state.get("messages", []))
    configurable = config.get("configurable", {})
    agent_config = _normalize_agent_config(configurable.get("agent_config"))
    validate_runtime_config(agent_config)
    check_agent_input(messages, agent_config)

    # Resolve model: configurable override > agent_config.model > settings
    if configurable.get("model"):
        model_name = configurable["model"]
    elif agent_config.model and agent_config.model.model_id:
        model_name = agent_config.model.model_id
    else:
        model_name = settings.LLM_MODEL or DEFAULT_MODEL

    temperature = agent_config.model.temperature if agent_config.model else None
    max_tokens = agent_config.model.max_tokens if agent_config.model else None
    base_url = agent_config.model.base_url if agent_config.model else None

    # Context window slicing based on agent memory configuration
    context_window = agent_config.memory.context_window_messages if agent_config.memory else 20
    if len(messages) > context_window:
        start = len(messages) - context_window
        # Keep a complete turn so a tool reply never loses its originating call.
        while start > 0 and not isinstance(messages[start], HumanMessage):
            start -= 1
        messages = messages[start:]

    rag_context = state.get("rag_context")
    thread_assets_context = state.get("thread_assets_context")
    knowledge_base_context = state.get("knowledge_base_context")

    extra_body = {"thinking": {"type": "enabled"}} if (agent_config.model and agent_config.model.enable_thinking) else None

    llm = get_llm(
        model_name=model_name,
        temperature=temperature,
        max_tokens=max_tokens,
        base_url=base_url,
        max_retries=agent_config.advanced.max_retries,
        extra_body=extra_body,
    )

    if llm is None:
        if agent_config.structured_output.enabled or any(t.enabled for t in agent_config.tools) or agent_config.identity.response_format == "json":
            raise ValueError("A configured model API key is required for tools and structured output")
        last_human = "Hello"
        for m in reversed(messages):
            if isinstance(m, HumanMessage):
                if isinstance(m.content, str):
                    last_human = m.content
                elif isinstance(m.content, list):
                    last_human = " ".join(
                        item.get("text", "")
                        for item in m.content
                        if isinstance(item, dict) and item.get("type") == "text"
                    )
                break

        # Mock / development fallback when DEEPSEEK_API_KEY is not configured
        rag_note = f"\n[RAG Context Applied: {len(state.get('rag_sources', []))} sources]" if rag_context else ""
        assets_note = f"\n[Thread Assets Active: {len(state.get('thread_assets', []))} assets]" if thread_assets_context else ""
        mock_response = (
            f"[Development Mode - No DEEPSEEK_API_KEY configured (Model: {model_name})]: "
            f"I received your message: '{last_human}'.{rag_note}{assets_note} Conversation history has been saved to PostgreSQL."
        )
        if agent_config.guardrails.output_filtering:
            import re
            mock_response = re.sub(agent_config.guardrails.output_filtering, "[REDACTED]", mock_response)
        return {"messages": [AIMessage(content=mock_response)]}

    # Dynamic system persona prompt from agent_config
    system_prompt = (
        agent_config.identity.system_prompt
        if agent_config and agent_config.identity and agent_config.identity.system_prompt
        else DEFAULT_SYSTEM_PROMPT
    )
    system_prompt += f"\nRespond in {agent_config.identity.locale}; output style: {agent_config.identity.response_format}."
    if thread_assets_context:
        system_prompt += f"\n\n{thread_assets_context}"

    if knowledge_base_context:
        system_prompt += f"\n\n{knowledge_base_context}"

    if rag_context:
        system_prompt += (
            "\n\n=== Retrieved Document Context ===\n"
            f"{rag_context}\n"
            "===================================\n"
            "Use the retrieved document context above to answer the user's inquiry accurately. "
            "Cite relevant sources (e.g. [Source 1]) when referencing facts from the context."
        )

    input_messages: list[BaseMessage] = []
    if not messages or not isinstance(messages[0], SystemMessage):
        input_messages.append(SystemMessage(content=system_prompt))
    else:
        existing_sys = messages[0].content
        combined_sys = str(existing_sys)
        if thread_assets_context and "Uploaded Thread Assets" not in combined_sys:
            combined_sys += f"\n\n{thread_assets_context}"
        if knowledge_base_context and "Available Knowledge Base Documents" not in combined_sys:
            combined_sys += f"\n\n{knowledge_base_context}"
        if rag_context and "Retrieved Document Context" not in combined_sys:
            combined_sys += f"\n\n=== Retrieved Document Context ===\n{rag_context}\n==================================="
        input_messages.append(SystemMessage(content=combined_sys))

    start_idx = 1 if messages and isinstance(messages[0], SystemMessage) else 0
    input_messages.extend(messages[start_idx:])

    responses = await invoke_agent(llm, input_messages, agent_config, state.get("user_id", "root"), config)
    return {"messages": responses}


def build_agent_graph() -> StateGraph:
    """Constructs the StateGraph topology (START -> retrieve_node -> chat_node -> END)."""
    builder = StateGraph(AgentState)
    builder.add_node("retrieve_node", retrieve_node)
    builder.add_node("chat_node", chat_node)
    builder.add_edge(START, "retrieve_node")
    builder.add_edge("retrieve_node", "chat_node")
    builder.add_edge("chat_node", END)
    return builder


# ---------------------------------------------------------------------------
# Module-level graph cache: compile the StateGraph once per checkpointer
# identity and reuse it for all subsequent requests.  LangGraph's compiled
# graph is stateless between invocations (all state lives in the checkpointer),
# so sharing a single compiled instance across concurrent requests is safe.
# ---------------------------------------------------------------------------
_graph_cache: dict[int, CompiledStateGraph] = {}


def get_agent_graph(checkpointer: BaseCheckpointSaver | None = None) -> CompiledStateGraph:
    """Returns a cached compiled StateGraph for the given checkpointer.

    The graph is compiled on the first call and reused on all subsequent calls
    with the same checkpointer object, avoiding redundant compilation overhead.
    """
    cache_key = id(checkpointer)  # None maps to id(None), unique per process
    if cache_key not in _graph_cache:
        builder = build_agent_graph()
        _graph_cache[cache_key] = builder.compile(checkpointer=checkpointer)
        logger.debug("StateGraph compiled and cached (checkpointer id=%d)", cache_key)
    return _graph_cache[cache_key]


async def _is_r2_key_authorized(r2_key: str, user_id: str, thread_id: str | None = None) -> bool:
    """Validates path safety and tenant/asset ownership for an R2 object key."""
    if ".." in r2_key or "\\" in r2_key or r2_key.startswith(("/", "\\")):
        raise ValueError(f"Invalid image key: path traversal sequences are forbidden in '{r2_key}'")

    if (
        user_id == "root"
        or r2_key.startswith(f"users/{user_id}/")
        or (bool(thread_id) and r2_key.startswith(f"threads/{thread_id}/"))
    ):
        return True

    try:
        from sqlalchemy import or_, select
        from app.core.database import AsyncSessionLocal
        from app.models.thread import ThreadAsset

        filters = [ThreadAsset.user_id == user_id]
        if thread_id:
            filters.append(ThreadAsset.thread_id == thread_id)
        async with AsyncSessionLocal() as session:
            res = await session.execute(
                select(ThreadAsset.id).where(
                    ThreadAsset.r2_key == r2_key,
                    or_(*filters),
                ).limit(1)
            )
            return res.scalar_one_or_none() is not None
    except Exception as check_exc:
        logger.warning("Failed checking thread assets for key '%s': %s", r2_key, check_exc)
        return False


async def _normalize_turn_attachments(
    attachments: list[Any] | None,
    images: list[str] | None,
    user_id: str = "root",
    thread_id: str | None = None,
) -> list[dict[str, Any]]:
    """Normalizes and authorizes per-turn document/image attachment metadata for checkpoint persistence."""
    normalized: list[dict[str, Any]] = []
    seen_refs: set[str] = set()

    for item in attachments or []:
        raw = item.model_dump() if hasattr(item, "model_dump") else dict(item)
        kind = "image" if raw.get("kind") == "image" else "document"
        file_name = str(raw.get("file_name") or "").strip()
        if not file_name:
            continue
        item_id = str(raw.get("id") or raw.get("document_id") or raw.get("asset_id") or file_name)
        r2_key = str(raw.get("r2_key") or "").strip() or None
        if r2_key and not await _is_r2_key_authorized(r2_key, user_id=user_id, thread_id=thread_id):
            raise ValueError(f"Access denied: storage key '{r2_key}' is not authorized for user '{user_id}'")

        url = str(raw.get("url") or "").strip() or None
        doc_id = str(raw.get("document_id") or "").strip() or None
        asset_id = str(raw.get("asset_id") or "").strip() or None
        mime_type = str(raw.get("mime_type") or "").strip() or None
        scope = str(raw.get("scope") or "").strip() or None

        if kind == "document" and doc_id and not url:
            url = f"/api/v1/documents/{doc_id}/download?inline=true"

        ref_key = r2_key or doc_id or asset_id or url or item_id
        if ref_key:
            seen_refs.add(ref_key)
        if url:
            seen_refs.add(url)

        normalized.append({
            "kind": kind,
            "id": item_id,
            "file_name": file_name,
            "mime_type": mime_type,
            "url": url,
            "document_id": doc_id,
            "asset_id": asset_id,
            "r2_key": r2_key,
            "scope": scope,
        })

    for idx, img in enumerate(images or []):
        if img in seen_refs:
            continue
        is_external = img.startswith(("http://", "https://", "data:"))
        file_name = "Attached image" if img.startswith("data:") else (img.split("?")[0].rsplit("/", 1)[-1] or f"image-{idx + 1}")
        normalized.append({
            "kind": "image",
            "id": f"img-{idx + 1}",
            "file_name": file_name,
            "mime_type": None,
            "url": img if is_external else None,
            "document_id": None,
            "asset_id": None,
            "r2_key": None if is_external else img,
            "scope": "turn",
        })

    return normalized


async def _build_human_message(
    message: str,
    images: list[str] | None = None,
    attachments: list[Any] | None = None,
    user_id: str = "root",
    thread_id: str | None = None,
) -> HumanMessage:
    """Constructs a text or multimodal HumanMessage supporting vision input for DeepSeek.

    Validates that any raw R2 keys prevent path traversal and are strictly authorized for
    the specified user_id or thread_id before minting presigned URLs for LLM multimodal ingestion.
    Also persists compact per-turn document/image metadata in additional_kwargs for UI history.
    """
    turn_attachments = await _normalize_turn_attachments(
        attachments=attachments,
        images=images,
        user_id=user_id,
        thread_id=thread_id,
    )
    msg_kwargs: dict[str, Any] = {"turn_attachments": turn_attachments} if turn_attachments else {}

    if not images:
        return HumanMessage(content=message, additional_kwargs=msg_kwargs)

    content: list[str | dict[Any, Any]] = [{"type": "text", "text": message}]
    for img in images:
        if img.startswith(("http://", "https://", "data:")):
            content.append({"type": "image_url", "image_url": {"url": img}})
            continue

        if not await _is_r2_key_authorized(img, user_id=user_id, thread_id=thread_id):
            raise ValueError(f"Access denied: storage key '{img}' is not authorized for user '{user_id}'")

        try:
            url = await r2_storage_service.generate_presigned_url(img)
        except Exception:
            url = r2_storage_service.get_public_url(img) or img

        content.append({"type": "image_url", "image_url": {"url": url}})

    return HumanMessage(content=content, additional_kwargs=msg_kwargs)


async def execute_agent(
    message: str,
    thread_id: str,
    user_id: str = "root",
    images: list[str] | None = None,
    document_ids: list[str] | None = None,
    attachments: list[Any] | None = None,
    model: str | None = None,
    use_rag: bool = False,
    rag_preset: str | RAGPreset | None = None,
    retrieval_mode: str | None = None,
    agent_id: str | None = None,
    agent_config: AgentConfig | dict[str, Any] | None = None,
    checkpointer: BaseCheckpointSaver | None = None,
) -> tuple[dict[str, Any], str]:
    """Executes a single conversational turn with persistent memory in PostgreSQL.

    Args:
        message: The user's input text.
        thread_id: Unique thread identifier for conversation isolation.
        user_id: Unique user identifier (defaults to 'root').
        images: Optional list of image URLs, presigned URLs, or R2 keys for multimodal vision input.
        model: Optional model override (e.g. DeepSeek-V4.1-Flash-1017 or DeepSeek-V4-Pro-0813).
        use_rag: Whether to execute hybrid retrieval across user documents.
        rag_preset: Preset tuning chunk size and fusion weights.
        retrieval_mode: Retrieval strategy ('hybrid', 'lightrag', 'multi_query').
        agent_id: Optional UUID identifier of target agent.
        agent_config: Optional agent configuration schema or dict.
        checkpointer: Optional explicit checkpointer (defaults to global AsyncPostgresSaver).

    Returns:
        A tuple of (updated_agent_state, resolved_model_name).
    """
    validate_chat_thread_id(thread_id)
    if checkpointer is None:
        checkpointer = await get_checkpointer()

    norm_cfg = _normalize_agent_config(agent_config) if agent_config is not None else None
    if model:
        resolved_model = model
    elif norm_cfg and norm_cfg.model and norm_cfg.model.model_id:
        resolved_model = norm_cfg.model.model_id
    else:
        resolved_model = settings.LLM_MODEL or DEFAULT_MODEL

    graph = get_agent_graph(checkpointer=checkpointer)

    thread_config: RunnableConfig = {
        "configurable": {
            "thread_id": thread_id,
            "user_id": user_id,
            "model": resolved_model,
            "use_rag": use_rag,
            "rag_preset": rag_preset,
            "retrieval_mode": retrieval_mode,
            "agent_id": agent_id,
            "agent_config": norm_cfg,
            "selected_document_ids": document_ids or [],
        }
    }

    human_msg = await _build_human_message(
        message=message,
        images=images,
        attachments=attachments,
        user_id=user_id,
        thread_id=thread_id,
    )

    input_payload = {
        "messages": [human_msg],
        "user_id": user_id,
        "thread_id": thread_id,
    }

    result = await graph.ainvoke(input_payload, config=thread_config)
    return result, resolved_model


async def _consume_stream_queue(
    queue: asyncio.Queue[tuple[str, Any, str] | None],
    *,
    thread_id: str,
    user_id: str,
    resolved_model: str,
    agent_id: str | None,
) -> AsyncGenerator[StreamEvent, None]:
    """Converts internal producer queue tuples into wire-ready StreamEvent items."""
    while True:
        item = await queue.get()
        if item is None:
            break
        kind, val, node = item
        if kind == "token":
            yield StreamEvent.token(delta=val, node=node)
        elif kind == "reasoning":
            yield StreamEvent.reasoning(delta=val, node=node)
        elif kind == "tool_call_start":
            yield StreamEvent.tool_call_start(
                name=val.get("name", "tool"),
                args=val.get("args"),
                call_id=val.get("call_id"),
                node=node,
            )
        elif kind == "tool_call_end":
            yield StreamEvent.tool_call_end(
                name=val.get("name", "tool"),
                status=val.get("status", "completed"),
                preview=val.get("preview"),
                call_id=val.get("call_id"),
                node=node,
            )
        elif kind == "final":
            messages = val.get("messages", []) if val else []
            sources = val.get("rag_sources") if val else None
            last_msg = messages[-1] if messages else None
            response_text = ""
            if last_msg:
                response_text = getattr(last_msg, "text", None) or str(last_msg.content)
            yield StreamEvent.end(
                thread_id=thread_id,
                user_id=user_id,
                response=response_text,
                model=val.get("resolved_model") or resolved_model,
                history_length=len(messages),
                sources=sources,
                agent_id=agent_id,
            )
        elif kind == "error":
            yield StreamEvent.error(error=val)


async def stream_agent_events(
    message: str,
    thread_id: str,
    user_id: str = "root",
    images: list[str] | None = None,
    document_ids: list[str] | None = None,
    attachments: list[Any] | None = None,
    model: str | None = None,
    use_rag: bool = False,
    rag_preset: str | RAGPreset | None = None,
    retrieval_mode: str | None = None,
    agent_id: str | None = None,
    agent_config: AgentConfig | dict[str, Any] | None = None,
    checkpointer: BaseCheckpointSaver | None = None,
) -> AsyncGenerator[StreamEvent, None]:
    """Streams a conversational turn using LangGraph v3 event streaming with persistent memory.

    Emits structured StreamEvent instances for token deltas, reasoning content, and the
    final completion turn snapshot. All turns are checkpointed to PostgreSQL.

    Args:
        message: The user's input text.
        thread_id: Unique thread identifier for conversation memory isolation.
        user_id: Unique user identifier (defaults to 'root').
        rag_preset: Preset tuning chunk size and fusion weights.
        retrieval_mode: Retrieval strategy ('hybrid', 'lightrag', 'multi_query').
        agent_id: Optional UUID identifier of target agent.
        agent_config: Optional agent configuration schema or dict.
        checkpointer: Optional checkpointer override (defaults to global AsyncPostgresSaver).

    Yields:
        StreamEvent objects (token, reasoning, end, or error).
    """
    cfg = _normalize_agent_config(agent_config)
    validate_chat_thread_id(thread_id)

    queue: asyncio.Queue[tuple[str, Any, str] | None] = asyncio.Queue()

    # Protected/structured/non-streaming turns buffer their final validated text
    # before emission, while still streaming live tool_call_start/end activity.
    buffer_final_answer = (
        cfg.structured_output.enabled
        or bool(cfg.guardrails.output_filtering)
        or cfg.identity.response_format == "json"
        or not cfg.advanced.enable_streaming
    )

    if buffer_final_answer:
        async def _pump_buffered() -> None:
            token = set_stream_event_queue(queue)
            try:
                result, resolved_model_inner = await execute_agent(
                    message=message,
                    thread_id=thread_id,
                    user_id=user_id,
                    images=images,
                    document_ids=document_ids,
                    attachments=attachments,
                    model=model,
                    use_rag=use_rag,
                    rag_preset=rag_preset,
                    retrieval_mode=retrieval_mode,
                    agent_id=agent_id,
                    agent_config=cfg,
                    checkpointer=checkpointer,
                )
                messages = result.get("messages", [])
                text = messages[-1].text if messages else ""
                await queue.put(("token", text, "chat_node"))
                await queue.put(
                    (
                        "final",
                        {
                            "messages": messages,
                            "rag_sources": result.get("rag_sources"),
                            "resolved_model": resolved_model_inner,
                        },
                        "chat_node",
                    )
                )
            except Exception as exc:
                await queue.put(("error", str(exc), "chat_node"))
            finally:
                reset_stream_event_queue(token)
                await queue.put(None)

        producer_task = asyncio.create_task(_pump_buffered())
        try:
            async for sse_event in _consume_stream_queue(
                queue,
                thread_id=thread_id,
                user_id=user_id,
                resolved_model=model or DEFAULT_MODEL,
                agent_id=agent_id,
            ):
                yield sse_event
        finally:
            if not producer_task.done():
                producer_task.cancel()
                try:
                    await producer_task
                except (asyncio.CancelledError, Exception):
                    pass
        return

    if checkpointer is None:
        checkpointer = await get_checkpointer()

    norm_cfg = _normalize_agent_config(agent_config) if agent_config is not None else None
    if model:
        resolved_model = model
    elif norm_cfg and norm_cfg.model and norm_cfg.model.model_id:
        resolved_model = norm_cfg.model.model_id
    else:
        resolved_model = settings.LLM_MODEL or DEFAULT_MODEL

    graph = get_agent_graph(checkpointer=checkpointer)

    thread_config: RunnableConfig = {
        "configurable": {
            "thread_id": thread_id,
            "user_id": user_id,
            "model": resolved_model,
            "use_rag": use_rag,
            "rag_preset": rag_preset,
            "retrieval_mode": retrieval_mode,
            "agent_id": agent_id,
            "agent_config": norm_cfg,
            "selected_document_ids": document_ids or [],
        }
    }

    human_msg = await _build_human_message(
        message=message,
        images=images,
        attachments=attachments,
        user_id=user_id,
        thread_id=thread_id,
    )

    input_payload = {
        "messages": [human_msg],
        "user_id": user_id,
        "thread_id": thread_id,
    }

    async def _pump_stream() -> None:
        token = set_stream_event_queue(queue)
        try:
            stream = await graph.astream_events(input_payload, config=thread_config, version="v3")
            async for msg in stream.messages:
                node_name = getattr(msg, "node", "chat_node")

                async def read_reasoning() -> None:
                    async for r in msg.reasoning:
                        await queue.put(("reasoning", r, node_name))

                async def read_text() -> None:
                    async for d in msg.text:
                        await queue.put(("token", d, node_name))

                await asyncio.gather(read_reasoning(), read_text())

            final_output = await stream.output()
            await queue.put(("final", final_output, "chat_node"))
        except Exception as exc:
            logger.error(
                "Streaming execution failed for thread_id=%s: %s",
                thread_id,
                exc,
                exc_info=True,
            )
            await queue.put(("error", str(exc), "chat_node"))
        finally:
            reset_stream_event_queue(token)
            await queue.put(None)

    producer_task = asyncio.create_task(_pump_stream())

    try:
        async for sse_event in _consume_stream_queue(
            queue,
            thread_id=thread_id,
            user_id=user_id,
            resolved_model=resolved_model,
            agent_id=agent_id,
        ):
            yield sse_event
    finally:
        if not producer_task.done():
            producer_task.cancel()
            try:
                await producer_task
            except (asyncio.CancelledError, Exception):
                pass
        else:
            try:
                await producer_task
            except Exception:
                pass

