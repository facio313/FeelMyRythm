"""Keep the concert A used for a saved accompaniment, including historical 440 Hz versions."""

import sqlalchemy as sa

from alembic import op

revision = "fa51c619d826"
down_revision = "e63a7fb2d941"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "shared_practice_versions",
        sa.Column("concert_a_hz", sa.Integer(), nullable=False, server_default="440"),
    )


def downgrade() -> None:
    op.drop_column("shared_practice_versions", "concert_a_hz")
