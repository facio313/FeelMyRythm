from __future__ import annotations

import math
from bisect import bisect_right
from datetime import date, datetime
from typing import Annotated, Any, Literal, TypeVar

from pydantic import (
    UUID4,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    EmailStr,
    Field,
    StringConstraints,
    model_validator,
)
from pydantic.alias_generators import to_camel
from pydantic.json_schema import SkipJsonSchema

NonEmpty = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
Password = Annotated[str, StringConstraints(min_length=8, max_length=128)]


class ApiModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        from_attributes=True,
        extra="forbid",
    )


class UserOut(ApiModel):
    id: str
    email: EmailStr
    display_name: str
    email_verified_at: datetime | None = None
    has_password: bool


DisplayName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class UserUpdate(ApiModel):
    display_name: DisplayName


DeletionReviewId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class DeletionGroup(ApiModel):
    group_id: str
    name: str
    owned: bool
    members: int
    projects: int
    scores: int
    private_annotations: int = 0
    shared_annotations: int = 0
    practice_logs: int = 0
    detached_todos: int = 0


class DeletionReview(ApiModel):
    review_id: DeletionReviewId
    groups: list[DeletionGroup]


class DeletionResolutionIn(ApiModel):
    review_id: DeletionReviewId


class DeletionResolution(ApiModel):
    state: Literal["deleted", "cancelled", "unknown"]


class UserDeleteIn(ApiModel):
    review_id: DeletionReviewId | None = None
    email: EmailStr
    current_password: Annotated[str, StringConstraints(max_length=128)] | None = None
    google_id_token: NonEmpty | None = None
    account_delete_token: NonEmpty | None = None

    @model_validator(mode="after")
    def one_reauthentication_proof(self) -> UserDeleteIn:
        proofs = (self.current_password, self.google_id_token, self.account_delete_token)
        if sum(proof is not None for proof in proofs) > 1:
            raise ValueError("provide only one account deletion proof")
        return self


class RegisterIn(ApiModel):
    return_id: UUID4 | None = None
    email: EmailStr
    display_name: DisplayName


class LoginIn(ApiModel):
    email: EmailStr
    password: str


class GoogleLoginIn(ApiModel):
    id_token: NonEmpty


class RefreshIn(ApiModel):
    refresh_token: NonEmpty


class EmailLinkIn(ApiModel):
    kind: Literal["registration", "password-reset"]
    token: NonEmpty


class EmailLinkPreview(ApiModel):
    return_id: UUID4 | None = None
    user_id: str
    masked_email: str
    display_name: str | None = None


class EmailVerificationCompleteIn(ApiModel):
    display_name: DisplayName | None = None
    token: NonEmpty
    password: Password
    password_confirmation: Password

    @model_validator(mode="after")
    def passwords_match(self) -> EmailVerificationCompleteIn:
        if self.password != self.password_confirmation:
            raise ValueError("password confirmation does not match")
        return self


class EmailVerificationResendIn(ApiModel):
    return_id: UUID4 | None = None
    email: EmailStr


class PasswordResetRequestIn(ApiModel):
    email: EmailStr


class PasswordResetCompleteIn(ApiModel):
    token: NonEmpty
    password: Password
    password_confirmation: Password

    @model_validator(mode="after")
    def passwords_match(self) -> PasswordResetCompleteIn:
        if self.password != self.password_confirmation:
            raise ValueError("password confirmation does not match")
        return self


class EmailVerificationPendingOut(ApiModel):
    email: EmailStr
    expires_in: int
    message: str


class TokenPairOut(ApiModel):
    access_token: str
    refresh_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int
    user: UserOut


class MessageOut(ApiModel):
    message: str


class AuthInventoryOut(ApiModel):
    total_refresh_sessions: int
    active_refresh_sessions: int
    users_with_password: int
    users_with_google_subject: int
    users_with_legacy_credentials: int
    linked_users_with_legacy_credentials: int
    unlinked_users_with_legacy_credentials: int
    legacy_refresh_sessions: int
    stale_refresh_sessions: int


class StorageInventoryOut(ApiModel):
    outstanding: int
    pending_originals: int
    pending_staging: int
    guarded_rechecks: int
    retrying: int
    expired_leases: int
    overdue: int
    oldest_outstanding_seconds: int | None
    last_completed_at: datetime | None


class AuthCleanupOut(ApiModel):
    inventory_before: AuthInventoryOut
    users_cleaned: int
    refresh_sessions_deleted: int
    stale_refresh_sessions_deleted: int
    active_refresh_sessions_deleted: int
    total_refresh_sessions_deleted: int
    remaining_refresh_sessions: int


class AuthCleanupIn(ApiModel):
    confirm_purge_active_refresh_sessions: Literal[True]


Role = Literal["owner", "leader", "member"]
TransportStatus = Literal["idle", "armed", "playing", "stopped"]
ServerMessageType = Literal[
    "JOINED",
    "PONG",
    "TRANSPORT",
    "ROOM_ROSTER",
    "TEMPOMAP_UPDATED",
    "ANNOTATION_JOINED",
    "ANNOTATION_SNAPSHOT",
    "ANNOTATION_EVENT",
    "ANNOTATION_PONG",
    "ERROR",
]


def _reject_null(value: Any) -> Any:
    if value is None:
        raise ValueError("omit an unchanged field instead of setting it to null")
    return value


# A field can be absent from a PATCH body without being nullable in the database.
_PatchField = TypeVar("_PatchField")
PatchValue = Annotated[_PatchField | SkipJsonSchema[None], BeforeValidator(_reject_null)]
GroupName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
ProjectName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=180)]
SongTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
ComposerName = Annotated[str, StringConstraints(strip_whitespace=True, max_length=180)]
InstrumentName = Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]


