"""Modular RAG research tools covering Exploitation (precision facts & knowledge graphs)
and Exploration (agent-driven multi-query parallel hybrid search).

Designed for 3-tier reusability:
1. Chatbot Level: Directly callable in multi-turn chat sessions (/api/v1/chat)
2. Agent Node Level: Declaratively bound via AgentConfig.tools in Agent Builder
3. Workflow Engine Level: Executable inside StateGraph tool_call and retrieve nodes

Tenant Security:
Every factory accepts user_id at construction and closes over it.
The LLM-callable tool parameters never expose user_id or workspace paths.
"""

from __future__ import annotations

import logging
from typing import Literal
import uuid

from langchain_core.tools import BaseTool, tool
from sqlalchemy import func, select

import app.core.database as database_module
from app.core.rag.factory import get_provider
from app.core.rag.protocols import RetrievalQuery
from app.core.rag.workspace import thread_workspace, user_workspace
from app.core.rag_config import get_rag_config
from app.models.document import Document as OrmDocument, DocumentChunk, DocumentStatus
from app.services.multi_query import multi_query_hybrid_search
from app.services.retrieval_service import query_graph_rag_dual_layer
from app.services.retriever import hybrid_search

logger = logging.getLogger(__name__)

# ---- Constants -----------------------------------------------------------

DEFAULT_CHUNK_READ_LIMIT = 10  # Default page size for sequential document exploration
MAX_CHUNK_READ_LIMIT = 20  # Caps single tool response tokens to avoid context overflow


# ---------------------------------------------------------------------------
# Exploitation Tool 1: Hybrid Document Search (PGVector + PostgreSQL FTS + RRF)
# ---------------------------------------------------------------------------

def make_hybrid_search_tool(
    user_id: str,
    thread_id: str | None = None,
    selected_document_ids: list[str] | None = None,
) -> BaseTool:
    """Returns a hybrid_document_search tool pre-bound to *user_id*, *thread_id*, and *selected_document_ids*.

    Targeted precision retrieval combining Dense vector search with Sparse keyword FTS via RRF.
    Best for finding specific factual answers, code references, numbers, or exact quotes for a single query.
    """

    @tool
    async def hybrid_document_search(
        query: str,
        preset: Literal["high_precision", "balanced", "high_recall"] = "balanced",
        top_k: int = 5,
    ) -> str:
        """Searches user uploaded documents and knowledge base using Hybrid Search (PGVector HNSW Dense + PostgreSQL Full-Text Sparse + Reciprocal Rank Fusion).

        Use this tool whenever you need targeted, factual information, technical specifications, documentation,
        or exact citations for a specific question or topic.

        Args:
            query: The natural language search question or keyword query.
            preset: Retrieval strategy ('high_precision', 'balanced', or 'high_recall').
            top_k: Maximum number of relevant passages to return.

        Returns:
            Formatted passages with source citations and section headers.
        """
        try:
            rag_cfg = get_rag_config(preset)
            search_kwargs: dict[str, object] = {
                "query": query,
                "config": rag_cfg,
                "filter_dict": {"user_id": user_id},
                "thread_id": thread_id,
            }
            if selected_document_ids:
                search_kwargs["selected_document_ids"] = list(selected_document_ids)
            fused_docs = await hybrid_search(**search_kwargs)  # type: ignore[arg-type]
            if not fused_docs:
                return f"No relevant documents found in knowledge base for query: '{query}'."

            selected_docs = fused_docs[:top_k]
            results: list[str] = []
            for idx, doc in enumerate(selected_docs, 1):
                filename = doc.metadata.get("filename") or doc.metadata.get("source") or "Document"
                headers = [v for k, v in doc.metadata.items() if k.startswith("header_")]
                section_str = f" | Section: {' > '.join(headers)}" if headers else ""
                results.append(f"[Source {idx}: {filename}{section_str}]\n{doc.page_content.strip()}")

            return "\n\n---\n\n".join(results)
        except Exception as exc:
            logger.error("hybrid_document_search failed: %s", exc, exc_info=True)
            return f"Error executing hybrid search: {exc}"

    return hybrid_document_search


# ---------------------------------------------------------------------------
# Exploitation Tool 2: Knowledge Graph Traversal (LightRAG)
# ---------------------------------------------------------------------------

