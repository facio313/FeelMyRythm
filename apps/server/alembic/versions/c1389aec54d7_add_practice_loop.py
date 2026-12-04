"""store an optional finite score practice range"""

import sqlalchemy as sa

from alembic import op

revision = "c1389aec54d7"
down_revision = "b86328a0c9d4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("shared_practice_versions", sa.Column("practice_loop", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("shared_practice_versions", "practice_loop")
