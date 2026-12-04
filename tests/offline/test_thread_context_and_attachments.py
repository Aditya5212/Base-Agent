"""Offline regression tests for global asset registry, thread context doc selection, and turn attachment hydration."""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

from httpx import ASGITransport, AsyncClient
from langchain_core.documents import Document
from langchain_core.messages import HumanMessage
import pytest

from app.core.database import get_db
from app.main import app
from app.schemas.chat import TurnAttachmentItem
from app.services.agent import _build_human_message
from app.services.retrieval_service import RetrievalScope, build_scoped_filter
from app.services.retriever import apply_reciprocal_rank_fusion


async def _dummy_db():
    yield AsyncMock()


@pytest.mark.asyncio
async def test_list_user_assets_global_route():
    """GET /api/v1/chat/assets routes to list_user_assets (not /{thread_id}/assets)."""
    sample_assets = [
        {
            "id": "asset-g1",
            "thread_id": "other-thread",
            "asset_type": "image",
            "file_name": "arch.png",
            "mime_type": "image/png",
            "file_size": 2048,
            "r2_key": "threads/other-thread/asset-g1_arch.png",
            "presigned_url": "https://r2.example/arch.png",
            "created_at": "2026-12-02T10:00:00Z",
            "metadata": {},
        }
    ]
    app.dependency_overrides[get_db] = _dummy_db
    try:
        with patch(
            "app.api.v1.endpoints.chat.get_user_assets_with_signed_urls",
            new_callable=AsyncMock,
            return_value=sample_assets,
        ) as mock_get:
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                res = await client.get("/api/v1/chat/assets?asset_type=image", headers={"X-User-ID": "alice"})
        assert res.status_code == 200
        data = res.json()
        assert len(data) == 1
        assert data[0]["file_name"] == "arch.png"
        assert data[0]["r2_key"] == "threads/other-thread/asset-g1_arch.png"
        assert mock_get.call_args.kwargs["user_id"] == "alice"
        assert mock_get.call_args.kwargs["asset_type"] == "image"
    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest.mark.asyncio
async def test_update_thread_context_route():
    """PUT /api/v1/chat/{thread_id}/context validates & persists selected document IDs."""
    app.dependency_overrides[get_db] = _dummy_db
    try:
        with (
            patch("app.api.v1.endpoints.chat.verify_thread_ownership", new_callable=AsyncMock),
            patch(
                "app.api.v1.endpoints.chat.update_thread_selected_documents",
                new_callable=AsyncMock,
                return_value=["doc-global-1", "doc-global-2"],
            ) as mock_update,
        ):
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                res = await client.put(
                    "/api/v1/chat/thread-ctx-1/context",
                    json={"selected_document_ids": ["doc-global-1", "doc-global-2"]},
                    headers={"X-User-ID": "alice"},
                )
        assert res.status_code == 200
        assert res.json() == {
            "thread_id": "thread-ctx-1",
            "selected_document_ids": ["doc-global-1", "doc-global-2"],
        }
        assert mock_update.call_args.kwargs["selected_document_ids"] == [
            "doc-global-1",
            "doc-global-2",
        ]
    finally:
        app.dependency_overrides.pop(get_db, None)


