import { Button } from '@feelmyrythm/ui';
import { useContext, useEffect } from 'react';
import { inspectOfflineApp, PwaRuntimeContext, type OfflineFileStatus } from '../lib/offlineApp';
import { useAsync } from '../lib/useAsync';

const states: Record<OfflineFileStatus, string> = {
  'online-only':
    '현재는 인터넷에 연결한 상태에서만 앱을 열 수 있습니다. 브라우저의 앱 파일 저장 기능을 사용할 수 없거나 설치가 끝나지 않았습니다.',
  uncontrolled:
    '아직 이 창에 저장된 앱 파일이 연결되지 않았습니다. 작업을 저장하고 인터넷에 연결한 뒤 이 창을 다시 열어 주세요.',
  incomplete:
    '다시 열 때 필요한 앱 파일이 일부 없습니다. 인터넷에 연결하고 작업을 저장한 뒤 앱을 다시 열어 주세요.',
  unknown:
    '앱 파일 준비 상태를 확인하지 못했습니다. 연결과 사이트 저장소 사용 권한을 확인한 뒤 다시 시도하세요.',
  ready:
    '현재 버전의 실행 파일을 모두 확인했습니다. 브라우저가 저장한 파일을 지우면 다시 연결해야 합니다.',
};

export function OfflineAppStatus() {
  const runtime = useContext(PwaRuntimeContext);
  const { data, loading, reload } = useAsync(() => inspectOfflineApp(runtime), [runtime]);
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    ('standalone' in navigator && navigator.standalone === true);
  useEffect(() => {
    const visible = () => {
      if (!document.hidden) reload();
    };
    const workers = navigator.serviceWorker;
    workers?.addEventListener('controllerchange', reload);
    window.addEventListener('online', reload);
    window.addEventListener('offline', reload);
    window.addEventListener('pageshow', reload);
    document.addEventListener('visibilitychange', visible);
    return () => {
      workers?.removeEventListener('controllerchange', reload);
      window.removeEventListener('online', reload);
      window.removeEventListener('offline', reload);
      window.removeEventListener('pageshow', reload);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [reload]);

  return (
    <div className="stack">
      <h3>앱 파일 · {standalone ? '독립 창' : '브라우저 창'}</h3>
      <p role="status" aria-live="polite">
        {loading ? '이 창의 실행 파일을 확인하고 있습니다.' : states[data ?? 'unknown']}
      </p>
      <Button disabled={loading} onClick={reload}>
        앱 파일 다시 확인
      </Button>
      <details>
        <summary>앱 설치와 다시 열기</summary>
        <p>
          브라우저 메뉴의 앱 설치 또는 공유 메뉴의 홈 화면에 추가를 사용하세요. 지원 환경에서만
          메뉴가 보입니다.
        </p>
        <p>
          인터넷에 연결한 상태에서 아이콘으로 열고, 로그인과 개인 악보·연습 자료를 확인하세요. 일반
          탭과 독립 창은 저장소가 다를 수 있습니다. 비공개 창에서는 창을 모두 닫으면 파일이 사라질
          수 있습니다.
        </p>
        <p>
          연결을 끊기 전에 작업을 저장하고 이 창을 다시 열어 파일과 자료를 각각 확인하세요. 이
          검사는 로그인이나 악보별 저장 상태를 확인하지 않습니다.
        </p>
      </details>
    </div>
  );
}
