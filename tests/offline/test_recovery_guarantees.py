"""Regression coverage for queued controls, fencing, and replay identity."""

import asyncio
from contextlib import asynccontextmanager
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.workflow import WorkflowRun
from app.services import workflow_service as svc
from app.services.workflow import tracing


@pytest.mark.asyncio
async def test_replay_identity_survives_uncheckpointed_attempt_but_changes_for_loop():
    events = []
    initial = {"run_id": str(uuid.uuid4()), "variables": {}}
    handler = tracing.wrap_node_with_tracing("action", "tool_call", AsyncMock(return_value={"variables": {}}))
    token = tracing.set_event_hook(events.append)
    try:
        first = await handler(deepcopy(initial))
        await handler(deepcopy(initial))
        await handler({**initial, **first})
    finally:
        tracing.reset_event_hook(token)
    started = [event for event in events if event.event_type == "node_started"]
    assert started[0].invocation_id == started[1].invocation_id
    assert started[2].invocation_id != started[0].invocation_id


@pytest.mark.asyncio
async def test_event_failure_does_not_fall_back_to_uncommitted_execution_transaction():
    execution_db = AsyncMock(spec=AsyncSession)

    @asynccontextmanager
    async def unavailable():
        raise RuntimeError("database unavailable")
        yield

    token = tracing.set_execution_session(execution_db)
    try:
        with patch.object(tracing, "AsyncSessionLocal", unavailable):
            with pytest.raises(tracing.ExecutionObservabilityDegradedError):
                await tracing.record_run_event(run_id=uuid.uuid4())
    finally:
        tracing.reset_execution_session(token)
    execution_db.add.assert_not_called()


@pytest.mark.asyncio
async def test_control_read_failure_fences_worker_before_handler():
    execution_db = AsyncMock(spec=AsyncSession)
    handler = AsyncMock()
    node = tracing.wrap_node_with_tracing("action", "code", handler)

    @asynccontextmanager
    async def unavailable():
        raise RuntimeError("database unavailable")
        yield

    token = tracing.set_execution_session(execution_db)
    try:
        with patch.object(tracing, "AsyncSessionLocal", unavailable):
            with pytest.raises(tracing.WorkerFencedError):
                await node({"run_id": str(uuid.uuid4()), "worker_id": "worker", "generation": 1})
    finally:
        tracing.reset_execution_session(token)
    handler.assert_not_called()


@pytest.mark.asyncio
async def test_finalization_rejects_ownership_change_without_committing():
    now = datetime.now(timezone.utc)
    run = WorkflowRun(
        id=uuid.uuid4(), workflow_id=uuid.uuid4(), user_id="alice", thread_id="test",
        checkpoint_id="workflow:test", definition_snapshot={"nodes": [], "edges": [], "recursion_limit": 25},
        input_data={}, execution_log=[], status="RUNNING", worker_id="first", generation=1,
        execution_started_at=now, consumed_seconds=0.0, lease_expires_at=now + timedelta(seconds=30),
    )
    db = AsyncMock(spec=AsyncSession)
    no_payload = MagicMock()
    no_payload.scalar_one_or_none.return_value = None
    rejected_update = MagicMock()
    rejected_update.scalar_one_or_none.return_value = None
    db.execute.side_effect = [no_payload, rejected_update]
    graph = SimpleNamespace(ainvoke=AsyncMock(return_value={"variables": {}, "node_history": []}))
    with patch.object(svc, "get_checkpointer", AsyncMock(return_value=object())), \
         patch.object(svc.WorkflowCompiler, "compile", return_value=graph), \
         patch.object(svc, "_run_heartbeat_loop", AsyncMock()):
        with pytest.raises(tracing.WorkerFencedError, match="before finalization"):
            await svc.execute_claimed_run(db, run.id, "first", run_instance=run)
    db.commit.assert_not_called()
    sql = str(db.execute.call_args_list[-1].args[0])
    for predicate in ("worker_id", "generation", "status", "lease_expires_at"):
        assert predicate in sql.split("WHERE")[1]


