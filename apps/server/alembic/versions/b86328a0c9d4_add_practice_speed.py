"""store score practice speed independently of the shared tempo map"""

import sqlalchemy as sa

from alembic import op

revision = "b86328a0c9d4"
down_revision = "b718c2d90ea4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "shared_practice_versions",
        sa.Column("practice_speed_percent", sa.Integer(), nullable=False, server_default="100"),
    )


def downgrade() -> None:
    op.drop_column("shared_practice_versions", "practice_speed_percent")