class GroupCreate(ApiModel):
    name: GroupName
    description: str = ""


class GroupUpdate(ApiModel):
    name: PatchValue[GroupName] = None
    description: PatchValue[str] = None


class GroupOut(ApiModel):
    id: str
    name: str
    description: str
    my_role: Role
    created_at: datetime
    updated_at: datetime


def _normalize_version_tags(value: Any) -> Any:
    if not isinstance(value, list) or not all(isinstance(tag, str) for tag in value):
        return value
    return list(dict.fromkeys(tag for raw in value if (tag := raw.strip())))


# PostgreSQL cannot extract a text value containing NUL from a JSON array.
VersionTag = Annotated[str, StringConstraints(min_length=1, max_length=32, pattern=r"^[^\x00]*$")]
VersionTags = Annotated[list[VersionTag], Field(max_length=8), BeforeValidator(_normalize_version_tags)]


class PracticeVersionTagUpdate(ApiModel):
    tags: VersionTags
    expected_tag_revision: int = Field(ge=1, strict=True)


class GroupPracticeLibraryEntry(ApiModel):
    start_measure: int
    practice_loop: PracticeLoop | None
    practice_speed_percent: int
    created_at: datetime
    has_saved_score_metadata: bool = False
    tags: list[str]
    tag_revision: int
    id: str
    name: str
    project_name: str
    repertoire_id: str
    repertoire_title: str
    score_id: str
    score_filename: str
    kind: Literal["full", "part"]
    instrument: str
    selected_part_ids: list[str]
    selected_part_names: dict[str, str] = Field(default_factory=dict)


class GroupPracticeLibraryPage(ApiModel):
    available_tags: list[str]
    group_name: str
    versions: list[GroupPracticeLibraryEntry]
    next_cursor: str | None


class GroupMemberCreate(ApiModel):
    email: EmailStr
    role: Literal["leader", "member"] = "member"


class GroupMemberUpdate(ApiModel):
    role: Literal["leader", "member"]


class GroupOwnershipTransfer(ApiModel):
    new_owner_id: Annotated[str, StringConstraints(min_length=1, max_length=36)]


class GroupMemberOut(ApiModel):
    user_id: str
    email: EmailStr
    display_name: str
    role: Role
    joined_at: datetime


class ProjectCreate(ApiModel):
    name: ProjectName
    description: str = ""


class ProjectUpdate(ApiModel):
    name: PatchValue[ProjectName] = None
    description: PatchValue[str] = None


class ProjectOut(ApiModel):
    id: str
    group_id: str
    name: str
    description: str
    created_at: datetime
    updated_at: datetime


class RepertoireCreate(ApiModel):
    title: SongTitle
    composer: ComposerName = ""
    notes: str = ""


class RepertoireUpdate(ApiModel):
    title: PatchValue[SongTitle] = None
    composer: PatchValue[ComposerName] = None
    notes: PatchValue[str] = None


class RepertoireOut(ApiModel):
    id: str
    project_id: str
    title: str
    composer: str
    notes: str
    current_tempo_map_revision: int
    score_count: int
    open_todo_count: int
    created_at: datetime
    updated_at: datetime


class RepertoireAccessOut(ApiModel):
    role: Role
    group_id: str


NoteValue = Literal[
    "whole",
    "dottedWhole",
    "half",
    "dottedHalf",
    "quarter",
    "dottedQuarter",
    "eighth",
    "dottedEighth",
    "sixteenth",
    "dottedSixteenth",
    "thirtySecond",
]
NOTE_VALUE_QUARTER_LENGTHS: dict[NoteValue, float] = {
    "whole": 4,
    "dottedWhole": 6,
    "half": 2,
    "dottedHalf": 3,
    "quarter": 1,
    "dottedQuarter": 1.5,
    "eighth": 0.5,
    "dottedEighth": 0.75,
    "sixteenth": 0.25,
    "dottedSixteenth": 0.375,
    "thirtySecond": 0.125,
}


class TempoMapContractModel(ApiModel):
    # Core optional fields are omitted on the wire; nullable inputs remain compatible with old data.
    model_config = ConfigDict(strict=True)


class TempoMapTimeSignature(TempoMapContractModel):
    num: int = Field(ge=1)
    denom: int = Field(ge=1)


class TempoMapTempoChange(TempoMapContractModel):
    type: Literal["rit", "accel", "aTempo"]
    target_bpm: float = Field(gt=0, allow_inf_nan=False)


class TempoMapMeasureTempoChange(TempoMapTempoChange):
    end_measure: int | None = Field(default=None, ge=1, exclude_if=lambda value: value is None)


class TempoMapFermata(TempoMapContractModel):
    extra_beats: float = Field(gt=0, le=16, allow_inf_nan=False)
    beat: int | None = Field(default=None, ge=1, exclude_if=lambda value: value is None)


class TempoMapBreath(TempoMapContractModel):
    duration_sec: float = Field(gt=0, le=300, allow_inf_nan=False)
    count_in: bool


class TempoMapMeasureExpression(TempoMapContractModel):
    measure: int = Field(ge=1)
    tempo_change: TempoMapMeasureTempoChange | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    fermata: TempoMapFermata | None = Field(default=None, exclude_if=lambda value: value is None)
    breath: TempoMapBreath | None = Field(default=None, exclude_if=lambda value: value is None)


