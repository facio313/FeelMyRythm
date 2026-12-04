import { Button } from '@feelmyrythm/ui';
import { assertValidTempoMap } from '@feelmyrythm/core';
import { useRef, useState } from 'react';
import { localDb, type LocalScore } from '../lib/localDb';
import { MUSIC_XML_FILES, musicXmlToTempoMap, readMusicXml } from '../lib/musicxml';
import { parseMusicXmlAccompaniment } from '../lib/musicxml-accompaniment';

export function LocalAccompanimentFile({
  score,
  playing,
  onSave,
}: {
  score: LocalScore;
  playing: boolean;
  onSave: (score: LocalScore) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  async function replace(file: File | null) {
    setSaving(true);
    try {
      if (!file) {
        onSave(await localDb.setLocalScoreAccompaniment(score.id, undefined));
        setNotice('반주 파일 연결을 해제했습니다.');
        return;
      }
      const xml = await readMusicXml(file);
      const notes = parseMusicXmlAccompaniment(xml);
      if (!notes.parts.some((part) => part.measures.some((bar) => bar.notes.length))) {
        throw new Error(
          notes.parts.some((part) => part.hasUnmappedPercussion)
            ? '이 파일의 타악기 음표에 지원되는 MIDI 음색이 연결되어 있지 않습니다.'
            : '이 파일에는 반주로 재생할 음표가 없습니다.',
        );
      }
      const map = !score.tempoMapId ? musicXmlToTempoMap(xml, file.name) : undefined;
      if (map) assertValidTempoMap(map);
      const saved = await localDb.setLocalScoreAccompaniment(
        score.id,
        {
          name: file.name,
          xml: new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' }),
        },
        map,
      );
      onSave(saved);
      setNotice(
        map && saved.tempoMapId === map.id
          ? '반주와 박자표를 함께 연결했습니다.'
          : '현재 템포맵에 반주 파일을 연결했습니다.',
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '반주 파일을 저장하지 못했습니다.');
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
        <Button disabled={saving || playing} onClick={() => void replace(null)}>
          반주 연결 해제
        </Button>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
    </details>
  );
}
