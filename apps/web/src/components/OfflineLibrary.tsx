import { Button, Modal } from '@feelmyrythm/ui';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { clearDownloads, listDownloads, type DownloadGroup } from '../lib/localDb';
import { useAsync } from '../lib/useAsync';

const categories: Record<DownloadGroup, string> = {
  scores: '악보 파일·마디 위치·필기',
  tempoMaps: '템포맵',
  logs: '연습 일지·할 일',
};

export function OfflineLibrary({ userId, onCleared }: { userId: string; onCleared?: () => void }) {
  const items = useAsync(async () => listDownloads({ userId }), [userId]);
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<DownloadGroup[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string>();
  const locked = useRef(false);
  async function clear() {
    if (!selection.length || locked.current) return;
    locked.current = true;
    setSaving(true);
    setNotice(undefined);
    try {
      await clearDownloads({ userId }, selection);
      setSelection([]);
      setOpen(false);
      items.reload();
      onCleared?.();
      setNotice('선택한 사본을 이 기기에서 정리했습니다.');
    } catch {
      setNotice('정리하지 못했습니다. 개인 자료는 그대로입니다. 다시 시도해 주세요.');
    } finally {
      locked.current = false;
      setSaving(false);
    }
  }
  return (
    <section className="offline-library" aria-label="현재 계정의 기기 사본">
      <h3>이 기기에서 열 수 있는 프로젝트 자료</h3>
      <p className="subtle">
        마지막으로 받은 읽기 전용 사본입니다. 연결이 돌아오면 서버에서 최신 자료와 권한을
        확인합니다.
      </p>
      {items.loading ? (
        <p role="status">기기 사본을 확인하는 중…</p>
      ) : items.error ? (
        <div>
          <p>기기 사본을 확인할 수 없습니다.</p>
          <Button size="compact" onClick={items.reload}>
            사본 다시 확인
          </Button>
        </div>
      ) : !items.data?.length ? (
        <p>이 계정으로 내려받은 자료가 없습니다.</p>
      ) : (
        <ul>
          {items.data.map(({ id, tempo, scores, journal }) => {
            const piece = encodeURIComponent(id);
            const title = scores[0] || tempo || '연습 일지';
            return (
              <li key={id}>
                <strong>{title}</strong> <small>곡 번호 끝자리 {id.slice(-6)}</small>
                {scores.length > 1 ? <p>{scores.slice(1).join(' · ')}</p> : null}
                <div>
                  {scores.length > 0 ? (
                    <Link className="text-link" to={'/repertoire/' + piece + '/scores'}>
                      악보 {scores.length}개
                    </Link>
                  ) : null}
                  {tempo ? (
                    <Link className="text-link" to={'/?repertoire=' + piece}>
                      템포맵 연습
                    </Link>
                  ) : null}
                  {journal ? (
                    <Link className="text-link" to={'/practice/' + piece}>
                      연습 일지
                    </Link>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {onCleared ? (
        <Button
          variant="secondary"
          onClick={() => {
            setSelection([]);
            setNotice(undefined);
            setOpen(true);
          }}
        >
          내려받은 사본 정리
        </Button>
      ) : null}
      {notice && !open ? <p role="status">{notice}</p> : null}
      {onCleared ? (
        <Modal
          title="이 기기에서 사본 정리"
          open={open}
          onOpenChange={(value) => {
            if (!locked.current) {
              setNotice(undefined);
              setOpen(value);
            }
          }}
          description="현재 계정에서 고른 종류의 프로젝트 사본을 모두 지웁니다. 서버 원본과 개인 자료, 다른 계정의 사본은 유지됩니다. 인터넷에 연결해 다시 받기 전에는 선택한 자료를 오프라인에서 열 수 없습니다."
        >
          <fieldset className="offline-library__choices" disabled={saving}>
            <legend>이 기기에서 지울 사본</legend>
            {(Object.keys(categories) as DownloadGroup[]).map((kind) => (
              <label key={kind}>
                <input
                  type="checkbox"
                  checked={selection.includes(kind)}
                  onChange={(event) =>
                    setSelection(
                      event.currentTarget.checked
                        ? [...selection, kind]
                        : selection.filter((value) => value !== kind),
                    )
                  }
                />
                {categories[kind]}
              </label>
            ))}
          </fieldset>
          {notice ? <p role="alert">{notice}</p> : null}
          <div className="offline-library__actions">
            <Button
              disabled={saving}
              variant="secondary"
              onClick={() => {
                setNotice(undefined);
                setOpen(false);
              }}
            >
              취소
            </Button>
            <Button
              disabled={saving || !selection.length}
              variant="danger"
              onClick={() => void clear()}
            >
              {saving ? '정리 중…' : '선택한 사본 지우기'}
            </Button>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}