class TempoMapSection(TempoMapContractModel):
    id: NonEmpty
    label: str | None = Field(default=None, exclude_if=lambda value: value is None)
    start_measure: int = Field(ge=1)
    end_measure: int = Field(ge=1)
    time_signature: TempoMapTimeSignature
    bpm: float = Field(gt=0)
    beat_unit: NoteValue
    tempo_change: TempoMapTempoChange | None = Field(default=None, exclude_if=lambda value: value is None)
    fermata: TempoMapFermata | None = Field(default=None, exclude_if=lambda value: value is None)
    breath: TempoMapBreath | None = Field(default=None, exclude_if=lambda value: value is None)
    accent_pattern: list[Literal[0, 1, 2]] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    subdivision: Literal[1, 2, 3, 4] | None = Field(default=None, exclude_if=lambda value: value is None)


class TempoMapVoltaEnding(TempoMapContractModel):
    measures: list[int] = Field(min_length=2, max_length=2)
    for_pass: list[int] = Field(min_length=1)


class TempoMapRepeat(TempoMapContractModel):
    type: Literal["repeat"]
    start_measure: int = Field(ge=1)
    end_measure: int = Field(ge=1)
    times: int = Field(ge=1)
    endings: list[TempoMapVoltaEnding] | None = Field(default=None, exclude_if=lambda value: value is None)


class TempoMapDaCapo(TempoMapContractModel):
    type: Literal["dc"]
    at_measure: int = Field(ge=1)
    al_fine: int | None = Field(default=None, ge=1, exclude_if=lambda value: value is None)
    al_coda: bool | None = Field(default=None, exclude_if=lambda value: value is None)


class TempoMapDalSegno(TempoMapContractModel):
    type: Literal["ds"]
    at_measure: int = Field(ge=1)
    segno_measure: int = Field(ge=1)
    al_fine: int | None = Field(default=None, ge=1, exclude_if=lambda value: value is None)
    al_coda: bool | None = Field(default=None, exclude_if=lambda value: value is None)


class TempoMapCoda(TempoMapContractModel):
    type: Literal["coda"]
    to_coda_measure: int = Field(ge=1)
    coda_measure: int = Field(ge=1)


TempoMapJump = Annotated[
    TempoMapRepeat | TempoMapDaCapo | TempoMapDalSegno | TempoMapCoda,
    Field(discriminator="type"),
]


class TempoMapCountIn(TempoMapContractModel):
    measures: Literal[1, 2]
    use_section_meter: Literal[True]


class TempoMapAnacrusis(TempoMapContractModel):
    beats: int = Field(ge=1)


