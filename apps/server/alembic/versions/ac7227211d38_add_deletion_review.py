"""Correlate local account deletion with its scope and recover a lost response."""

import sqlalchemy as sa

from alembic import op

revision = "ac7227211d38"
down_revision = "b18298af35e7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("deletion_review_hash", sa.String(64), nullable=True))
    op.add_column("users", sa.Column("deletion_scope", sa.String(64), nullable=True))
    op.create_index("uq_users_deletion_review_hash", "users", ["deletion_review_hash"], unique=True)


def downgrade() -> None:
    op.drop_index("uq_users_deletion_review_hash", table_name="users")
    op.drop_column("users", "deletion_scope")
    op.drop_column("users", "deletion_review_hash")