@pytest.mark.asyncio
async def test_periodic_maintenance_runs_both_recovery_operations_and_cancels():
    recovered = asyncio.Event()

    @asynccontextmanager
    async def database():
        yield object()

    retry = AsyncMock()

    async def reconcile(session):
        recovered.set()

    with patch("app.core.database.AsyncSessionLocal", database), \
         patch.object(svc, "retry_pending_dispatches", retry), \
         patch.object(svc, "reconcile_stale_workflow_runs", reconcile):
        task = asyncio.create_task(svc.start_workflow_maintenance(interval_seconds=60))
        try:
            await asyncio.wait_for(recovered.wait(), timeout=1)
            retry.assert_awaited_once()
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


def test_global_maintenance_routes_require_admin():
    from app.api.v1.endpoints.workflows import router
    from app.core.auth import require_admin

    for path in ("/workflows/reconcile-stale", "/workflows/dispatches/retry"):
        route = next(route for route in router.routes if route.path == path)
        assert any(dependency.call is require_admin for dependency in route.dependant.dependencies)


@pytest.mark.asyncio
async def test_five_broker_failures_exhaust_dispatch_and_fail_pending_run():
    from app.models.workflow import WorkflowDispatch
    from app.schemas.workflow import WorkflowRunResponse

    now = datetime.now(timezone.utc)
    run = WorkflowRun(
        id=uuid.uuid4(),
        workflow_id=uuid.uuid4(),
        user_id="alice",
        thread_id="t1",
        checkpoint_id="workflow:test",
        definition_snapshot={"nodes": [], "edges": [], "recursion_limit": 25},
        input_data={},
        execution_log=[],
        status="PENDING",
        consumed_seconds=0.0,
        generation=0,
        next_event_sequence=1,
        created_at=now,
        updated_at=now,
    )
    dispatch = WorkflowDispatch(
        id=uuid.uuid4(),
        run_id=run.id,
        state="PENDING",
        attempt_count=0,
        next_retry_at=now,
    )

    events = []
    token = tracing.set_event_hook(events.append)
    try:
        db = SimpleNamespace(
            add=lambda item: None,
            commit=AsyncMock(),
            refresh=AsyncMock(),
            rollback=AsyncMock(),
            get=AsyncMock(return_value=run),
        )
        with patch("app.tasks.workflow_tasks.execute_workflow_task.kiq", AsyncMock(side_effect=RuntimeError("broker down: amqp://user:secret@broker/vhost"))):
            # Attempt 1 via initial dispatch
            db.execute = AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: dispatch))
            ok = await svc.dispatch_workflow_run(db, run.id)
            assert ok is False
            assert dispatch.attempt_count == 1
            assert dispatch.state == "FAILED"
            assert run.status == "PENDING"

            # Attempts 2..5 via retry_pending_dispatches
            for expected_attempt in (2, 3, 4, 5):
                dispatch.next_retry_at = datetime.now(timezone.utc) - timedelta(seconds=1)
                db.execute = AsyncMock(
                    return_value=SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [dispatch]))
                )
                retried = await svc.retry_pending_dispatches(db, max_retries=5)
                assert retried == []
                assert dispatch.attempt_count == expected_attempt
                if expected_attempt < 5:
                    assert dispatch.state == "FAILED"
                    assert run.status == "PENDING"
                else:
                    assert dispatch.state == "EXHAUSTED"
                    assert run.status == "FAILED"
                    assert run.completed_at is not None
                    assert "5 attempts" in (run.error_message or "")
                    assert "secret" not in (run.error_message or "")
    finally:
        tracing.reset_event_hook(token)

    assert len(events) == 1
    assert events[0].event_type == "dispatch_exhausted"
    assert events[0].status == "failed"
    polled = WorkflowRunResponse.model_validate(run)
    assert polled.status == "FAILED"
    assert "5 attempts" in (polled.error_message or "")