def make_graph_rag_tool(user_id: str, thread_id: str | None = None) -> BaseTool:
    """Returns a graph_rag_search tool pre-bound to *user_id* and optional *thread_id*.

    Navigates the LightRAG knowledge graph (entities, relations, and communities) stored in PostgreSQL.
    Best for conceptual questions, entity relationship mapping, and multi-hop reasoning.
    """

    @tool
    async def graph_rag_search(
        query: str,
        mode: Literal["mix", "local", "global", "hybrid", "naive"] = "mix",
        top_k: int = 5,
    ) -> str:
        """Explores the user's knowledge graph (entities, relationships, communities, and thematic graphs) extracted from documents using LightRAG.

        Use this tool when answering conceptual questions, tracing relationships between entities, exploring
        system architectures, or generating high-level thematic summaries that span across multiple documents.

        Args:
            query: The conceptual question, entity name, or relational query.
            mode: LightRAG traversal mode ('mix' for integrated local+global, 'local' for neighborhood entities,
                  'global' for thematic relations, 'hybrid', or 'naive').
            top_k: Number of graph entities/chunks to retrieve.

        Returns:
            Formatted graph context including entity descriptions, relationships, and community insights.
        """
        try:
            formatted_context, _ = await query_graph_rag_dual_layer(
                user_id=user_id,
                query=query,
                mode=mode,
                top_k=top_k,
                thread_id=thread_id,
                provider_getter=get_provider,
            )

            if not formatted_context or not formatted_context.strip():
                return f"No graph entities or relationships found in knowledge base for query: '{query}'."

            return formatted_context
        except Exception as exc:
            logger.warning("graph_rag_search tool encountered error: %s", exc, exc_info=True)
            return f"Notice: Knowledge graph traversal unavailable for query '{query}': {exc}"

    return graph_rag_search


# ---------------------------------------------------------------------------
# Exploration Tool: Multi-Query Search (Agent-Provided Queries Array)
# ---------------------------------------------------------------------------

def make_multi_query_search_tool(
    user_id: str,
    thread_id: str | None = None,
    selected_document_ids: list[str] | None = None,
) -> BaseTool:
    """Returns a multi_query_search tool pre-bound to *user_id*, *thread_id*, and *selected_document_ids*.

    Exploration tool that accepts a list of distinct queries from the agent, executes parallel
    hybrid retrievals across all queries, and fuses the results using cross-query RRF.
    """

    @tool
    async def multi_query_search(
        queries: list[str],
        preset: Literal["high_precision", "balanced", "high_recall"] = "balanced",
        top_k: int = 8,
    ) -> str:
        """Explores the knowledge base with multiple complementary search queries simultaneously.

        Provide an array of diverse queries (e.g. synonyms, architectural angles, edge cases, or sub-topics)
        to search in parallel. The results from each query are executed via hybrid search (vector + keyword)
        and fused together using Reciprocal Rank Fusion, with bonuses for documents matching multiple queries.

        Args:
            queries: Array of distinct search queries/perspectives to explore in parallel.
            preset: Retrieval strategy preset ('high_precision', 'balanced', or 'high_recall').
            top_k: Maximum number of fused, deduplicated passages to return.

        Returns:
            Ranked, deduplicated passages annotated with the specific queries that matched each document.
        """
        try:
            cleaned = [q.strip() for q in queries if q and q.strip()]
            if not cleaned:
                return "Error: At least one non-empty query string must be provided in 'queries'."

            mq_kwargs: dict[str, object] = {
                "queries": cleaned,
                "user_id": user_id,
                "preset": preset,
                "top_k_final": top_k,
                "thread_id": thread_id,
            }
            if selected_document_ids:
                mq_kwargs["selected_document_ids"] = list(selected_document_ids)
            fused_docs = await multi_query_hybrid_search(**mq_kwargs)  # type: ignore[arg-type]

            if not fused_docs:
                return (
                    f"No relevant documents found across {len(cleaned)} queries explored:\n"
                    + "\n".join(f"- {q}" for q in cleaned)
                )

            header_section = [
                f"### Multi-Query Exploration Results ({len(cleaned)} queries searched in parallel):",
            ]
            for q in cleaned:
                header_section.append(f"- {q}")

            header_section.append("\n**Ranked & Fused Passages:**\n")

            passages: list[str] = []
            for idx, doc in enumerate(fused_docs, 1):
                filename = doc.metadata.get("filename") or doc.metadata.get("source") or "Document"
                headers = [v for k, v in doc.metadata.items() if k.startswith("header_")]
                section_str = f" | Section: {' > '.join(headers)}" if headers else ""
                matched_qs = doc.metadata.get("matched_queries") or []
                matched_str = f" | Matched Queries: {', '.join(matched_qs)}" if matched_qs else ""
                passages.append(
                    f"[Source {idx}: {filename}{section_str}{matched_str}]\n{doc.page_content.strip()}"
                )

            return "\n".join(header_section) + "\n\n---\n\n".join(passages)
        except Exception as exc:
            logger.error("multi_query_search failed: %s", exc, exc_info=True)
            return f"Error executing multi-query search: {exc}"

    return multi_query_search


