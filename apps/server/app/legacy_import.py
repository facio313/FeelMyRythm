"""Frozen contract for the PostgreSQL database before Alembic revision b881b6589baa."""

from __future__ import annotations

from collections import defaultdict

import sqlalchemy as sa

ID = "VARCHAR(32)"
NAME = "VARCHAR(128)"
TIME = "TIMESTAMP WITH TIME ZONE"
EXPECTED = {
    "users": dict(
        id=ID, email="VARCHAR(255)", password_hash=NAME, display_name="VARCHAR(64)", created_at=TIME
    ),
    "groups": dict(id=ID, name=NAME, owner_id=ID),
    "group_members": dict(group_id=ID, user_id=ID, role="VARCHAR(16)"),
    "projects": dict(id=ID, group_id=ID, name=NAME, description="TEXT"),
    "repertoire_items": dict(id=ID, project_id=ID, title="VARCHAR(255)", composer=NAME),
    "tempo_maps": dict(id=ID, repertoire_id=ID, revision="INTEGER", data="JSON", updated_at=TIME),
    "scores": dict(
        id=ID,
        repertoire_id=ID,
        kind="VARCHAR(8)",
        instrument="VARCHAR(64)",
        filename="VARCHAR(255)",
        stored_name="VARCHAR(64)",
        content_type=NAME,
        measure_map="JSON",
        measure_number_offset="INTEGER",
    ),
    "annotations": dict(id=ID, score_id=ID, user_id=ID, scope="VARCHAR(16)", data="JSON", updated_at=TIME),
    "practice_logs": dict(
        id=ID, repertoire_id=ID, user_id=ID, content="TEXT", anchors="JSON", created_at=TIME
    ),
    "todos": dict(id=ID, repertoire_id=ID, content="TEXT", assignee="VARCHAR(64)", done="BOOLEAN"),
    "device_calibrations": dict(id=ID, user_id=ID, device_label=NAME, output_label=NAME, offset_ms="INTEGER"),
}
UNIQUE = {
    "users": {("email",)},
    "tempo_maps": {("repertoire_id",)},
    "annotations": {("score_id", "user_id", "scope")},
    "device_calibrations": {("user_id", "device_label", "output_label")},
}
REFERENCES = {
    "user_id": "users",
    "owner_id": "users",
    "group_id": "groups",
    "project_id": "projects",
    "repertoire_id": "repertoire_items",
    "score_id": "scores",
}


def validate_legacy_layout(connection: sa.Connection) -> None:
    inspector = sa.inspect(connection)
    tables = set(inspector.get_table_names()) - {"alembic_version"}
    if tables != EXPECTED.keys() or connection.dialect.name != "postgresql":
        raise RuntimeError(
            "database contains an unversioned schema that does not match the supported "
            "pre-Alembic FeelMyRythm layout (PostgreSQL only)"
        )
    differences: dict[str, list[str]] = defaultdict(list)
    for name, expected in EXPECTED.items():
        columns = {column["name"]: column for column in inspector.get_columns(name)}
        problems = differences[name]
        problems.extend("unexpected " + key for key in sorted(columns.keys() - expected.keys()))
        problems.extend("missing " + key for key in sorted(expected.keys() - columns.keys()))
        for key in sorted(columns.keys() & expected.keys()):
            col = columns[key]
            actual = col["type"].compile(dialect=connection.dialect)
            if actual != expected[key] or bool(col["nullable"]) != (
                name == "scores" and key == "measure_map"
            ):
                problems.append(f"type or nullability of {key} (expected {expected[key]})")
        pk = ["group_id", "user_id"] if name == "group_members" else ["id"]
        if inspector.get_pk_constraint(name)["constrained_columns"] != pk:
            problems.append("primary key")
        if {tuple(u["column_names"]) for u in inspector.get_unique_constraints(name)} != UNIQUE.get(
            name, set()
        ):
            problems.append("unique constraints")
        references = {
            (tuple(fk["constrained_columns"]), fk["referred_table"], tuple(fk["referred_columns"]))
            for fk in inspector.get_foreign_keys(name)
        }
        if references != {((key,), REFERENCES[key], ("id",)) for key in expected if key in REFERENCES}:
            problems.append("foreign keys")
        if inspector.get_check_constraints(name):
            problems.append("unexpected check constraints")
    diff = "; ".join(f"{name}: {', '.join(parts)}" for name, parts in differences.items() if parts)
    if diff:
        raise RuntimeError(f"Unsupported pre-Alembic layout. Original tables preserved. {diff}")


def validate_legacy_values(connection: sa.Connection) -> None:
    check = connection.execute(
        sa.text("""
        SELECT (SELECT count(*) FROM repertoire_items WHERE length(title)>255),
               (SELECT count(*) FROM scores WHERE length(content_type)>128),
               (SELECT count(*) FROM (SELECT stored_name FROM scores GROUP BY stored_name HAVING count(*)>1) AS shared)
    """)
    ).one()
    if check[0] or check[1]:
        raise RuntimeError("Legacy score fields exceed the supported length. No values truncated.")
    if check[2]:
        raise RuntimeError(
            f"Legacy scores share {check[2]} object key(s). Before upgrading, use "
            "scripts/prepare_legacy_files.py on an isolated local copy. Original tables preserved."
        )
