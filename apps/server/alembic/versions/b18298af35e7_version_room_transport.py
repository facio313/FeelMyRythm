"""Keep a complete playback snapshot in one durable row."""

import sqlalchemy as sa

from alembic import op

revision = "b18298af35e7"
down_revision = "fa51c619d826"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "practice_sessions", sa.Column("transport_version", sa.Integer(), nullable=False, server_default="0")
    )
    op.add_column(
        "practice_sessions", sa.Column("count_in", sa.Boolean(), nullable=False, server_default=sa.true())
    )
    op.add_column("practice_sessions", sa.Column("expected_end_ns", sa.BigInteger(), nullable=True))


def downgrade() -> None:
    op.drop_column("practice_sessions", "expected_end_ns")
    op.drop_column("practice_sessions", "count_in")
    op.drop_column("practice_sessions", "transport_version")
