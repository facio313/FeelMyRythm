"""Preserve unresolved legacy assignees and allow the original metadata lengths."""

import sqlalchemy as sa

from alembic import op

revision = "c3704caf8df1"
down_revision = "ac7227211d38"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if "legacy_assignee" not in {c["name"] for c in inspector.get_columns("todos")}:
        op.add_column("todos", sa.Column("legacy_assignee", sa.String(64), nullable=True))
    if op.get_bind().dialect.name == "postgresql":
        for table, column, width in [("repertoire_items", "title", 255), ("scores", "content_type", 128)]:
            current = next(c for c in inspector.get_columns(table) if c["name"] == column)
            if getattr(current["type"], "length", None) and current["type"].length < width:
                op.alter_column(table, column, type_=sa.String(width))


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT 1 FROM todos WHERE legacy_assignee IS NOT NULL LIMIT 1")):
        raise RuntimeError("Resolve legacy assignees before downgrading")
    op.drop_column("todos", "legacy_assignee")
    # Widened text fields are backwards compatible. Never truncate preserved values.
