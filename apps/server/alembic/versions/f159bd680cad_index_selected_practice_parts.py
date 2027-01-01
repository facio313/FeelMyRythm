"""Save selected MusicXML names and the independent beat-click preference."""

import sqlalchemy as sa

from alembic import op
from app.practice_part_names import pinned_part_names

revision = "f159bd680cad"
down_revision = "e0a6b3df4281"
branch_labels = None
depends_on = None


def upgrade() -> None:
    versions = sa.table(
        "shared_practice_versions",
        sa.column("id", sa.String),
        sa.column("source_id", sa.String),
        sa.column("approved_job_id", sa.String),
        sa.column("selected_part_ids", sa.JSON),
        sa.column("selected_part_names", sa.JSON),
    )
    sources = sa.table(
        "practice_accompaniment_sources",
        sa.column("id", sa.String),
        sa.column("job_id", sa.String),
        sa.column("music_xml", sa.LargeBinary),
    )
    op.add_column(
        versions.name, sa.Column("selected_part_names", sa.JSON, nullable=False, server_default="{}")
    )
    op.add_column(
        versions.name, sa.Column("with_beat_clicks", sa.Boolean, nullable=False, server_default=sa.true())
    )
    db = op.get_bind()
    if db.dialect.name == "postgresql":
        # The revision commits before decoding any historical file. env.py
        # resumes from this cursor even if a process exits after the commit.
        op.create_table(
            "fmr_part_name_backfill",
            sa.Column("id", sa.Integer, primary_key=True),
            sa.Column("after_source", sa.String(36), nullable=False),
            sa.Column("after_version", sa.String(36), nullable=False),
        )
        op.execute(sa.text("INSERT INTO fmr_part_name_backfill VALUES (1, '', '')"))
        return
    # Only immutable sources referenced by the version in this database are eligible.
    # Stream a single compressed source at a time, even when many versions share one file.
    source_query = sa.select(sources).execution_options(yield_per=1)
    with db.execute(source_query) as source_rows:
        for source_id, job_id, packed in source_rows:
            names = pinned_part_names(job_id, packed)
            if not names:
                continue
            versions_query = (
                sa.select(versions.c.id, versions.c.selected_part_ids)
                .where(versions.c.source_id == source_id, versions.c.approved_job_id == job_id)
                .execution_options(yield_per=100)
            )
            with db.execute(versions_query) as rows:
                for version_id, parts in rows:
                    selected = {pid: names[pid] for pid in parts if pid in names}
                    if selected:
                        db.execute(
                            versions.update()
                            .where(versions.c.id == version_id)
                            .values(selected_part_names=selected)
                        )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.execute(sa.text("DROP TABLE IF EXISTS fmr_part_name_backfill"))
    op.drop_column("shared_practice_versions", "with_beat_clicks")
    op.drop_column("shared_practice_versions", "selected_part_names")