class TempoMapData(TempoMapContractModel):
    id: NonEmpty
    repertoire_item_id: NonEmpty
    revision: int = Field(ge=0)
    total_measures: int = Field(ge=1)
    anacrusis: TempoMapAnacrusis | None = Field(default=None, exclude_if=lambda value: value is None)
    sections: list[TempoMapSection] = Field(min_length=1)
    measure_expressions: list[TempoMapMeasureExpression] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    jumps: list[TempoMapJump]
    count_in: TempoMapCountIn

    @model_validator(mode="after")
    def validate_semantics(self) -> TempoMapData:
        if (
            self.total_measures > 100_000
            or len(self.jumps) > 1024
            or len(self.sections) > 100_000
            or len(self.measure_expressions or []) > 100_000
        ):
            raise ValueError("tempo map exceeds supported input size")
        expected_start = 1
        section_ids: set[str] = set()
        section_beat_counts: list[int] = []
        first_measure_beats: int | None = None
        for section in self.sections:
            if section.id in section_ids:
                raise ValueError("tempo map section ids must be unique")
            section_ids.add(section.id)
            if section.start_measure != expected_start:
                raise ValueError("tempo map sections must be ordered and cover contiguous measures")
            if section.end_measure < section.start_measure or section.end_measure > self.total_measures:
                raise ValueError("tempo map section ranges must stay within totalMeasures")
            if section.time_signature.denom & (section.time_signature.denom - 1):
                raise ValueError("tempo map time-signature denominator must be a power of two")
            if not math.isfinite(section.bpm):
                raise ValueError("tempo map BPM must be finite")
            measure_beats = (
                section.time_signature.num
                * (4 / section.time_signature.denom)
                / NOTE_VALUE_QUARTER_LENGTHS[section.beat_unit]
            )
            if not math.isfinite(measure_beats) or not measure_beats.is_integer():
                raise ValueError("tempo map beatUnit must divide a measure into whole beats")
            beat_count = int(measure_beats)
            section_beat_counts.append(beat_count)
            if first_measure_beats is None:
                first_measure_beats = beat_count
            if section.accent_pattern is not None and len(section.accent_pattern) != beat_count:
                raise ValueError("tempo map accentPattern must match the section beat count")
            self._validate_fermata_beat(section.fermata, section.end_measure, beat_count)
            if section.tempo_change is not None:
                change = section.tempo_change
                if not math.isfinite(change.target_bpm):
                    raise ValueError("tempo map targetBpm must be finite")
                if change.type == "rit" and change.target_bpm >= section.bpm:
                    raise ValueError("rit targetBpm must be lower than bpm")
                if change.type == "accel" and change.target_bpm <= section.bpm:
                    raise ValueError("accel targetBpm must be higher than bpm")
            expected_start = section.end_measure + 1
        if expected_start != self.total_measures + 1:
            raise ValueError("tempo map sections must cover totalMeasures exactly once")
        if (
            self.anacrusis is not None
            and first_measure_beats is not None
            and self.anacrusis.beats >= first_measure_beats
        ):
            raise ValueError("tempo map anacrusis must be shorter than the first measure")

        self._validate_measure_expressions(section_beat_counts)

        repeats: list[TempoMapRepeat] = []
        coda_count = 0
        requires_coda = False
        for jump in self.jumps:
            if isinstance(jump, TempoMapRepeat):
                if jump.end_measure < jump.start_measure or jump.end_measure > self.total_measures:
                    raise ValueError("tempo map repeat range must stay within totalMeasures")
                if len(jump.endings or []) > 1000:
                    raise ValueError("too many tempo map endings")
                repeats.append(jump)
                ending_ranges: list[tuple[int, int]] = []
                for ending in jump.endings or []:
                    start, end = ending.measures
                    if start < jump.start_measure or end > jump.end_measure or end < start:
                        raise ValueError("tempo map volta ending must be inside its repeat")
                    if len(set(ending.for_pass)) != len(ending.for_pass) or any(
                        pass_number < 1 or pass_number > jump.times for pass_number in ending.for_pass
                    ):
                        raise ValueError("tempo map volta ending must reference unique repeat passes")
                    if any(
                        start <= other_end and other_start <= end for other_start, other_end in ending_ranges
                    ):
                        raise ValueError("tempo map volta ending ranges must not overlap")
                    ending_ranges.append((start, end))
                continue
            if isinstance(jump, TempoMapCoda):
                coda_count += 1
                if (
                    jump.to_coda_measure > self.total_measures
                    or jump.coda_measure > self.total_measures
                    or jump.to_coda_measure == jump.coda_measure
                ):
                    raise ValueError("tempo map coda measures must be distinct and in range")
                continue
            if jump.at_measure > self.total_measures:
                raise ValueError("tempo map navigation measure must be in range")
            if jump.al_fine is not None and jump.al_fine > self.total_measures:
                raise ValueError("tempo map Fine measure must be in range")
            if isinstance(jump, TempoMapDalSegno) and jump.segno_measure > self.total_measures:
                raise ValueError("tempo map Segno measure must be in range")
            requires_coda = requires_coda or jump.al_coda is True

        if coda_count > 1:
            raise ValueError("tempo map supports at most one coda directive")
        if requires_coda and coda_count != 1:
            raise ValueError("an alCoda directive requires exactly one coda directive")
        for index, left in enumerate(repeats):
            for right in repeats[index + 1 :]:
                identical = (
                    left.start_measure == right.start_measure and left.end_measure == right.end_measure
                )
                crosses = (
                    left.start_measure < right.start_measure <= left.end_measure < right.end_measure
                    or right.start_measure < left.start_measure <= right.end_measure < left.end_measure
                )
                if identical or crosses:
                    raise ValueError("tempo map repeat ranges must be distinct, disjoint, or nested")
        return self

    def _validate_fermata_beat(self, fermata: TempoMapFermata | None, measure: int, beat_count: int) -> None:
        if fermata is None or fermata.beat is None:
            return
        first_beat = 1
        if measure == 1 and self.anacrusis is not None:
            first_beat = beat_count - self.anacrusis.beats + 1
        if not first_beat <= fermata.beat <= beat_count:
            raise ValueError("tempo map fermata beat must exist in the measure")

    def _validate_measure_expressions(self, section_beat_counts: list[int]) -> None:
        section_starts = [section.start_measure for section in self.sections]
        seen_measures: set[int] = set()
        previous_tempo_end = 0
        previous_target: float | None = None
        for expression in sorted(self.measure_expressions or [], key=lambda item: item.measure):
            measure = expression.measure
            if measure > self.total_measures:
                raise ValueError("tempo map measure expression must stay within totalMeasures")
            if measure in seen_measures:
                raise ValueError("tempo map measure expressions must reference unique measures")
            seen_measures.add(measure)
            section_index = bisect_right(section_starts, measure) - 1
            section = self.sections[section_index]
            beat_count = section_beat_counts[section_index]
            self._validate_fermata_beat(expression.fermata, measure, beat_count)
            change = expression.tempo_change
            if change is None:
                continue
            end_measure = change.end_measure if change.end_measure is not None else measure
            if end_measure < measure or end_measure > self.total_measures:
                raise ValueError("tempo map measure tempo span must stay within totalMeasures")
            if change.type == "aTempo" and change.end_measure is not None:
                raise ValueError("aTempo must omit endMeasure")
            if measure <= previous_tempo_end:
                raise ValueError("tempo map measure tempo spans must not overlap")

            # A completed mark carries until a section starts after its inclusive span.
            if previous_target is not None and section.start_measure <= previous_tempo_end:
                start_bpm = previous_target
            elif section.tempo_change is None:
                start_bpm = section.bpm
            elif section.tempo_change.type == "aTempo":
                start_bpm = section.tempo_change.target_bpm
            else:
                total_beats = (section.end_measure - section.start_measure + 1) * beat_count
                beat_offset = (measure - section.start_measure) * beat_count
                if section.start_measure == 1 and self.anacrusis is not None:
                    missing_beats = beat_count - self.anacrusis.beats
                    total_beats -= missing_beats
                    if measure > 1:
                        beat_offset -= missing_beats
                # Match the core operation order at exact tempo-direction boundaries.
                start_bpm = (
                    section.bpm
                    + ((section.tempo_change.target_bpm - section.bpm) * beat_offset) / total_beats
                )
            if change.type == "rit" and change.target_bpm >= start_bpm:
                raise ValueError("measure rit targetBpm must be lower than the effective starting BPM")
            if change.type == "accel" and change.target_bpm <= start_bpm:
                raise ValueError("measure accel targetBpm must be higher than the effective starting BPM")
            previous_tempo_end = end_measure
            previous_target = change.target_bpm


class TempoMapWrite(ApiModel):
    expected_revision: int = Field(ge=0)
    data: TempoMapData

    @model_validator(mode="after")
    def require_playable_edit(self) -> TempoMapWrite:
        from .tempo_limits import validate_tempo_performance

        validate_tempo_performance(self.data, writing=True)
        return self


