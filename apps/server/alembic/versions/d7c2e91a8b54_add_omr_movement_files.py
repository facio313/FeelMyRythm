"""Keep additional movement files on their originating OMR job."""

import sqlalchemy as sa

from alembic import op

revision = "d7c2e91a8b54"
down_revision = "bc48e5c7a1d2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("omr_draft_jobs", sa.Column("additional_movement_files", sa.LargeBinary, nullable=True))


def downgrade() -> None:
    op.drop_column("omr_draft_jobs", "additional_movement_files")