def make_read_document_chunks_tool(
    user_id: str,
    thread_id: str | None = None,
    selected_document_ids: list[str] | None = None,
) -> BaseTool:
    """Returns a read_document_chunks tool pre-bound to *user_id* for sequential document inspection."""

    @tool
    async def read_document_chunks(
        document_id: str | None = None,
        start_chunk: int = 0,
        limit: int = DEFAULT_CHUNK_READ_LIMIT,
    ) -> str:
        """Reads sequential ordered chunks of an indexed document so you can explore its full contents page by page.

        Use this tool when the user asks to explore, summarize, or audit an entire document rather than searching one phrase.
        Pass `document_id` (from the Knowledge Base context header). Omit `document_id` to inspect the active selected/thread documents.

        Args:
            document_id: UUID of the document to read. If omitted, reads the first active selected or thread document.
            start_chunk: Zero-based starting chunk index (default 0).
            limit: Number of consecutive chunks to return (1 to 20, default 10).

        Returns:
            Ordered document chunks with indices, total_chunks, section headers, and text.
        """
        clamped_limit = max(1, min(int(limit), MAX_CHUNK_READ_LIMIT))
        clamped_start = max(0, int(start_chunk))

        try:
            async with database_module.AsyncSessionLocal() as session:
                target_doc: OrmDocument | None = None
                if document_id and document_id.strip():
                    try:
                        parsed_id = uuid.UUID(document_id.strip())
                    except ValueError:
                        return f"Invalid document_id '{document_id}'. Expected a valid UUID."
                    res = await session.execute(
                        select(OrmDocument).where(
                            OrmDocument.id == parsed_id,
                            OrmDocument.user_id == user_id,
                        )
                    )
                    target_doc = res.scalar_one_or_none()
                    if not target_doc:
                        return f"Document '{document_id}' was not found or is not accessible."
                else:
                    candidate_uuids: list[uuid.UUID] = []
                    for raw_id in selected_document_ids or []:
                        try:
                            candidate_uuids.append(uuid.UUID(str(raw_id).strip()))
                        except ValueError:
                            continue

                    # Prioritize explicitly selected docs -> thread-local docs -> global docs
                    if candidate_uuids:
                        res = await session.execute(
                            select(OrmDocument)
                            .where(
                                OrmDocument.user_id == user_id,
                                OrmDocument.status == DocumentStatus.INDEXED,
                                OrmDocument.id.in_(candidate_uuids),
                            )
                            .order_by(OrmDocument.created_at.desc())
                            .limit(1)
                        )
                        target_doc = res.scalar_one_or_none()

                    if target_doc is None and thread_id:
                        res = await session.execute(
                            select(OrmDocument)
                            .where(
                                OrmDocument.user_id == user_id,
                                OrmDocument.status == DocumentStatus.INDEXED,
                                OrmDocument.thread_id == thread_id,
                            )
                            .order_by(OrmDocument.created_at.desc())
                            .limit(1)
                        )
                        target_doc = res.scalar_one_or_none()

                    if target_doc is None:
                        res = await session.execute(
                            select(OrmDocument)
                            .where(
                                OrmDocument.user_id == user_id,
                                OrmDocument.status == DocumentStatus.INDEXED,
                                OrmDocument.thread_id.is_(None),
                            )
                            .order_by(OrmDocument.created_at.desc())
                            .limit(1)
                        )
                        target_doc = res.scalar_one_or_none()

                    if not target_doc:
                        return "No indexed documents are available for this thread or user."

                count_res = await session.execute(
                    select(func.count(DocumentChunk.id)).where(
                        DocumentChunk.document_id == target_doc.id
                    )
                )
                total_chunks = int(count_res.scalar_one() or 0)
                if total_chunks == 0:
                    return f'Document "{target_doc.file_name}" ({target_doc.id}) currently has 0 indexed chunks (status={target_doc.status.value}).'

                chunk_res = await session.execute(
                    select(DocumentChunk)
                    .where(DocumentChunk.document_id == target_doc.id)
                    .order_by(DocumentChunk.chunk_index.asc())
                    .offset(clamped_start)
                    .limit(clamped_limit)
                )
                chunks = list(chunk_res.scalars().all())
                if not chunks:
                    return (
                        f'Document "{target_doc.file_name}" ({target_doc.id}) has {total_chunks} total chunks '
                        f"(valid indices 0..{total_chunks - 1}); start_chunk={clamped_start} is past the end."
                    )

                lines = [
                    f'=== Document "{target_doc.file_name}" (id={target_doc.id}) | chunks {chunks[0].chunk_index}..{chunks[-1].chunk_index} of {total_chunks} ==='
                ]
                for chunk in chunks:
                    meta = chunk.metadata_json or {}
                    headers = [str(v) for k, v in meta.items() if str(k).startswith("header_") and v]
                    sec = f" | Section: {' > '.join(headers)}" if headers else ""
                    lines.append(f"[Chunk {chunk.chunk_index}/{total_chunks - 1}{sec}]\n{chunk.content.strip()}")
                return "\n\n---\n\n".join(lines)
        except Exception as exc:
            logger.error("read_document_chunks failed: %s", exc, exc_info=True)
            return f"Error reading document chunks: {exc}"

    return read_document_chunks