@pytest.mark.asyncio
async def test_turn_attachments_persist_and_hydrate_in_history():
    """Per-turn doc & image attachments persist on HumanMessage and hydrate fresh URLs on /history."""
    with patch(
        "app.services.agent.r2_storage_service.generate_presigned_url",
        new_callable=AsyncMock,
        return_value="https://r2/signed/fresh-img.png",
    ):
        msg: HumanMessage = await _build_human_message(
            message="Summarize attachment",
            images=["threads/t-other/pic.png"],
            attachments=[
                TurnAttachmentItem(
                    kind="document",
                    id="doc-99",
                    document_id="doc-99",
                    file_name="spec.pdf",
                    scope="uploaded",
                )
            ],
            user_id="root",
            thread_id="t1",
        )

    assert "turn_attachments" in msg.additional_kwargs

    app.dependency_overrides[get_db] = _dummy_db
    try:
        with (
            patch("app.api.v1.endpoints.chat.verify_thread_ownership", new_callable=AsyncMock),
            patch(
                "app.api.v1.endpoints.chat.get_thread_messages",
                new_callable=AsyncMock,
                return_value=[msg],
            ),
            patch(
                "app.api.v1.endpoints.chat.r2_storage_service.generate_presigned_url",
                new_callable=AsyncMock,
                return_value="https://r2/signed/refreshed-img.png",
            ),
        ):
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                res = await client.get("/api/v1/chat/t1/history", headers={"X-User-ID": "root"})
        assert res.status_code == 200
        payload = res.json()
        assert len(payload["messages"]) == 1
        human = payload["messages"][0]
        assert human["content"] == "Summarize attachment"
        assert len(human["attachments"]) == 2
        assert human["attachments"][0]["kind"] == "document"
        assert human["attachments"][0]["document_id"] == "doc-99"
        assert human["attachments"][0]["url"] == "/api/v1/documents/doc-99/download?inline=true"
        assert human["attachments"][1]["kind"] == "image"
        assert human["attachments"][1]["url"] == "https://r2/signed/refreshed-img.png"
    finally:
        app.dependency_overrides.pop(get_db, None)


def test_scoped_filter_and_rrf_selected_document_ids():
    """Explicitly selected document_ids are merged into retrieval filter and boosted in RRF."""
    filt = build_scoped_filter(
        user_id="u1",
        scope=RetrievalScope.THREAD_ONLY,
        thread_id="t1",
        selected_document_ids=["doc-g1"],
    )
    assert filt == {
        "$and": [
            {"user_id": {"$eq": "u1"}},
            {"$or": [{"thread_id": {"$eq": "t1"}}, {"document_id": {"$eq": "doc-g1"}}]},
        ]
    }

    doc_selected = Document(page_content="Selected policy", metadata={"id": "c1", "document_id": "doc-g1"})
    doc_other = Document(page_content="Other doc", metadata={"id": "c2", "document_id": "doc-other"})
    fused = apply_reciprocal_rank_fusion(
        dense_results=[doc_other, doc_selected],
        sparse_results=[doc_other, doc_selected],
        active_thread_id="t1",
        thread_boost=0.05,
        selected_document_ids=["doc-g1"],
    )
    assert fused[0].metadata["document_id"] == "doc-g1"
    assert fused[0].metadata["retrieval_scope"] == "selected"


@pytest.mark.asyncio
async def test_rag_tools_receive_selected_document_ids_and_read_chunks():
    """ToolRegistry and hybrid_document_search forward selected_document_ids and resolve read_document_chunks."""
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    import uuid
    from app.models.document import DocumentStatus
    from app.services.tool_registry import ToolRegistry

    selected_id = str(uuid.uuid4())
    resolved = await ToolRegistry.resolve_tools(
        user_id="alice",
        tool_names=["hybrid_document_search", "read_document_chunks"],
        thread_id="thread-new",
        selected_document_ids=[selected_id],
    )
    by_name = {t.name: t for t in resolved}
    assert set(by_name.keys()) == {"hybrid_document_search", "read_document_chunks"}

    with patch("app.services.rag_tools.hybrid_search", new_callable=AsyncMock, return_value=[]) as mock_hs:
        await by_name["hybrid_document_search"].ainvoke({"query": "December sprint"})
        mock_hs.assert_awaited_once()
        assert mock_hs.call_args.kwargs["selected_document_ids"] == [selected_id]

    doc_orm = SimpleNamespace(
        id=uuid.UUID(selected_id),
        user_id="alice",
        file_name="sprint.pdf",
        status=DocumentStatus.INDEXED,
    )
    chunk_0 = SimpleNamespace(
        chunk_index=0,
        content="Day 01 content",
        metadata_json={"header_1": "Week 1"},
    )
    chunk_1 = SimpleNamespace(
        chunk_index=1,
        content="Day 02 content",
        metadata_json={"header_1": "Week 1"},
    )

    doc_res = SimpleNamespace(scalar_one_or_none=lambda: doc_orm)
    count_res = SimpleNamespace(scalar_one=lambda: 2)
    chunks_res = SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [chunk_0, chunk_1]))
    session = SimpleNamespace(execute=AsyncMock(side_effect=[doc_res, count_res, chunks_res]))

    @asynccontextmanager
    async def dummy_session():
        yield session

    with patch("app.core.database.AsyncSessionLocal", dummy_session):
        text_out = await by_name["read_document_chunks"].ainvoke(
            {"document_id": selected_id, "start_chunk": 0, "limit": 10}
        )

    assert "sprint.pdf" in text_out
    assert "[Chunk 0/1 | Section: Week 1]" in text_out
    assert "Day 01 content" in text_out
    assert "Day 02 content" in text_out


