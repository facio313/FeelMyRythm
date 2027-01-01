import { assertPlayableTempoMap } from '@feelmyrythm/core';
import { Button, Field, Modal } from '@feelmyrythm/ui';
import { Play } from 'lucide-react';
import { useEffectEvent, useLayoutEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { localDb, type LocalTempoMap } from '../lib/localDb';
import { useAsync } from '../lib/useAsync';
import { localPracticeCopy } from '../lib/tempoRehearsal';
import { createDefaultTempoMap } from '../lib/defaultTempoMap';
import { useMetronome } from '../lib/useMetronome';
import { MetronomePerformance } from './MetronomePerformance';

function title(map: LocalTempoMap) {
  return map.name?.trim() || map.sections[0]?.label?.trim() || '이름 없는 맵';
}

export function LocalTempoMaps({
  current,
  dirty,
  onUpdated,
  onClose,
}: {
  current: string | undefined;
  dirty: boolean;
  onUpdated: (map: LocalTempoMap) => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<{
    id: string;
    action: 'rename' | 'delete';
    name: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [request, setRequest] = useState<{ map: LocalTempoMap; withCountIn: boolean }>();
  const [idle] = useState(() => createDefaultTempoMap());
  const [preparing, setPreparing] = useState(false);
  const player = useMetronome(request?.map ?? idle, 'score');
  function play(map: LocalTempoMap) {
    setError('');
    try {
      assertPlayableTempoMap(map);
    } catch {
      setError('재생할 수 없는 맵입니다. 편집기에서 마디와 구간을 확인해 주세요.');
      return;
    }
    let withCountIn = true;
    try {
      withCountIn = localStorage.getItem('fmr.countInEnabled') !== 'false';
    } catch {
      setNotice('예비박 설정을 읽지 못해 곡 설정을 사용합니다.');
    }
    setPreparing(true);
    setRequest({ map, withCountIn });
  }
  const start = useEffectEvent((withCountIn: boolean) => player.start(1, 1, withCountIn));
  // Start after the selected timeline is bound, still within the user's click.
  useLayoutEffect(() => {
    if (!request) return;
    let cancelled = false;
    void start(request.withCountIn)
      .catch((reason: unknown) => {
        if (!cancelled)
          setError(reason instanceof Error ? reason.message : '오디오를 시작하지 못했습니다.');
      })
      .finally(() => {
        if (!cancelled) setPreparing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [request]);
  function stop() {
    player.stop();
    setRequest(undefined);
    setPreparing(false);
  }
  const library = useAsync(() => localDb.listLocalTempoLibrary(), []);
  const rows = library.data?.filter(({ map, linked }) =>
    [title(map), map.id, ...linked]
      .join(' ')
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  function open(path: string) {
    onClose();
    void navigate(path);
  }
  async function commit(map: LocalTempoMap, action: 'rename' | 'delete' | 'copy') {
    setError('');
    setNotice('');
    if (busy) return;
    setBusy(true);
    try {
      if (action === 'delete') {
        await localDb.deleteUnlinkedTempoMap(map.id, map.revision);
        try {
          if (localStorage.getItem('fmr.activeTempoMap') === map.id)
            localStorage.removeItem('fmr.activeTempoMap');
        } catch {
          setError('목록에서 삭제했지만 마지막 선택 기록은 갱신하지 못했습니다.');
        }
        setNotice(title(map) + '을 삭제했습니다.');
        if (current === map.id) {
          open('/editor');
          return;
        }
      } else if (action === 'copy') {
        const copy = localPracticeCopy(map, map.id);
        await localDb.putTempoMap(copy, undefined, null);
        setQuery('');
        setNotice(title(copy) + '을 저장했습니다.');
      } else {
        const name = editing?.name.trim();
        if (!name || name === map.name) return;
        const renamed = { ...map, name, revision: map.revision + 1 };
        await localDb.putTempoMap(renamed, undefined, map.revision);
        if (current === map.id) onUpdated(renamed);
        setQuery('');
        setNotice('이름을 ' + name + '(으)로 바꿨습니다.');
      }
      setEditing(undefined);
      library.reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '맵 목록을 변경하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      title="기기에 저장한 템포맵"
      description="이 기기의 개인 맵만 표시합니다. 원본에 연결된 악보는 사본으로 옮기지 않습니다."
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Field
        label="이름 또는 연결 악보 찾기"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setEditing(undefined);
        }}
      />
      <div className="cluster">
        <Button
          disabled={busy}
          onClick={() => {
            setEditing(undefined);
            setError('');
            library.reload();
          }}
        >
          목록 새로고침
        </Button>
        <Button disabled={busy} onClick={() => open('/editor')}>
          새 맵 만들기
        </Button>
      </div>
      {request && player.playing && (
        <MetronomePerformance
          map={request.map}
          title={title(request.map)}
          player={player}
          onStop={stop}
        />
      )}
      {preparing && !player.playing && <Button onClick={stop}>재생 준비 취소</Button>}
      {(error || player.playbackError) && <p role="alert">{error || player.playbackError}</p>}
      {notice && <p role="status">{notice}</p>}
      {library.loading && <p role="status">저장한 템포맵을 불러오는 중…</p>}
      {library.error && <p role="alert">목록을 열지 못했습니다. {library.error.message}</p>}
      {rows?.length === 0 && (
        <p>{query ? '검색 결과가 없습니다.' : '저장한 개인 맵이 없습니다.'}</p>
      )}
      {rows?.map(({ map, linked }) => {
        const locked = current === map.id && dirty;
        const date = map.updatedAt ? new Date(map.updatedAt).toLocaleString('ko-KR') : '날짜 없음';
        return (
          <section
            className="tempo-library-row"
            key={map.id}
            aria-label={title(map) + ' · ' + map.id.slice(-6)}
          >
            <h3>
              {title(map)} {current === map.id ? '· 편집 중' : ''}
            </h3>
            <p>
              {map.totalMeasures}마디 · 구간 {map.sections.length}개 · 버전 {map.revision} · {date}{' '}
              · {map.id.slice(-6)}
            </p>
            <p>{linked.length ? '연결 악보 · ' + linked.join(', ') : '연결한 악보 없음'}</p>
            {locked && <p>현재 초안을 먼저 저장하면 이름을 바꾸거나 삭제할 수 있습니다.</p>}
            {editing?.id === map.id ? (
              <div className="stack">
                {editing.action === 'rename' ? (
                  <Field
                    label="새 이름"
                    maxLength={120}
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  />
                ) : (
                  <p>이 맵을 이 기기에서 삭제할까요? 삭제 후에는 복구할 수 없습니다.</p>
                )}
                <div className="cluster">
                  <Button disabled={busy} onClick={() => setEditing(undefined)}>
                    취소
                  </Button>
                  <Button
                    disabled={
                      busy ||
                      locked ||
                      (editing.action === 'rename' &&
                        (!editing.name.trim() || editing.name.trim() === map.name))
                    }
                    variant={editing.action === 'delete' ? 'danger' : 'primary'}
                    onClick={() => void commit(map, editing.action)}
                  >
                    {editing.action === 'delete' ? '삭제 확인' : '이름 저장'}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="cluster">
                <Button variant="primary" disabled={busy || preparing} onClick={() => play(map)}>
                  <Play size={16} aria-hidden /> 재생
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => open('/editor/' + encodeURIComponent(map.id) + '?source=local')}
                >
                  편집
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => open('/?tempoMap=' + encodeURIComponent(map.id))}
                >
                  연습
                </Button>
                <Button
                  disabled={busy || locked}
                  onClick={() => setEditing({ id: map.id, action: 'rename', name: title(map) })}
                >
                  이름 변경
                </Button>
                <Button disabled={busy} onClick={() => void commit(map, 'copy')}>
                  저장본 복제
                </Button>
                <Button
                  disabled={busy || locked || linked.length > 0}
                  onClick={() => setEditing({ id: map.id, action: 'delete', name: title(map) })}
                >
                  삭제
                </Button>
              </div>
            )}
            {linked.length > 0 && <small>삭제하려면 악보에서 템포맵 연결을 먼저 해제하세요.</small>}
          </section>
        );
      })}
    </Modal>
  );
}