class TempoMapRevisionSummary(ApiModel):
    revision: int
    created_at: datetime


class TempoMapOut(ApiModel):
    id: str
    repertoire_id: str
    revision: int
    data: TempoMapData
    created_by_id: str
    created_at: datetime


class RevisionConflictOut(ApiModel):
    detail: str
    expected_revision: int
    actual_revision: int


ScoreKind = Literal["full", "part"]


class ScorePresignIn(ApiModel):
    filename: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
    content_type: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    size_bytes: int = Field(gt=0)
    kind: ScoreKind
    instrument: InstrumentName = ""


class UploadTargetOut(ApiModel):
    score_id: str
    storage_key: str
    upload_url: str
    method: Literal["PUT", "POST"]
    headers: dict[str, str] = Field(default_factory=dict)
    fields: dict[str, str] = Field(default_factory=dict)
    expires_at: datetime


class ScoreCompleteIn(ApiModel):
    size_bytes: int = Field(gt=0)


class ScoreUpdate(ApiModel):
    kind: PatchValue[ScoreKind] = None
    instrument: PatchValue[InstrumentName] = None


class ScoreOut(ApiModel):
    id: str
    repertoire_id: str
    kind: ScoreKind
    instrument: str
    filename: str
    content_type: str
    size_bytes: int | None
    upload_status: Literal["pending", "ready"]
    created_at: datetime
    updated_at: datetime


class DownloadUrlOut(ApiModel):
    url: str
    expires_at: datetime