@pytest.mark.asyncio
async def test_dispatch_exhaustion_preserves_cancelled_and_claimed_runs():
    from app.models.workflow import WorkflowDispatch

    for preserved_status in ("CANCELLED", "RUNNING"):
        now = datetime.now(timezone.utc)
        run = WorkflowRun(
            id=uuid.uuid4(),
            workflow_id=uuid.uuid4(),
            user_id="alice",
            thread_id="t1",
            status=preserved_status,
            input_data={},
            execution_log=[],
        )
        dispatch = WorkflowDispatch(
            id=uuid.uuid4(),
            run_id=run.id,
            state="FAILED",
            attempt_count=4,
            next_retry_at=now - timedelta(seconds=1),
        )
        events = []
        token = tracing.set_event_hook(events.append)
        try:
            db = AsyncMock(spec=AsyncSession)
            dispatch_res = MagicMock()
            dispatch_res.scalars.return_value.all.return_value = [dispatch]
            # First execute: initial select; second execute: atomic UPDATE ... WHERE status = 'PENDING' returns None;
            # third execute: stranded sweep finds nothing
            empty_update = MagicMock()
            empty_update.scalar_one_or_none.return_value = None
            stranded_res = MagicMock()
            stranded_res.scalars.return_value.all.return_value = []
            db.execute = AsyncMock(side_effect=[dispatch_res, empty_update, stranded_res])
            db.scalar = AsyncMock(return_value="PENDING")  # Simulate concurrent claim/cancel racing after select

            with patch("app.tasks.workflow_tasks.execute_workflow_task.kiq", AsyncMock(side_effect=RuntimeError("broker down"))):
                await svc.retry_pending_dispatches(db, max_retries=5)

            assert run.status == preserved_status
            assert events == []
            update_sql = str(db.execute.call_args_list[1].args[0])
            assert "workflow_runs.status =" in update_sql
        finally:
            tracing.reset_event_hook(token)


