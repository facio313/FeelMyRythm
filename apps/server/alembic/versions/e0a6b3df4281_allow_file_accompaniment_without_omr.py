"""Allow an approved companion file to precede the score's first OMR draft."""

import gzip
import io

import sqlalchemy as sa

from alembic import op

revision = "e0a6b3df4281"
down_revision = "c1389aec54d7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("score_accompaniments") as batch:
        batch.alter_column("draft_job_id", existing_type=sa.String(36), nullable=True)
        batch.alter_column("draft_xml", existing_type=sa.LargeBinary(), nullable=True)


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text("SELECT COUNT(*) FROM score_accompaniments WHERE draft_job_id IS NULL OR draft_xml IS NULL")
    ):
        raise RuntimeError("Cannot downgrade while companion rows without an OMR draft exist.")
    # Before the file format existed, these two tables contained only raw OMR XML or its review envelope.
    # An older reader cannot restore an active or pinned file even if the score also has an OMR draft.
    query = sa.text(
        "SELECT approved_xml FROM score_accompaniments WHERE approved_xml IS NOT NULL "
        "UNION ALL SELECT music_xml FROM practice_accompaniment_sources"
    ).execution_options(yield_per=1)
    with op.get_bind().execute(query) as rows:
        for compressed in rows.scalars():
            with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as stream:
                if stream.read(len(b"\x00FMR-FILE-1\n")) == b"\x00FMR-FILE-1\n":
                    raise RuntimeError("Cannot downgrade while approved or pinned companion files remain.")
    with op.batch_alter_table("score_accompaniments") as batch:
        batch.alter_column("draft_job_id", existing_type=sa.String(36), nullable=False)
        batch.alter_column("draft_xml", existing_type=sa.LargeBinary(), nullable=False)
