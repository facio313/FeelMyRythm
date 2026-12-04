"""retain the latest optical score recognition draft and approved accompaniment"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "aa4c932fd127"
down_revision: str | None = "f4c8d1a2b3e5"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "score_accompaniments",
        sa.Column(
            "score_id", sa.String(36), sa.ForeignKey("scores.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("draft_job_id", sa.String(36), nullable=False),
        sa.Column("draft_xml", sa.LargeBinary(), nullable=False),
        sa.Column("approved_job_id", sa.String(36), nullable=True),
        sa.Column("approved_xml", sa.LargeBinary(), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("score_accompaniments")
