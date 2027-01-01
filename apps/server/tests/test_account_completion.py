from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import Settings
from app.models import User, utcnow

from .conftest import FakeMailSender, auth, tempo_map
from .test_websocket import _recv_until


def test_restarted_registration_confirms_the_updated_name_across_profile_group_and_room(
    client: TestClient, settings: Settings, mail_sender: FakeMailSender
) -> None:
    address = "new-player@example.com"
    original = "Initial"
    revised = "다시 쓴 이름 🎻"
    confirmed = "확정한 이름 🎻"
    register = "/api/auth/register"
    preview = "/api/auth/email-link"
    first = client.post(register, json={"email": address, "displayName": original})
    assert first.status_code == 201
    delivered = mail_sender.latest_token_for(address)
    old_link = {"kind": "registration", "token": delivered}
    second = client.post(register, json={"email": address.upper(), "displayName": revised})
    assert second.status_code == first.status_code and second.json() == first.json()
    assert client.app.state.mail_delivery_manager.wait_until_idle(2)
    assert len(mail_sender.messages) == 1
    assert client.post(preview, json=old_link).json()["displayName"] == original

    with client.app.state.database.session_factory() as db:
        row = db.scalar(select(User).where(User.email == address))
        assert row is not None
        row.email_verification_sent_at = utcnow() - timedelta(
            seconds=settings.email_verification_resend_seconds + 1
        )
        db.commit()
    accepted = client.post(register, json={"email": address, "displayName": revised})
    assert accepted.status_code == first.status_code and accepted.json() == first.json()
    assert client.app.state.mail_delivery_manager.wait_until_idle(2)
    assert len(mail_sender.messages) == 2
    assert client.post(preview, json=old_link).status_code == 400
    assert mail_sender.messages[-1].display_name == revised
    token = mail_sender.latest_token_for(address)
    assert (
        client.post(preview, json={"kind": "registration", "token": token}).json()["displayName"] == revised
    )
    value = "합주" * 4
    completed = client.post(
        "/api/auth/verify-email",
        json={"token": token, "displayName": confirmed, "password": value, "passwordConfirmation": value},
    )
    assert completed.status_code == 200
    session = completed.json()
    headers = auth(session["accessToken"])
    # The same anonymous acknowledgement for an existing account never changes its name.
    assert client.post(register, json={"email": address, "displayName": original}).json() == first.json()
    assert client.get("/api/users/me", headers=headers).json()["displayName"] == confirmed

    group = client.post("/api/groups", headers=headers, json={"name": "Practice"}).json()["id"]
    project = client.post(f"/api/groups/{group}/projects", headers=headers, json={"name": "Autumn"}).json()[
        "id"
    ]
    song = client.post(
        f"/api/projects/{project}/repertoire", headers=headers, json={"title": "Suite"}
    ).json()["id"]
    tempo = client.put(
        f"/api/repertoire/{song}/tempomap",
        headers=headers,
        json={"expectedRevision": 0, "data": tempo_map(song)},
    )
    assert tempo.status_code == 200
    room = client.post("/api/rooms", headers=headers, json={"repertoireId": song}).json()["roomId"]
    for name in (confirmed, "설정에서 고친 이름"):
        if name != confirmed:
            assert (
                client.patch("/api/users/me", headers=headers, json={"displayName": name}).status_code == 200
            )
        members = client.get(f"/api/groups/{group}/members", headers=headers).json()
        assert [entry["displayName"] for entry in members] == [name]
        with client.websocket_connect(f"/ws/rooms/{room}") as ws:
            ws.send_json(
                {
                    "type": "JOIN_ROOM",
                    "requestId": "join",
                    "payload": {"roomId": room, "accessToken": session["accessToken"], "bluetooth": False},
                }
            )
            roster = _recv_until(ws, "ROOM_ROSTER")["payload"]["members"]
            assert [entry["displayName"] for entry in roster] == [name]


@pytest.mark.parametrize("accepted_length", [8, 128])
def test_mail_completion_password_boundaries_match_for_registration_and_reset(
    client: TestClient, mail_sender: FakeMailSender, accepted_length: int
) -> None:
    address = "unicode-player@example.com"
    assert (
        client.post("/api/auth/register", json={"email": address, "displayName": "단원"}).status_code == 201
    )
    for kind in ("verify-email", "reset-password"):
        if kind == "verify-email":
            token = mail_sender.latest_token_for(address)
            start = "한"
        else:
            assert client.post("/api/auth/request-password-reset", json={"email": address}).status_code == 202
            token = mail_sender.latest_password_reset_token_for(address)
            start = "빛"
        for size, match in ((7, True), (129, True), (accepted_length, False), (accepted_length, True)):
            password = (start + "🎻") * (size // 2) + start * (size % 2)
            confirmation = password if match else "다" + password[1:]
            result = client.post(
                "/api/auth/" + kind,
                json={"token": token, "password": password, "passwordConfirmation": confirmation},
            )
            assert result.status_code == (200 if 8 <= size <= 128 and match else 422)
        login = client.post("/api/auth/login", json={"email": address, "password": password})
        assert login.status_code == 200 and login.json()["user"]["displayName"] == "단원"