@pytest.mark.asyncio
async def test_turn_attachment_security_guards():
    """Rejects unsafe URL schemes and unauthorized R2 keys in TurnAttachmentItem."""
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="scheme"):
        TurnAttachmentItem(
            kind="image",
            id="xss-1",
            file_name="bad.png",
            url="javascript:alert(1)",
        )

    no_match = SimpleNamespace(scalar_one_or_none=lambda: None)
    session = SimpleNamespace(execute=AsyncMock(return_value=no_match))

    @asynccontextmanager
    async def dummy_session():
        yield session

    with (
        patch("app.core.database.AsyncSessionLocal", dummy_session),
        pytest.raises(ValueError, match="Access denied"),
    ):
        await _build_human_message(
            message="Read victim attachment",
            images=None,
            attachments=[
                TurnAttachmentItem(
                    kind="image",
                    id="idor-1",
                    file_name="victim.png",
                    r2_key="users/victim_user/secret.png",
                )
            ],
            user_id="attacker",
            thread_id="t1",
        )


def test_deepseek_llm_preserves_reasoning_content_and_enables_streaming():
    """get_llm enables streaming=True and DeepSeekChatOpenAI preserves delta.reasoning_content."""
    from langchain_core.messages import AIMessageChunk
    from app.core.llm import DeepSeekChatOpenAI, get_llm

    llm = get_llm(api_key="sk-test-streaming")
    assert isinstance(llm, DeepSeekChatOpenAI)
    assert llm.streaming is True

    chunk = llm._convert_chunk_to_generation_chunk(
        {
            "choices": [
                {
                    "index": 0,
                    "delta": {
                        "role": "assistant",
                        "reasoning_content": "Inspecting PDF ",
                        "content": None,
                    },
                }
            ]
        },
        AIMessageChunk,
        None,
    )
    assert chunk is not None
    assert chunk.message.additional_kwargs.get("reasoning_content") == "Inspecting PDF "