@pytest.mark.asyncio
async def test_dispatch_read_failure_stops_heartbeat_and_leaves_run_recoverable():
    now = datetime.now(timezone.utc)
    # 1. Transient dispatch-read failure when finalization still succeeds: worker catches and finalizes FAILED.
    run_finalized = WorkflowRun(
        id=uuid.uuid4(),
        workflow_id=uuid.uuid4(),
        user_id="alice",
        thread_id="t1",
        checkpoint_id="workflow:test",
        definition_snapshot={"nodes": [], "edges": [], "recursion_limit": 25},
        input_data={},
        execution_log=[],
        status="RUNNING",
        worker_id="worker-1",
        generation=1,
        execution_started_at=now - timedelta(seconds=1),
        lease_expires_at=now + timedelta(seconds=30),
        consumed_seconds=0.0,
    )
    finalized_row = deepcopy(run_finalized)
    finalized_row.status = "FAILED"
    finalized_row.error_message = "dispatch read failed"
    finalized_row.lease_expires_at = None

    final_ok_db = AsyncMock(spec=AsyncSession)
    final_update = MagicMock()
    final_update.scalar_one_or_none.return_value = run_finalized.id
    final_select = MagicMock()
    final_select.scalar_one.return_value = finalized_row
    final_ok_db.execute = AsyncMock(side_effect=[RuntimeError("dispatch read failed"), final_update, final_select])
    hb_loop = AsyncMock()

    with patch.object(svc, "get_checkpointer", AsyncMock(return_value=object())), \
         patch.object(svc.WorkflowCompiler, "compile", return_value=SimpleNamespace()), \
         patch.object(svc, "_run_heartbeat_loop", hb_loop):
        res = await svc.execute_claimed_run(final_ok_db, run_finalized.id, "worker-1", run_instance=run_finalized)

    hb_loop.assert_not_called()
    assert res.status == "FAILED"
    assert res.lease_expires_at is None
    assert "dispatch read failed" in (res.error_message or "")

    # 2. Persistent DB failure preventing finalization: no heartbeat keeps renewing, so sweeper recovers run.
    run = WorkflowRun(
        id=uuid.uuid4(),
        workflow_id=uuid.uuid4(),
        user_id="alice",
        thread_id="t1",
        checkpoint_id="workflow:test",
        definition_snapshot={"nodes": [], "edges": [], "recursion_limit": 25},
        input_data={},
        execution_log=[],
        status="RUNNING",
        worker_id="worker-1",
        generation=1,
        execution_started_at=now - timedelta(seconds=60),
        lease_expires_at=now - timedelta(seconds=5),
        consumed_seconds=0.0,
    )
    db = AsyncMock(spec=AsyncSession)
    db.execute = AsyncMock(side_effect=RuntimeError("dispatch read failed"))
    hb_loop.reset_mock()

    with patch.object(svc, "get_checkpointer", AsyncMock(return_value=object())), \
         patch.object(svc.WorkflowCompiler, "compile", return_value=SimpleNamespace()), \
         patch.object(svc, "_run_heartbeat_loop", hb_loop):
        with pytest.raises(RuntimeError, match="dispatch read failed"):
            await svc.execute_claimed_run(db, run.id, "worker-1", run_instance=run)

    hb_loop.assert_not_called()

    recon_db = SimpleNamespace(add=lambda item: None, commit=AsyncMock())
    stale_res = MagicMock()
    stale_res.scalars.return_value.all.return_value = [run]
    seq_res = MagicMock()
    seq_res.scalar.return_value = 0
    recon_db.execute = AsyncMock(side_effect=[stale_res, seq_res])
    with patch("app.services.workflow.tracing.record_run_event", AsyncMock()):
        recovered = await svc.reconcile_stale_workflow_runs(recon_db, threshold_seconds=0)
    assert recovered == [run.id]
    assert run.status == "FAILED"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure_kind",
    ["timeout", "read_error"],
)
async def test_side_effecting_http_post_runs_once_and_preserves_uncertain_outcome(failure_kind: str):
    import httpx
    from app.models.tool import Tool
    from app.models.workflow import WorkflowToolInvocation
    from app.services.tool_registry import ToolRegistry
    from app.services.workflow.nodes.tool_call import build_tool_call_node

    write_tool = Tool(
        id=uuid.uuid4(),
        user_id="alice",
        version=1,
        name="create_charge",
        description="Charges an external account",
        type="api",
        config={
            "method": "POST",
            "url_template": "https://payments.example.com/charges",
            "retry_count": 2,
            "is_idempotent": False,
        },
        input_schema={"type": "object", "properties": {"amount": {"type": "integer"}}},
    )
    compiled = ToolRegistry.compile_tool(write_tool, cache=False)

    stored_invocations: dict[str, WorkflowToolInvocation] = {}

    class FakeInvSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def execute(self, stmt):
            sql = str(stmt)
            if "INSERT INTO workflow_tool_invocations" in sql:
                params = stmt.compile().params
                key = params["idempotency_key"]
                if key not in stored_invocations:
                    stored_invocations[key] = WorkflowToolInvocation(
                        id=params["id"],
                        run_id=params["run_id"],
                        node_id=params["node_id"],
                        logical_occurrence=params["logical_occurrence"],
                        idempotency_key=key,
                        status=params["status"],
                        tool_name=params["tool_name"],
                        arguments_json=params["arguments_json"],
                    )
                return MagicMock()
            if "SELECT workflow_tool_invocations" in sql:
                key = next(iter(stored_invocations.keys()), None)
                return MagicMock(scalar_one_or_none=lambda: stored_invocations.get(key))
            if "UPDATE workflow_tool_invocations" in sql:
                params = stmt.compile().params
                key = params["idempotency_key_1"]
                inv = stored_invocations.get(key)
                if inv is None:
                    return MagicMock(scalar_one_or_none=lambda: None)
                if "status_1" in params and inv.status != params["status_1"]:
                    return MagicMock(scalar_one_or_none=lambda: None)
                inv.status = params["status"]
                if "error_message" in params:
                    inv.error_message = params["error_message"]
                return MagicMock(scalar_one_or_none=lambda: inv.id)
            return MagicMock()

        async def commit(self):
            return None

    received_writes = []

    async def fake_recipient_records_write_then_fails(self, **kwargs):
        received_writes.append(kwargs)
        if failure_kind == "timeout":
            raise httpx.ReadTimeout("timed out after applying write")
        raise httpx.ReadError("connection reset reading write response")

    handler = build_tool_call_node(
        "charge_node",
        {
            "tool_name": "create_charge",
            "input_mapping": {"amount": 500},
            "output_variable": "charge_res",
            "retry_count": 2,
            "catch_errors": True,
        },
    )
    run_id = str(uuid.uuid4())
    state = {"run_id": run_id, "user_id": "alice", "variables": {}, "node_history": []}

    with patch("app.core.database.AsyncSessionLocal", side_effect=lambda: FakeInvSession()), \
         patch.object(ToolRegistry, "resolve_tools", AsyncMock(return_value=[compiled])), \
         patch("httpx.AsyncClient.request", new=fake_recipient_records_write_then_fails):
        first = await handler(deepcopy(state))

        assert len(received_writes) == 1
        inv = next(iter(stored_invocations.values()))
        assert inv.status == "uncertain"
        assert first["variables"]["charge_res"]["error"] is True
        assert first["variables"]["charge_res"]["uncertain"] is True
        assert first["variables"]["charge_res"]["outcome_status"] == "uncertain"
        assert first["variables"]["charge_res"]["reconciliation_required"] is True

        # Replay of the same uncheckpointed logical occurrence must refuse without re-calling recipient.
        with pytest.raises(RuntimeError, match="Cannot safely prepare or replay tool invocation"):
            await handler(deepcopy(state))
        assert len(received_writes) == 1


