import { Button } from '@feelmyrythm/ui';
import type { TempoMap } from '@feelmyrythm/core';
import { assertWritableTempoMap } from '../lib/tempoMapRevision';
import { useRef, useState } from 'react';
import { localDb, type LocalScore } from '../lib/localDb';
import { MUSIC_XML_FILES, musicXmlToTempoMap, readMusicXml } from '../lib/musicxml';
import { parseMusicXmlAccompaniment } from '../lib/musicxml-accompaniment';

export function LocalAccompanimentFile({
  score,
  playing,
  onSave,
  onEdit,
}: {
  score: LocalScore;
  playing: boolean;
  onSave: (score: LocalScore) => void;
  onEdit: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [analysis, setAnalysis] = useState<string[]>([]);
  const [undo, setUndo] = useState<{
    source: NonNullable<LocalScore['accompaniment']>;
    revision: string | undefined;
  }>();
  const [candidate, setCandidate] = useState<{
    source: NonNullable<LocalScore['accompaniment']>;
    map: TempoMap | undefined;
    details: string[];
    expected: LocalScore;
  }>();

  async function save(
    source: LocalScore['accompaniment'],
    map: TempoMap | undefined,
    details: string[],
    expected: LocalScore,
    restoring = false,
  ) {
    if (playing) return;
    setSaving(true);
    try {
      const saved = await localDb.setLocalScoreAccompaniment(score.id, source, map, expected);
      setCandidate(undefined);
      setUndo(
        !restoring && score.accompaniment
          ? { source: score.accompaniment, revision: saved.accompanimentRevision }
          : undefined,
      );
      setAnalysis(details);
      onSave(saved);
      setNotice(
        restoring
          ? '이전 반주 파일로 되돌렸습니다.'
          : !source
            ? '반주 파일 연결을 해제했습니다.'
            : map && saved.tempoMapId === map.id
              ? '반주와 박자표를 함께 연결했습니다.'
              : '현재 템포맵에 반주 파일을 연결했습니다.',
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '반주 연결을 저장하지 못했습니다.');
    } finally {
      setSaving(false);
    }
  }

  async function replace(file: File) {
    setSaving(true);
    setNotice('');
    try {
      const xml = await readMusicXml(file);
      const notes = parseMusicXmlAccompaniment(xml);
      if (
        !notes.parts.some((part) =>
          part.measures.some((bar) => bar.notes.some((note) => note.velocity !== 0)),
        )
      )
        throw new Error(
          notes.parts.some((part) => part.hasUnmappedPercussion)
            ? '이 파일의 타악기 음표에 지원되는 MIDI 음색이 연결되어 있지 않습니다.'
            : '이 파일에는 반주로 재생할 음표가 없습니다.',
        );
      const old = score.tempoMapId ? await localDb.getTempoMap(score.tempoMapId) : undefined;
      if (score.tempoMapId && !old)
        throw new Error('연결된 템포맵이 없습니다. 연결을 정리하고 다시 시도하세요.');
      const issues = new Set(notes.warnings);
      const map = old
        ? undefined
        : musicXmlToTempoMap(xml, file.name, (message) => issues.add(message));
      if (map) assertWritableTempoMap(map);
      const tempo = old ?? map;
      const intro = tempo?.sections[0];
      const parts = notes.parts.map((part) => part.name + ' ' + part.measures.length + '마디');
      if (old && notes.parts.some((part) => part.measures.length !== old.totalMeasures))
        issues.add(
          '기존 맵과 반주의 마디 수가 다릅니다. 기존 맵을 유지하며 범위 밖의 마디는 재생하지 않습니다.',
        );
      const details = [
        parts.join(' · '),
        ...(tempo && intro
          ? [
              (old ? '기존' : '새') +
                ' 템포맵 · ' +
                tempo.totalMeasures +
                '마디 · 시작 ' +
                intro.bpm +
                ' BPM · ' +
                intro.timeSignature.num +
                '/' +
                intro.timeSignature.denom,
            ]
          : []),
        ...issues,
      ];
      const source = {
        name: file.name,
        xml: new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' }),
      };
      if (score.accompaniment) {
        try {
          const prior = parseMusicXmlAccompaniment(await score.accompaniment.xml.text());
          details.unshift(
            '이전 반주 · ' +
              prior.parts
                .map((part) => part.name + ' ' + part.measures.length + '마디')
                .join(' · '),
          );
        } catch {
          details.unshift(
            '이전 반주를 분석할 수 없습니다. 저장한 연습 버전과 원본 파일은 유지됩니다.',
          );
        }
        setCandidate({ source, map, details, expected: score });
      } else await save(source, map, details, score);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '반주 파일을 열지 못했습니다.');
    } finally {
      setSaving(false);
      if (input.current) input.current.value = '';
    }
  }
  return (
    <details className="score-accompaniment">
      <summary>반주 파일 {score.accompaniment ? `· ${score.accompaniment.name}` : '연결'}</summary>
      <p>
        이 악보와 같은 곡의 MusicXML 또는 MXL을 연결하면 PDF나 사진을 보면서 파트를 선택해 들을 수
        있습니다.
      </p>
      <p>
        반주 분석은 8,388,608자, 64개 파트와 전체 32,000개 마디까지 지원합니다. 크면 파트별로 나눠
        주세요.
      </p>
      <input
        hidden
        ref={input}
        type="file"
        accept={MUSIC_XML_FILES}
        aria-label="연결할 반주 파일"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void replace(file);
        }}
      />
      <Button disabled={saving || playing} onClick={() => input.current?.click()}>
        {score.accompaniment ? '반주 파일 교체' : '반주 파일 선택'}
      </Button>
      {score.accompaniment ? (
        <Button
          disabled={saving || playing || Boolean(candidate)}
          onClick={() => void save(undefined, undefined, [], score)}
        >
          반주 연결 해제
        </Button>
      ) : null}
      {candidate && (
        <section>
          <h3>{candidate.source.name}으로 교체할까요?</h3>
          <p>저장한 연습 버전은 그대로 유지됩니다.</p>
          <ul>
            {candidate.details.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
          <Button
            disabled={saving || playing}
            onClick={() =>
              void save(
                candidate.source,
                candidate.map,
                candidate.details.slice(1),
                candidate.expected,
              )
            }
          >
            이 파일로 교체
          </Button>
          <Button disabled={saving} onClick={() => setCandidate(undefined)}>
            교체 취소
          </Button>
        </section>
      )}
      {notice ? <p role="status">{notice}</p> : null}
      {!candidate && analysis.length > 0 && (
        <div>
          <ul>
            {analysis.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
          <Button disabled={playing || saving} onClick={onEdit}>
            연결한 템포맵 검토·수정
          </Button>
        </div>
      )}
      {!candidate && undo && undo.revision === score.accompanimentRevision && (
        <Button
          disabled={saving || playing}
          onClick={() => void save(undo.source, undefined, [], score, true)}
        >
          이전 반주로 되돌리기
        </Button>
      )}
    </details>
  );
}