class MeasureRect(ApiModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    w: float = Field(gt=0, le=1)
    h: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def within_page(self) -> MeasureRect:
        if self.x + self.w > 1 or self.y + self.h > 1:
            raise ValueError("measure rectangle must remain within normalized page bounds")
        return self


class ScoreNoteColumn(ApiModel):
    quarters: float = Field(ge=0, allow_inf_nan=False)
    x: float = Field(ge=0, le=1)


class MeasureRegion(ApiModel):
    layout: Literal["fixed-960"] | None = Field(default=None, exclude_if=lambda value: value is None)
    page: int = Field(ge=1)
    measure_number: int = Field(ge=1)
    rect: MeasureRect
    note_columns: list[ScoreNoteColumn] = Field(
        default_factory=list, max_length=1024, exclude_if=lambda v: not v
    )

    @model_validator(mode="after")
    def ordered_columns(self) -> MeasureRegion:
        for i, column in enumerate(self.note_columns):
            if not self.rect.x - 1e-9 <= column.x <= self.rect.x + self.rect.w + 1e-9:
                raise ValueError("note column must be inside its measure")
            if i and (
                column.quarters <= self.note_columns[i - 1].quarters or column.x < self.note_columns[i - 1].x
            ):
                raise ValueError("note columns must follow written time and position")
        return self


class MeasureMapWrite(ApiModel):
    expected_revision: int = Field(ge=0)
    replace_unmapped: bool = False
    regions: list[MeasureRegion]
    measure_number_offset: int = 0


class MeasureMapOut(ApiModel):
    unmapped_numbers: list[int] = Field(default_factory=list, exclude_if=lambda values: not values)
    id: str
    score_id: str
    revision: int
    regions: list[MeasureRegion]
    measure_number_offset: int
    updated_at: datetime


class ScoreSettingsWrite(ApiModel):
    kind: ScoreKind
    instrument: InstrumentName = ""
    expected_measure_map_revision: int = Field(ge=0)
    regions: list[MeasureRegion]
    measure_number_offset: int = 0


class ScoreSettingsSnapshot(ApiModel):
    omr_enabled: bool = False
    score: ScoreOut
    measure_map: MeasureMapOut | None


class ScoreSettingsOut(ApiModel):
    score: ScoreOut
    measure_map: MeasureMapOut


OmrDraftStatus = Literal["pending", "running", "succeeded", "failed"]


class AccompanimentReview(ApiModel):
    tempo_map_revision: int = Field(ge=0)
    measure_map_revision: int = Field(ge=0)
    # One-based ordinals in this exact XML, independent of long part labels and language.
    checked_parts: list[int] = Field(min_length=1, max_length=256)

    @model_validator(mode="after")
    def valid_positions(self) -> AccompanimentReview:
        if len(set(self.checked_parts)) != len(self.checked_parts) or any(
            position < 1 or position > 256 for position in self.checked_parts
        ):
            raise ValueError("invalid reviewed part numbers")
        return self


class AccompanimentStatus(ApiModel):
    linked_versions: list[str] = Field(default_factory=list, exclude_if=lambda names: not names)
    draft_job_id: str | None
    approved_job_id: str | None


class AccompanimentOut(ApiModel):
    review: AccompanimentReview | None = Field(default=None, exclude_if=lambda value: value is None)
    job_id: str
    music_xml: str
    source_kind: Literal["omr", "file"] = Field(
        default_factory=lambda: "omr", exclude_if=lambda kind: kind == "omr"
    )
    file_name: str | None = Field(default=None, max_length=255, exclude_if=lambda name: name is None)
    trim_measure_overruns: bool = Field(default_factory=bool, exclude_if=lambda trimmed: not trimmed)
    review_messages: list[str] = Field(default_factory=list, exclude_if=lambda messages: not messages)


class AccompanimentApproval(ApiModel):
    review: AccompanimentReview | None = None
    preserve_versions: bool = False
    draft_job_id: str | None
    expected_approved_job_id: str | None
    trim_measure_overruns: bool = Field(default_factory=bool)


class OmrDraftCreate(ApiModel):
    expected_measure_map_revision: int = Field(ge=0)


class OmrDraftOut(ApiModel):
    id: str
    score_id: str
    requested_by_id: str
    expected_measure_map_revision: int
    status: OmrDraftStatus
    regions: list[MeasureRegion]
    warnings: list[str]
    has_additional_movement_files: bool = False
    retained_movement_job_id: str | None = None
    error: str | None
    created_at: datetime
    updated_at: datetime


AnnotationScope = Literal["private", "project"]


class AnnotationPoint(ApiModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class PenAnnotationPayload(ApiModel):
    layout: Literal["fixed-960"] | None = Field(default=None, exclude_if=lambda value: value is None)
    points: list[AnnotationPoint] = Field(min_length=2)


class PositionedAnnotationPayload(ApiModel):
    layout: Literal["fixed-960"] | None = Field(default=None, exclude_if=lambda value: value is None)
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    text: NonEmpty
    anchor_type: Literal["page", "measure"] = "page"


class PenAnnotationData(ApiModel):
    kind: Literal["pen"]
    page: int = Field(ge=1)
    measure_number: int | None = Field(default=None, ge=1)
    payload: PenAnnotationPayload


class TextAnnotationData(ApiModel):
    kind: Literal["text"]
    page: int = Field(ge=1)
    measure_number: int | None = Field(default=None, ge=1)
    payload: PositionedAnnotationPayload

    @model_validator(mode="after")
    def validate_measure_anchor(self) -> TextAnnotationData:
        if self.payload.anchor_type == "measure" and self.measure_number is None:
            raise ValueError("measureNumber is required for a measure anchor")
        return self


class StampAnnotationData(ApiModel):
    kind: Literal["stamp"]
    page: int = Field(ge=1)
    measure_number: int | None = Field(default=None, ge=1)
    payload: PositionedAnnotationPayload

    @model_validator(mode="after")
    def validate_measure_anchor(self) -> StampAnnotationData:
        if self.payload.anchor_type == "measure" and self.measure_number is None:
            raise ValueError("measureNumber is required for a measure anchor")
        return self


AnnotationData = Annotated[
    PenAnnotationData | TextAnnotationData | StampAnnotationData,
    Field(discriminator="kind"),
]


class AnnotationCreate(ApiModel):
    scope: AnnotationScope
    data: AnnotationData


class AnnotationUpdate(ApiModel):
    scope: AnnotationScope | None = None
    expected_revision: int = Field(ge=0)
    data: AnnotationData


class AnnotationOut(ApiModel):
    author_name: str | None = None
    id: str
    score_id: str
    author_id: str
    scope: AnnotationScope
    revision: int
    data: dict[str, Any]
    created_at: datetime
    updated_at: datetime


class JoinAnnotationsPayload(ApiModel):
    repertoire_id: str
    access_token: str


class AnnotationPingPayload(ApiModel):
    nonce: str


class JoinAnnotationsMessage(ApiModel):
    type: Literal["JOIN_ANNOTATIONS"]
    request_id: str | None = None
    payload: JoinAnnotationsPayload


class AnnotationPingMessage(ApiModel):
    type: Literal["ANNOTATION_PING"]
    request_id: str | None = None
    payload: AnnotationPingPayload


AnnotationWsClientMessage = Annotated[
    JoinAnnotationsMessage | AnnotationPingMessage,
    Field(discriminator="type"),
]


class AnnotationJoinedPayload(ApiModel):
    repertoire_id: str
    user_id: str


class AnnotationSnapshotPayload(ApiModel):
    repertoire_id: str
    annotations: list[AnnotationOut]


class AnnotationEventPayload(ApiModel):
    event_id: str
    repertoire_id: str
    operation: Literal["upsert", "delete"]
    annotation_id: str
    revision: int
    scope: AnnotationScope
    author_id: str
    annotation: AnnotationOut | None = None

    @model_validator(mode="after")
    def validate_annotation_shape(self) -> AnnotationEventPayload:
        if self.operation == "upsert" and self.annotation is None:
            raise ValueError("upsert annotation events require annotation")
        if self.operation == "delete" and self.annotation is not None:
            raise ValueError("delete annotation events cannot include annotation")
        return self


class AnnotationPongPayload(ApiModel):
    nonce: str


class AnnotationJoinedServerMessage(ApiModel):
    type: Literal["ANNOTATION_JOINED"]
    request_id: str | None = None
    payload: AnnotationJoinedPayload


class AnnotationSnapshotServerMessage(ApiModel):
    type: Literal["ANNOTATION_SNAPSHOT"]
    request_id: str | None = None
    payload: AnnotationSnapshotPayload


class AnnotationEventServerMessage(ApiModel):
    type: Literal["ANNOTATION_EVENT"]
    request_id: str | None = None
    payload: AnnotationEventPayload


class AnnotationPongServerMessage(ApiModel):
    type: Literal["ANNOTATION_PONG"]
    request_id: str | None = None
    payload: AnnotationPongPayload


class LogAnchor(ApiModel):
    measure_number: int | None = Field(default=None, ge=1)
    score_id: str | None = None
    page: int | None = Field(default=None, ge=1)
    x: float | None = Field(default=None, ge=0, le=1)
    y: float | None = Field(default=None, ge=0, le=1)
    note: str | None = None

    @model_validator(mode="after")
    def validate_anchor_shape(self) -> LogAnchor:
        coordinates = (self.page, self.x, self.y)
        has_any_coordinates = any(value is not None for value in coordinates)
        has_full_position = self.score_id is not None and all(value is not None for value in coordinates)
        if has_any_coordinates and not has_full_position:
            raise ValueError("scoreId, page, x, and y must be provided together")
        if self.measure_number is None and not has_full_position:
            raise ValueError("anchor requires a measureNumber or complete score position")
        return self


class PracticeLogCreate(ApiModel):
    content: NonEmpty
    anchors: list[LogAnchor] = Field(default_factory=list)


class PracticeLogUpdate(ApiModel):
    expected_updated_at: PatchValue[datetime] = None
    content: PatchValue[NonEmpty] = None
    anchors: PatchValue[list[LogAnchor]] = None


class TodoDelete(ApiModel):
    expected_updated_at: datetime


class PracticeLogDelete(ApiModel):
    expected_updated_at: datetime
    expected_todos: dict[str, datetime]


class PracticeLogOut(ApiModel):
    id: str
    repertoire_id: str
    author_id: str
    author_name: str
    content: str
    anchors: list[LogAnchor]
    created_at: datetime
    updated_at: datetime


class TodoCreate(ApiModel):
    content: NonEmpty
    practice_log_id: str | None = None
    assignee_id: str | None = None
    due_date: date | None = None


class TodoUpdate(ApiModel):
    expected_updated_at: PatchValue[datetime] = None
    content: PatchValue[NonEmpty] = None
    assignee_id: str | None = None
    due_date: date | None = None
    done: PatchValue[bool] = None


class TodoOut(ApiModel):
    id: str
    repertoire_id: str
    practice_log_id: str | None
    content: str
    assignee_id: str | None
    legacy_assignee: str | None = None
    assignee_display_name: str | None = None
    due_date: date | None
    done: bool
    created_by_id: str
    created_at: datetime
    updated_at: datetime


class DeviceCalibrationWrite(ApiModel):
    device_fingerprint: NonEmpty
    output_label: NonEmpty
    offset_ms: float = Field(ge=-1000, le=1000)


class DeviceCalibrationOut(ApiModel):
    id: str
    user_id: str
    device_fingerprint: str
    output_label: str
    offset_ms: float
    created_at: datetime
    updated_at: datetime


class RoomCreate(ApiModel):
    request_id: Annotated[str, Field(pattern=r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$")] | None = None
    repertoire_id: str
    tempo_map_revision: Annotated[int, Field(strict=True, gt=0)] | None = None


class RoomOut(ApiModel):
    group_name: str | None = None
    project_name: str | None = None
    repertoire_title: str | None = None
    lead_time_ms: int
    room_id: str
    repertoire_id: str
    leader_id: str
    tempo_map_revision: int
    expires_at: datetime


class PracticeSessionOut(ApiModel):
    id: str
    room_id: str
    repertoire_id: str
    leader_id: str
    tempo_map_revision: int
    status: TransportStatus
    anchor_measure: int | None
    anchor_pass: int | None
    server_start_time_ns: int | None
    created_at: datetime
    updated_at: datetime
    ended_at: datetime | None


class MusicXmlDraftOut(ApiModel):
    title: str | None
    total_measures: int
    anacrusis: TempoMapAnacrusis | None = Field(default=None, exclude_if=lambda value: value is None)
    sections: list[dict[str, Any]]
    jumps: list[dict[str, Any]]
    count_in: dict[str, Any]
    warnings: list[str]


# WebSocket protocol. Every frame is an envelope with a stable type and payload.
class JoinRoomPayload(ApiModel):
    resume_id: Annotated[str, Field(min_length=1, max_length=64)] | None = None
    locally_calibrated: bool = False
    room_id: str
    access_token: str
    calibration_id: str | None = None
    bluetooth: bool = False


class PingPayload(ApiModel):
    t0: int


class TransportCommand(ApiModel):
    expected_version: int = Field(default=0, ge=0, strict=True)


class TimedCommand(TransportCommand):
    duration_ms: Annotated[int, Field(gt=0, le=2_147_483_647, strict=True)] | None = None


class StartPayload(TimedCommand):
    measure: int = Field(ge=1)
    pass_number: int = Field(default=1, alias="pass", ge=1)
    count_in: bool = True


class SeekPayload(TimedCommand):
    measure: int = Field(ge=1)
    pass_number: int = Field(default=1, alias="pass", ge=1)


class ReportRttPayload(ApiModel):
    locally_calibrated: bool | None = Field(default_factory=lambda: None)
    bluetooth: bool | None = Field(default_factory=lambda: None)
    stopped_version: int | None = Field(default=None, ge=0, le=9007199254740991)
    rtt_ms: float = Field(ge=0, le=120_000)


class ReadyPayload(ApiModel):
    ready: bool


class JoinRoomMessage(ApiModel):
    type: Literal["JOIN_ROOM"]
    request_id: str | None = None
    payload: JoinRoomPayload


class PingMessage(ApiModel):
    type: Literal["PING"]
    request_id: str | None = None
    payload: PingPayload


class StartMessage(ApiModel):
    type: Literal["CMD_START"]
    request_id: str | None = None
    payload: StartPayload


class EmptyPayload(ApiModel):
    pass


class StopMessage(ApiModel):
    type: Literal["CMD_STOP"]
    request_id: str | None = None
    payload: TransportCommand = Field(default_factory=TransportCommand)


class SeekMessage(ApiModel):
    type: Literal["CMD_SEEK"]
    request_id: str | None = None
    payload: SeekPayload


class ReportRttMessage(ApiModel):
    type: Literal["REPORT_RTT"]
    request_id: str | None = None
    payload: ReportRttPayload


class ReadyMessage(ApiModel):
    type: Literal["READY"]
    request_id: str | None = None
    payload: ReadyPayload


WsClientMessage = Annotated[
    JoinRoomMessage
    | PingMessage
    | StartMessage
    | StopMessage
    | SeekMessage
    | ReportRttMessage
    | ReadyMessage,
    Field(discriminator="type"),
]


class Anchor(ApiModel):
    measure: int
    pass_number: int = Field(alias="pass")


class LateJoinMetadata(ApiModel):
    server_now_ns: int
    elapsed_ns: int
    strategy: Literal["next-measure-boundary"]


class TransportPayload(ApiModel):
    version: int = 0
    expected_end_ns: int | None = None
    room_id: str
    repertoire_id: str
    tempo_map_revision: int
    status: TransportStatus
    anchor: Anchor | None = None
    server_start_time_ns: int | None = None
    count_in: bool = True
    late_join: LateJoinMetadata | None = None


class RosterMember(ApiModel):
    stopped_version: int | None = None
    user_id: str
    display_name: str
    role: Role
    ready: bool
    rtt_ms: float | None = None
    calibrated: bool
    bluetooth: bool


class PongPayload(ApiModel):
    t0: int
    server_receive_time_ns: int


class FourTimestampPongPayload(PongPayload):
    server_send_time_ns: int


class JoinedPayload(ApiModel):
    output_reports: bool = Field(default_factory=bool)
    stop_receipts: bool = False
    resume_id: str | None = None
    user_id: str
    role: Role


class RevisionPayload(ApiModel):
    repertoire_id: str
    revision: int


class ErrorPayload(ApiModel):
    code: str
    message: str


class RosterPayload(ApiModel):
    # A previous server may omit the counter during a rolling update.
    version: int | None = Field(default_factory=lambda: None, ge=0, le=9_007_199_254_740_991, strict=True)
    members: list[RosterMember]


class JoinedServerMessage(ApiModel):
    type: Literal["JOINED"]
    request_id: str | None = None
    payload: JoinedPayload


class PongServerMessage(ApiModel):
    type: Literal["PONG"]
    request_id: str | None = None
    payload: PongPayload | FourTimestampPongPayload


class TransportServerMessage(ApiModel):
    type: Literal["TRANSPORT"]
    request_id: str | None = None
    payload: TransportPayload


class RosterServerMessage(ApiModel):
    type: Literal["ROOM_ROSTER"]
    request_id: str | None = None
    payload: RosterPayload


class RevisionServerMessage(ApiModel):
    type: Literal["TEMPOMAP_UPDATED"]
    request_id: str | None = None
    payload: RevisionPayload


class ErrorServerMessage(ApiModel):
    type: Literal["ERROR"]
    request_id: str | None = None
    payload: ErrorPayload


WsServerMessage = Annotated[
    JoinedServerMessage
    | PongServerMessage
    | TransportServerMessage
    | RosterServerMessage
    | RevisionServerMessage
    | ErrorServerMessage,
    Field(discriminator="type"),
]


AnnotationWsServerMessage = Annotated[
    AnnotationJoinedServerMessage
    | AnnotationSnapshotServerMessage
    | AnnotationEventServerMessage
    | AnnotationPongServerMessage
    | ErrorServerMessage,
    Field(discriminator="type"),
]


class ServerEnvelope(ApiModel):
    type: ServerMessageType
    request_id: str | None = None
    payload: dict[str, Any]


class PracticeLoop(ApiModel):
    start_measure: int = Field(ge=1, strict=True)
    end_measure: int = Field(ge=1, strict=True)
    times: int = Field(ge=1, le=8, strict=True)

    @model_validator(mode="after")
    def ordered_range(self) -> PracticeLoop:
        if self.end_measure < self.start_measure:
            raise ValueError("loop end must be at or after loop start")
        return self


PartIdentifier = Annotated[str, StringConstraints(min_length=1, max_length=256)]
PartLabel = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]


ConcertAHz = Literal[415, 430, 440, 442, 443]


class SharedPracticeVersionCreate(ApiModel):
    request_id: UUID4 | None = None
    tags: VersionTags = Field(default_factory=list)
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    tempo_map_revision: int = Field(ge=1)
    expected_measure_map_id: str | None = Field(max_length=36)
    expected_measure_map_revision: int = Field(ge=0)
    start_measure: int = Field(ge=1)
    with_count_in: bool
    concert_a_hz: ConcertAHz = 440
    practice_speed_percent: int = Field(default=100, ge=25, le=100, strict=True)
    practice_loop: PracticeLoop | None = None
    with_beat_clicks: bool = Field(default=True, strict=True)
    selected_part_ids: list[PartIdentifier] = Field(max_length=256)
    selected_part_names: dict[PartIdentifier, PartLabel] = Field(default_factory=dict, max_length=256)
    approved_job_id: str | None = Field(default=None, max_length=36)

    @model_validator(mode="after")
    def unique_parts(self) -> SharedPracticeVersionCreate:
        if self.practice_loop and self.start_measure != self.practice_loop.start_measure:
            raise ValueError("start measure must match the practice loop start")
        if len(set(self.selected_part_ids)) != len(self.selected_part_ids):
            raise ValueError("selected parts must be unique")
        if self.selected_part_names.keys() - set(self.selected_part_ids):
            raise ValueError("only selected parts may have display names")
        return self


class SharedPracticeVersionSummary(ApiModel):
    kind: Literal["full", "part"] | None = None
    instrument: str | None = None
    tags: list[str]
    tag_revision: int
    with_beat_clicks: bool = True
    id: str
    name: str
    score_id: str
    tempo_map_revision: int
    start_measure: int
    with_count_in: bool
    concert_a_hz: ConcertAHz = 440
    practice_speed_percent: int = Field(ge=25, le=100)
    practice_loop: PracticeLoop | None = None
    created_at: datetime


class SharedPracticeVersionOut(SharedPracticeVersionSummary):
    selected_part_names: dict[str, str] = Field(default_factory=dict)
    selected_part_ids: list[str]
    measure_map: MeasureMapOut | None
    approved_job_id: str | None
    accompaniment: AccompanimentOut | None