# ---------------------------------------------------------------------------
# Factory Aggregators & Lookup Helpers
# ---------------------------------------------------------------------------

def get_user_rag_tools(
    user_id: str,
    thread_id: str | None = None,
    selected_document_ids: list[str] | None = None,
) -> list[BaseTool]:
    """Returns the modular RAG research tools bound to the specified *user_id*, *thread_id*, and *selected_document_ids*.

    Includes:
    - Exploitation: hybrid_document_search, graph_rag_search
    - Exploration: multi_query_search
    """
    return [
        make_hybrid_search_tool(
            user_id=user_id,
            thread_id=thread_id,
            selected_document_ids=selected_document_ids,
        ),
        make_graph_rag_tool(user_id=user_id, thread_id=thread_id),
        make_multi_query_search_tool(
            user_id=user_id,
            thread_id=thread_id,
            selected_document_ids=selected_document_ids,
        ),
    ]


def get_user_rag_tool_map(
    user_id: str,
    thread_id: str | None = None,
    selected_document_ids: list[str] | None = None,
) -> dict[str, BaseTool]:
    """Returns a dictionary mapping tool names and standard aliases to pre-bound tool instances."""
    tools = get_user_rag_tools(
        user_id=user_id,
        thread_id=thread_id,
        selected_document_ids=selected_document_ids,
    )
    read_chunks_tool = make_read_document_chunks_tool(
        user_id=user_id,
        thread_id=thread_id,
        selected_document_ids=selected_document_ids,
    )
    tool_map: dict[str, BaseTool] = {}

    for t in [*tools, read_chunks_tool]:
        tool_map[t.name] = t

    # Helpful aliases for workflow and agent resolution
    hybrid_tool = tool_map.get("hybrid_document_search")
    if hybrid_tool:
        tool_map["hybrid_search"] = hybrid_tool
        tool_map["document_search"] = hybrid_tool
        tool_map["search"] = hybrid_tool

    graph_tool = tool_map.get("graph_rag_search")
    if graph_tool:
        tool_map["lightrag_search"] = graph_tool
        tool_map["graph_search"] = graph_tool

    multi_query_tool = tool_map.get("multi_query_search")
    if multi_query_tool:
        tool_map["multi_query"] = multi_query_tool
        tool_map["multiquery"] = multi_query_tool
        tool_map["parallel_search"] = multi_query_tool

    tool_map["inspect_document"] = read_chunks_tool
    tool_map["read_document"] = read_chunks_tool

    return tool_map
