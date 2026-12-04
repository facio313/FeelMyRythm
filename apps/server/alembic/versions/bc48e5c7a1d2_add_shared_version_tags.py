"""Add independent classification tags to shared practice versions."""

import sqlalchemy as sa

from alembic import op

revision = "bc48e5c7a1d2"
down_revision = "f159bd680cad"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("shared_practice_versions", sa.Column("tags", sa.JSON, nullable=False, server_default="[]"))
    op.add_column(
        "shared_practice_versions", sa.Column("tag_revision", sa.Integer, nullable=False, server_default="1")
    )


def downgrade() -> None:
    op.drop_column("shared_practice_versions", "tag_revision")
    op.drop_column("shared_practice_versions", "tags")
