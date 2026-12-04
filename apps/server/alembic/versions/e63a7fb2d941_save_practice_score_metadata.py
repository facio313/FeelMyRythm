"""Preserve the source score's kind and instrument on newly saved group versions."""

import sqlalchemy as sa

from alembic import op

revision = "e63a7fb2d941"
down_revision = "d7c2e91a8b54"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("shared_practice_versions", sa.Column("kind", sa.String(16), nullable=True))
    op.add_column("shared_practice_versions", sa.Column("instrument", sa.String(120), nullable=True))


def downgrade() -> None:
    op.drop_column("shared_practice_versions", "instrument")
    op.drop_column("shared_practice_versions", "kind")
