"""Persist whether workflow run thread_id was caller-supplied or synthesized.

Revision ID: workflow_caller_thread
Revises: workflow_continuations
"""

from alembic import op
import sqlalchemy as sa

revision = "workflow_caller_thread"
down_revision = "workflow_continuations"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "workflow_runs",
        sa.Column("has_caller_thread", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.execute(
        "UPDATE workflow_runs "
        "SET has_caller_thread = ("
        "thread_id IS NOT NULL AND thread_id <> '' AND thread_id <> ('wf_run_' || id::text)"
        ")"
    )


def downgrade():
    op.drop_column("workflow_runs", "has_caller_thread")