@pytest.mark.asyncio
async def test_readonly_get_and_idempotent_post_permit_automatic_retries():
    import httpx
    from app.models.tool import Tool
    from app.services.tool_registry import ToolRegistry

    scenarios = [
        ("GET", False, {}, None),
        ("POST", True, {}, None),
        ("POST", True, {"x-idempotency-key": "client-lower-123"}, "client-lower-123"),
    ]
    for method, is_idempotent, headers_template, expected_key in scenarios:
        tool = Tool(
            id=uuid.uuid4(),
            user_id="alice",
            version=1,
            name=f"tool_{method}_{is_idempotent}_{len(headers_template)}",
            description="Retryable HTTP tool",
            type="api",
            config={
                "method": method,
                "url_template": "https://api.example.com/resource",
                "headers_template": headers_template,
                "retry_count": 2,
                "is_idempotent": is_idempotent,
            },
            input_schema={"type": "object"},
        )
        compiled = ToolRegistry.compile_tool(tool, cache=False)
        calls = []

        async def flaky_request(self, **kwargs):
            calls.append(kwargs)
            if len(calls) == 1:
                raise httpx.ReadTimeout("transient timeout")
            return httpx.Response(200, json={"ok": True}, headers={"content-type": "application/json"})

        with patch("httpx.AsyncClient.request", new=flaky_request):
            result = await compiled.ainvoke({})
        assert result == {"ok": True}
        assert len(calls) == 2
        if method == "POST":
            keys_per_attempt = [
                [(k, v) for k, v in call["headers"].items() if k.lower() == "x-idempotency-key"]
                for call in calls
            ]
            assert len(keys_per_attempt[0]) == 1
            assert len(keys_per_attempt[1]) == 1
            val1 = keys_per_attempt[0][0][1]
            val2 = keys_per_attempt[1][0][1]
            assert val1 and val1 == val2
            if expected_key is not None:
                assert val1 == expected_key


def test_http_tool_config_rejects_duplicate_case_insensitive_headers():
    from pydantic import ValidationError
    from app.schemas.tool import HttpToolConfig, ToolCreate, ToolType

    with pytest.raises(ValidationError, match="Duplicate HTTP header"):
        HttpToolConfig(
            method="POST",
            url_template="https://api.example.com/resource",
            headers_template={"X-Idempotency-Key": "first", "x-idempotency-key": "second"},
        )

    with pytest.raises(ValidationError, match="Duplicate HTTP header"):
        ToolCreate(
            name="dup_header_tool",
            description="Reject duplicate case-insensitive headers",
            type=ToolType.API,
            config={
                "method": "POST",
                "url_template": "https://api.example.com/resource",
                "headers_template": {"X-Idempotency-Key": "first", "x-idempotency-key": "second"},
            },
        )


