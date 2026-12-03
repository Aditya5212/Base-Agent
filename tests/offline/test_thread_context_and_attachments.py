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


