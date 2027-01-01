"""Resume the historical PostgreSQL part-label copy after releasing DDL locks."""

from __future__ import annotations

import json

import sqlalchemy as sa

from .practice_part_names import pinned_part_names

MIGRATION_LOCK = sa.text("SELECT pg_advisory_xact_lock(1179472466, 581)")
CHUNK = 128


def backfill_part_names(connection: sa.Connection) -> None:
    # The checkpoint and each chunk commit together. Restarting an upgrade at
    # head still enters this loop after an interruption. No source is rewritten.
    while True:
        with connection.begin():
            connection.execute(MIGRATION_LOCK)
            if not sa.inspect(connection).has_table("fmr_part_name_backfill"):
                return
            cursor = connection.execute(
                sa.text(
                    "SELECT after_source, after_version FROM fmr_part_name_backfill WHERE id=1 FOR UPDATE"
                )
            ).one()
            source = connection.execute(
                sa.text("""
                SELECT s.id, s.job_id, s.music_xml
                FROM practice_accompaniment_sources AS s
                WHERE s.id >= :source
                  AND (s.id > :source OR :version <> '')
                  AND EXISTS (SELECT 1 FROM shared_practice_versions AS v WHERE v.source_id=s.id)
                ORDER BY s.id LIMIT 1
            """),
                {"source": cursor.after_source, "version": cursor.after_version},
            ).first()
            if source is None:
                connection.execute(sa.text("DROP TABLE fmr_part_name_backfill"))
                return
            rows = connection.execute(
                sa.text("""
                SELECT id, selected_part_ids
                FROM shared_practice_versions
                WHERE source_id=:source AND approved_job_id=:job AND id>:last
                  AND CAST(selected_part_names AS jsonb) = CAST('{}' AS jsonb)
                ORDER BY id LIMIT :size
            """),
                {
                    "source": source.id,
                    "job": source.job_id,
                    "last": cursor.after_version if cursor.after_source == source.id else "",
                    "size": CHUNK + 1,
                },
            ).all()
            names = pinned_part_names(source.job_id, source.music_xml) if rows else {}
            changes = []
            for row in rows[:CHUNK]:
                selected = {pid: names[pid] for pid in row.selected_part_ids if pid in names}
                if selected:
                    changes.append(
                        {
                            "names": json.dumps(selected),
                            "id": row.id,
                            "source": source.id,
                            "job": source.job_id,
                        }
                    )
            if changes:
                connection.execute(
                    sa.text("""
                    UPDATE shared_practice_versions SET selected_part_names=CAST(:names AS json)
                    WHERE id=:id AND source_id=:source AND approved_job_id=:job
                      AND CAST(selected_part_names AS jsonb) = CAST('{}' AS jsonb)
                """),
                    changes,
                )
            connection.execute(
                sa.text("""
                UPDATE fmr_part_name_backfill SET after_source=:source,after_version=:last WHERE id=1
            """),
                {"source": source.id, "last": rows[CHUNK - 1].id if len(rows) > CHUNK else ""},
            )
