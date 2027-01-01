import gzip
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.config import Config
from fastapi.testclient import TestClient

from alembic import command
from app.config import Settings
from app.main import create_app
from app.models import PracticeAccompanimentSource, ScoreAccompaniment, new_id, utcnow

from .conftest import FakeMailSender, auth, ensemble
from .test_accompaniment_files import XML
from .test_scores_logs_musicxml import _uploaded_score


def test_part_names_upgrade_recovers_only_preserved_selected_labels(
    monkeypatch: pytest.MonkeyPatch, settings: Settings
) -> None:
    cfg = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    cfg.set_main_option("script_location", str(Path(__file__).resolve().parents[1] / "alembic"))
    monkeypatch.setenv("FMR_DATABASE_URL", settings.database_url)
    monkeypatch.setenv("FMR_ENVIRONMENT", "test")
    # Only the current schema supports creating users through today's auth API.
    command.upgrade(cfg, "head")
    local = settings.model_copy(update={"auto_create_schema": False})
    with TestClient(create_app(local, mail_sender=FakeMailSender())) as client:
        users = ensemble.__wrapped__(client)
        member = auth(users["member"]["accessToken"])
        group = f"/api/groups/{users['group']['id']}/practice-versions"
        score = _uploaded_score(client, users)["id"]
        db = client.app.state.database
        command.downgrade(cfg, "e0a6b3df4281")
        xml = XML.replace(
            '<score-partwise version="4.0">', '<score-partwise xmlns="urn:example" version="4.0">'
        )
        xml = xml.replace("피아노", "Piano").replace(
            "</part-list>", '<score-part id="P2"><part-name>Voice</part-name></score-part></part-list>'
        )
        with db.session_factory() as session:
            source = PracticeAccompanimentSource(
                score_id=score, job_id="stored", music_xml=gzip.compress(xml.encode())
            )
            session.add(source)
            session.add(
                ScoreAccompaniment(
                    score_id=score,
                    approved_job_id="replacement",
                    approved_xml=gzip.compress(xml.replace("Piano", "Replacement").encode()),
                )
            )
            session.flush()
            old_table = sa.Table(
                "shared_practice_versions", sa.MetaData(), autoload_with=session.connection()
            )
            assert "selected_part_names" not in old_table.c
            for name, job, selected, source_id in [
                ("One", "stored", ["P1"], source.id),
                ("Two", "stored", ["P2", "P3"], source.id),
                ("Withdrawn", "withdrawn", ["P1"], None),
                ("ID only", None, ["P1"], None),
            ]:
                session.execute(
                    old_table.insert().values(
                        id=new_id(),
                        score_id=score,
                        name=name,
                        tempo_map_revision=1,
                        start_measure=1,
                        with_count_in=False,
                        selected_part_ids=selected,
                        approved_job_id=job,
                        source_id=source_id,
                        created_at=utcnow(),
                    )
                )
            session.commit()
        command.upgrade(cfg, "head")
        rows = client.get(group, headers=member).json()["versions"]
        assert {r["name"]: r["selectedPartNames"] for r in rows} == {
            "One": {"P1": "Piano"},
            "Two": {"P2": "Voice"},
            "Withdrawn": {},
            "ID only": {},
        }
        assert [
            r["name"] for r in client.get(group, headers=member, params={"q": "Piano"}).json()["versions"]
        ] == ["One"]
        assert client.get(group, headers=member, params={"q": "Replacement"}).json()["versions"] == []
        assert client.get(group, headers=member).json()["availableTags"] == []
        for row in rows:
            assert (row["tags"], row["tagRevision"]) == ([], 1)
            detail = client.get(f"/api/scores/{score}/practice-versions/{row['id']}", headers=member).json()
            assert detail["withBeatClicks"] is True and detail["withCountIn"] is False
            assert detail["selectedPartIds"] == row["selectedPartIds"]
