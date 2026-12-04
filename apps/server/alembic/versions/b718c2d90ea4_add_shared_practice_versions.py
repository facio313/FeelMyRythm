"""shared score practice versions and approved accompaniment snapshots"""

import sqlalchemy as sa

from alembic import op

revision = "b718c2d90ea4"
down_revision = "aa4c932fd127"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "practice_accompaniment_sources",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("score_id", sa.String(36), sa.ForeignKey("scores.id", ondelete="CASCADE"), nullable=False),
        sa.Column("job_id", sa.String(36), nullable=False),
        sa.Column("music_xml", sa.LargeBinary(), nullable=False),
        sa.UniqueConstraint("score_id", "job_id", name="uq_practice_source_score_job"),
    )
    op.create_table(
        "shared_practice_versions",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("score_id", sa.String(36), sa.ForeignKey("scores.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("tempo_map_revision", sa.Integer(), nullable=False),
        sa.Column("start_measure", sa.Integer(), nullable=False),
        sa.Column("with_count_in", sa.Boolean(), nullable=False),
        sa.Column("selected_part_ids", sa.JSON(), nullable=False),
        sa.Column("measure_map", sa.JSON(), nullable=True),
        sa.Column("approved_job_id", sa.String(36), nullable=True),
        sa.Column(
            "source_id",
            sa.String(36),
            sa.ForeignKey("practice_accompaniment_sources.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_shared_practice_versions_score_created", "shared_practice_versions", ["score_id", "created_at"]
    )
    op.create_index("ix_shared_practice_versions_source_id", "shared_practice_versions", ["source_id"])


def downgrade() -> None:
    op.drop_table("shared_practice_versions")
    op.drop_table("practice_accompaniment_sources")
