import { useEffect, useState } from 'react';
import { ApiError } from './api';

export type PasswordCompletionKind = 'registration' | 'password-reset';

export function authActionError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '이메일 또는 비밀번호를 확인해 주세요.';
    if (error.status === 403)
      return '이 계정으로 작업할 수 없습니다. 로그인 방식과 계정 상태를 확인해 주세요.';
    if (error.status === 409)
      return '이미 다른 계정과 연결된 정보입니다. 기존 로그인 방식으로 다시 접속해 주세요.';
    if (error.status === 429 || error.status === 503)
      return '지금 요청이 많습니다. 잠시 후 다시 시도해 주세요.';
    if (error.status === 422) return '이름, 이메일과 비밀번호의 입력 조건을 확인해 주세요.';
    if (error.status >= 500)
      return '서버에서 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  }
  if (error instanceof DOMException && error.name === 'AbortError')
    return '계정 또는 화면이 변경되어 이전 요청을 취소했습니다.';
  if (error instanceof Error && /[가-힣]/.test(error.message)) return error.message;
  return '요청을 완료하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.';
}

// Only retain email addresses in the component, never in browser storage.
export function useEmailCooldown(kind: PasswordCompletionKind, address: string) {
  const [deadlines, setDeadlines] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  const key = (action: PasswordCompletionKind, email: string) =>
    action + '|' + email.trim().toLowerCase();
  const deadline = deadlines[key(kind, address)] ?? 0;
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  useEffect(() => {
    if (!deadline || deadline <= now) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(1000, deadline - now));
    return () => window.clearTimeout(timer);
  }, [deadline, now]);
  function waitFor(action: PasswordCompletionKind, email: string, delay: number) {
    if (!(delay > 0)) return;
    const from = Date.now();
    setNow(from);
    setDeadlines((previous) => ({ ...previous, [key(action, email)]: from + delay * 1000 }));
  }
  return { seconds, waitFor };
}

export class RegistrationStorageError extends Error {}
