import { Button } from '@feelmyrythm/ui';
import { useLayoutEffect, useState } from 'react';
import { Link } from 'react-router-dom';

const storageEvent = 'fmr:storage-full';

export function isStorageFull(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED')
  );
}

export function storageErrorMessage(error: unknown) {
  if (!isStorageFull(error)) return error instanceof Error ? error.message : String(error);
  window.dispatchEvent(new Event(storageEvent));
  return '이 기기의 저장 공간이 부족합니다. 설정의 오프라인 데이터에서 내려받은 사본을 정리한 뒤 다시 시도해 주세요.';
}

export function StoragePressureNotice() {
  const [visible, show] = useState(false);
  useLayoutEffect(() => {
    const warn = () => show(true);
    window.addEventListener(storageEvent, warn);
    return () => window.removeEventListener(storageEvent, warn);
  }, []);
  if (!visible) return null;
  return (
    <aside aria-label="기기 저장 공간 부족" className="storage-pressure">
      <strong>이 기기의 저장 공간이 부족합니다.</strong>
      <span>
        입력한 내용은 먼저 보관하세요. 설정에서 현재 계정이 내려받은 사본만 골라 정리할 수 있습니다.
        개인 원본은 유지됩니다.
      </span>
      <Link className="text-link" to="/settings#offline">
        오프라인 데이터 관리
      </Link>
      <Button variant="ghost" size="compact" onClick={() => show(false)}>
        안내 닫기
      </Button>
    </aside>
  );
}