@pytest.mark.asyncio
async def test_stream_agent_events_streams_tokens_reasoning_and_tool_calls():
    """Tool-enabled turns stream reasoning, live tool_call_start/end, token deltas, and final end event."""
    from contextlib import asynccontextmanager
    from typing import AsyncIterator
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessageChunk
    from langchain_core.outputs import ChatGenerationChunk, ChatResult
    from langchain_core.tools import tool
    from langgraph.checkpoint.memory import InMemorySaver

    from app.schemas.agent import AgentConfig, ToolSpec
    from app.services.agent import stream_agent_events

    class StreamingToolFakeLLM(BaseChatModel):
        step: int = 0

        @property
        def _llm_type(self) -> str:
            return "fake-streaming-tool"

        def bind_tools(self, tools, **kwargs):
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):
            return ChatResult(generations=[])

        async def _astream(
            self,
            messages,
            stop=None,
            run_manager=None,
            **kwargs,
        ) -> AsyncIterator[ChatGenerationChunk]:
            self.step += 1
            if self.step == 1:
                c = AIMessageChunk(
                    content="",
                    tool_call_chunks=[
                        {
                            "name": "fake_search",
                            "args": '{"query": "sprint"}',
                            "id": "call_fake_1",
                            "index": 0,
                        }
                    ],
                    additional_kwargs={"reasoning_content": "Searching doc..."},
                )
                yield ChatGenerationChunk(message=c)
                if run_manager:
                    await run_manager.on_llm_new_token("", chunk=c)
            else:
                for piece in ("Sprint ", "Plan!"):
                    c = AIMessageChunk(content=piece)
                    yield ChatGenerationChunk(message=c)
                    if run_manager:
                        await run_manager.on_llm_new_token(piece, chunk=c)

    @tool
    async def fake_search(query: str) -> str:
        """Fake search tool."""
        return f"Found result for {query}"

    @asynccontextmanager
    async def dummy_db_ctx():
        from types import SimpleNamespace

        yield SimpleNamespace(get=AsyncMock(return_value=None))

    cfg = AgentConfig(tools=[ToolSpec(tool_id="fake_search", enabled=True)])

    with (
        patch("app.services.agent.get_llm", return_value=StreamingToolFakeLLM()),
        patch("app.services.agent.get_thread_assets_with_signed_urls", AsyncMock(return_value=[])),
        patch("app.services.agent.get_thread_selected_document_ids", AsyncMock(return_value=[])),
        patch("app.services.agent.get_user_knowledge_base_context", AsyncMock(return_value="")),
        patch("app.services.agent_execution.AsyncSessionLocal", dummy_db_ctx),
        patch(
            "app.services.tool_registry.ToolRegistry.resolve_tools",
            AsyncMock(return_value=[fake_search]),
        ),
    ):
        events = [
            ev
            async for ev in stream_agent_events(
                message="Explore this doc",
                thread_id="stream-tool-thread-1",
                user_id="alice",
                agent_config=cfg,
                checkpointer=InMemorySaver(),
            )
        ]

    kinds = [ev.event for ev in events]
    assert "reasoning" in kinds
    assert "tool_call_start" in kinds
    assert "tool_call_end" in kinds
    assert kinds.count("token") == 2
    assert kinds[-1] == "end"

    start_ev = next(ev for ev in events if ev.event == "tool_call_start")
    assert start_ev.data["name"] == "fake_search"
    assert start_ev.data["args"] == {"query": "sprint"}

    end_tool_ev = next(ev for ev in events if ev.event == "tool_call_end")
    assert end_tool_ev.data["status"] == "completed"
    assert "Found result for sprint" in (end_tool_ev.data["preview"] or "")

    tokens = "".join(ev.data["delta"] for ev in events if ev.event == "token")
    assert tokens == "Sprint Plan!"
    assert events[-1].data["response"] == "Sprint Plan!"


@pytest.mark.asyncio
async def test_hydrate_history_consolidates_tool_calls_without_raw_tool_dumps():
    """Persisted history folds AI tool_calls + ToolMessages into one AI message with compact tool metadata."""
    from langchain_core.messages import AIMessage, ToolMessage
    from app.api.v1.endpoints.chat import _hydrate_history_messages

    raw_msgs = [
        HumanMessage(content="check day 15"),
        AIMessage(
            content="Pulling Day 15...",
            tool_calls=[
                {
                    "id": "call_1",
                    "name": "hybrid_document_search",
                    "args": {"query": "day 15 sprint"},
                },
                {
                    "id": "call_2",
                    "name": "read_document_chunks",
                    "args": {"start_chunk": 10, "limit": 5},
                },
            ],
        ),
        ToolMessage(content="GIANT_RAW_RAG_TEXT_DO_NOT_SHOW", tool_call_id="call_1"),
        ToolMessage(content="timeout error", tool_call_id="call_2", status="error"),
        AIMessage(
            content="Day 15 covers the checkpoint.",
            additional_kwargs={"reasoning_content": "Verified day 15."},
        ),
    ]

    hydrated = await _hydrate_history_messages(raw_msgs)
    assert len(hydrated) == 2
    assert hydrated[0].role == "human"
    assert hydrated[1].role == "ai"
    assert hydrated[1].content == "Pulling Day 15...\n\nDay 15 covers the checkpoint."
    assert hydrated[1].reasoning == "Verified day 15."
    assert len(hydrated[1].tool_calls) == 2
    assert hydrated[1].tool_calls[0].name == "hybrid_document_search"
    assert hydrated[1].tool_calls[0].args == {"query": "day 15 sprint"}
    assert hydrated[1].tool_calls[0].status == "completed"
    assert hydrated[1].tool_calls[1].name == "read_document_chunks"
    assert hydrated[1].tool_calls[1].status == "error"
    assert all(m.role != "tool" for m in hydrated)




