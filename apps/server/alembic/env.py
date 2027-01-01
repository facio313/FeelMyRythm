from __future__ import annotations

from logging.config import fileConfig

from sqlalchemy import engine_from_config, pool

from alembic import context
from app import models  # noqa: F401
from app.config import load_settings
from app.db import Base
from app.migration_backfill import MIGRATION_LOCK, backfill_part_names

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)
# Alembic's ConfigParser treats percent signs in URL-encoded DSNs as interpolation.
config.set_main_option("sqlalchemy.url", load_settings().database_url.replace("%", "%%"))
target_metadata = Base.metadata


def run_migrations_offline() -> None:
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata, compare_type=True)
        with context.begin_transaction():
            if connection.dialect.name == "postgresql":
                # Serialize before Alembic reads or creates its version table.
                # A rollback or interrupted connection releases this database-local lock.
                connection.execute(MIGRATION_LOCK)
            context.run_migrations()
        if connection.dialect.name == "postgresql":
            backfill_part_names(connection)


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