@pytest.mark.asyncio
async def test_workflow_research_tools_and_retrieve_node_share_thread_scoping():
    from langchain_core.documents import Document
    from langgraph.checkpoint.memory import InMemorySaver
    from app.core.rag.protocols import RetrievedChunk, RetrievalResult
    from app.core.rag.workspace import thread_workspace, user_workspace
    from app.schemas.workflow import WorkflowRunRequest
    from app.services.workflow.nodes.retrieve import build_retrieve_node
    from app.services.workflow.nodes.tool_call import build_tool_call_node

    corpus = [
        Document(page_content="active thread secret", metadata={"user_id": "alice", "thread_id": "thread-active", "source": "active.pdf", "id": "d1"}),
        Document(page_content="customer prefixed thread secret", metadata={"user_id": "alice", "thread_id": "wf_run_customer", "source": "customer.pdf", "id": "d1b"}),
        Document(page_content="other thread secret", metadata={"user_id": "alice", "thread_id": "thread-other", "source": "other.pdf", "id": "d2"}),
        Document(page_content="global company policy", metadata={"user_id": "alice", "source": "global.pdf", "id": "d3"}),
    ]

    def _matches_filter(meta: dict, filt: dict | None) -> bool:
        if not filt:
            return True
        if "$and" in filt:
            return all(_matches_filter(meta, sub) for sub in filt["$and"])
        if "$or" in filt:
            return any(_matches_filter(meta, sub) for sub in filt["$or"])
        for field, cond in filt.items():
            if field.startswith("$"):
                continue
            if isinstance(cond, dict):
                if "$eq" in cond and meta.get(field) != cond["$eq"]:
                    return False
                if "$exists" in cond:
                    exists = field in meta and meta[field] is not None
                    if exists != cond["$exists"]:
                        return False
        return True

    async def fake_search(query: str, top_k: int, collection_name: str, filter_dict: dict | None = None):
        return [(Document(page_content=d.page_content, metadata=dict(d.metadata)), 0.9) for d in corpus if _matches_filter(d.metadata, filter_dict)]

    async def fake_get_provider(provider_name: str, workspace):
        async def _query(req):
            if workspace == thread_workspace("alice", "thread-active"):
                matched = [d for d in corpus if d.metadata.get("thread_id") == "thread-active"]
            elif workspace == thread_workspace("alice", "wf_run_customer"):
                matched = [d for d in corpus if d.metadata.get("thread_id") == "wf_run_customer"]
            elif workspace == thread_workspace("alice", "thread-other"):
                matched = [d for d in corpus if d.metadata.get("thread_id") == "thread-other"]
            elif workspace == user_workspace("alice"):
                matched = [d for d in corpus if not d.metadata.get("thread_id")]
            else:
                matched = []
            ctx = "\n".join(d.page_content for d in matched)
            chunks = [RetrievedChunk(chunk_id=d.metadata["id"], content=d.page_content, source="lightrag", metadata=dict(d.metadata)) for d in matched]
            return RetrievalResult(provider="lightrag", query=req.query, context=ctx, chunks=chunks)

        return SimpleNamespace(query=_query)

    retrieve_hybrid = build_retrieve_node("ret_hybrid", {"provider_name": "hybrid", "query_template": "policy", "output_variable": "ret_out"})
    tool_hybrid = build_tool_call_node("tool_hybrid", {"tool_name": "hybrid_document_search", "input_mapping": {"query": "policy"}, "output_variable": "tool_out"})
    retrieve_multi = build_retrieve_node("ret_multi", {"provider_name": "multi_query", "query_template": "policy", "output_variable": "ret_multi_out"})
    tool_multi = build_tool_call_node("tool_multi", {"tool_name": "multi_query_search", "input_mapping": {"queries": ["policy"]}, "output_variable": "tool_multi_out"})
    retrieve_graph = build_retrieve_node("ret_graph", {"provider_name": "lightrag", "query_template": "policy", "output_variable": "ret_graph_out"})
    tool_graph = build_tool_call_node("tool_graph", {"tool_name": "graph_rag_search", "input_mapping": {"query": "policy"}, "output_variable": "tool_graph_out"})

    with patch("app.services.retriever._dense_search", side_effect=fake_search), \
         patch("app.services.retriever._sparse_search", side_effect=fake_search), \
         patch("app.services.retrieval_service.get_provider", side_effect=fake_get_provider), \
         patch("app.services.workflow.nodes.retrieve.get_provider", side_effect=fake_get_provider), \
         patch("app.services.rag_tools.get_provider", side_effect=fake_get_provider):

        # 1. Active ordinary conversation thread: sees active thread + global, excludes other threads
        active_state = {"user_id": "alice", "thread_id": "thread-active", "has_caller_thread": True, "variables": {}}
        rh = (await retrieve_hybrid(deepcopy(active_state)))["variables"]["ret_out"]
        th = (await tool_hybrid(deepcopy(active_state)))["variables"]["tool_out"]
        rm = (await retrieve_multi(deepcopy(active_state)))["variables"]["ret_multi_out"]
        tm = (await tool_multi(deepcopy(active_state)))["variables"]["tool_multi_out"]
        rg = (await retrieve_graph(deepcopy(active_state)))["variables"]["ret_graph_out"]
        tg = (await tool_graph(deepcopy(active_state)))["variables"]["tool_graph_out"]
        for output in (rh, th, rm, tm, rg, tg):
            assert "active thread secret" in output
            assert "global company policy" in output
            assert "other thread secret" not in output
            assert "customer prefixed thread secret" not in output

        # 2. Caller-supplied thread starting with 'wf_run_' (e.g. 'wf_run_customer'): preserved end-to-end
        wf_obj = SimpleNamespace(
            nodes=[
                {"id": "s", "type": "start", "config": {}},
                {"id": "ret_hybrid", "type": "retrieve", "config": {"provider_name": "hybrid", "query_template": "policy", "output_variable": "ret_out"}},
                {"id": "tool_hybrid", "type": "tool_call", "config": {"tool_name": "hybrid_document_search", "input_mapping": {"query": "policy"}, "output_variable": "tool_out"}},
                {"id": "e", "type": "end", "config": {}},
            ],
            edges=[
                {"source": "s", "target": "ret_hybrid"},
                {"source": "ret_hybrid", "target": "tool_hybrid"},
                {"source": "tool_hybrid", "target": "e"},
            ],
            input_schema=None,
            output_schema=None,
            recursion_limit=25,
            version=1,
        )
        run_db = SimpleNamespace(add=lambda item: None, commit=AsyncMock(), refresh=AsyncMock(), rollback=AsyncMock())
        with patch.object(svc, "get_workflow_by_id", AsyncMock(return_value=wf_obj)), \
             patch.object(svc, "get_checkpointer", AsyncMock(return_value=InMemorySaver())):
            caller_run = await svc.execute_workflow(
                run_db,
                uuid.uuid4(),
                "alice",
                WorkflowRunRequest(thread_id="wf_run_customer"),
            )
            assert caller_run.has_caller_thread is True
            assert caller_run.thread_id == "wf_run_customer"
            for out_key in ("ret_out", "tool_out"):
                assert "customer prefixed thread secret" in caller_run.output_data[out_key]
                assert "global company policy" in caller_run.output_data[out_key]
                assert "active thread secret" not in caller_run.output_data[out_key]

            # 3. Run with no conversation thread: has_caller_thread=False and sees ONLY global
            no_thread_run = await svc.execute_workflow(
                run_db,
                uuid.uuid4(),
                "alice",
                WorkflowRunRequest(thread_id=None),
            )
            assert no_thread_run.has_caller_thread is False
            assert no_thread_run.thread_id.startswith("wf_run_")
            for out_key in ("ret_out", "tool_out"):
                assert "global company policy" in no_thread_run.output_data[out_key]
                assert "customer prefixed thread secret" not in no_thread_run.output_data[out_key]
                assert "active thread secret" not in no_thread_run.output_data[out_key]
                assert "other thread secret" not in no_thread_run.output_data[out_key]

        # Direct node calls with caller-supplied 'wf_run_customer' (even without has_caller_thread) & synthetic UUID thread
        prefixed_state = {"user_id": "alice", "thread_id": "wf_run_customer", "variables": {}}
        assert "customer prefixed thread secret" in (await retrieve_graph(deepcopy(prefixed_state)))["variables"]["ret_graph_out"]
        assert "customer prefixed thread secret" in (await tool_graph(deepcopy(prefixed_state)))["variables"]["tool_graph_out"]

        for no_thread_state in (
            {"user_id": "alice", "thread_id": None, "has_caller_thread": False, "variables": {}},
            {"user_id": "alice", "thread_id": f"wf_run_{uuid.uuid4()}", "has_caller_thread": False, "variables": {}},
        ):
            rg_g = (await retrieve_graph(deepcopy(no_thread_state)))["variables"]["ret_graph_out"]
            tg_g = (await tool_graph(deepcopy(no_thread_state)))["variables"]["tool_graph_out"]
            rm_g = (await retrieve_multi(deepcopy(no_thread_state)))["variables"]["ret_multi_out"]
            tm_g = (await tool_multi(deepcopy(no_thread_state)))["variables"]["tool_multi_out"]
            for output in (rg_g, tg_g, rm_g, tm_g):
                assert "global company policy" in output
                assert "active thread secret" not in output
                assert "customer prefixed thread secret" not in output
                assert "other thread secret" not in output
