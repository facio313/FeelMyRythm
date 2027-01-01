import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registrationInvitation,
  rememberInvitation,
  consumeInvitation,
  forgetInvitation,
} from './registrationReturn';

describe('registration return after accepting a room invitation', () => {
  const path = '/session/11111111-1111-4111-8111-111111111111';
  beforeEach(() => {
    vi.useFakeTimers();
    forgetInvitation();
  });
  afterEach(() => {
    forgetInvitation();
    vi.useRealTimers();
  });
  it('keeps only the approved route and consumes the matching registration once', () => {
    for (const invalid of [
      path + '?token=unused',
      path + '#proof',
      path + '/extra',
      '//example.org' + path,
      '/dashboard',
    ])
      expect(registrationInvitation(invalid)).toBeUndefined();
    const run = registrationInvitation(path)!;
    rememberInvitation(run, 1800);
    expect(consumeInvitation(run.returnId)).toBe(path);
    expect(consumeInvitation(run.returnId)).toBeUndefined();
  });
  it('expires, cancels and discards a different account flow', () => {
    const run = registrationInvitation(path)!;
    rememberInvitation(run, 10);
    vi.advanceTimersByTime(10000);
    expect(consumeInvitation(run.returnId)).toBeUndefined();
    rememberInvitation(run, 1800);
    expect(consumeInvitation('another')).toBeUndefined();
    expect(consumeInvitation(run.returnId)).toBeUndefined();
    rememberInvitation(run, 1800);
    forgetInvitation();
    expect(consumeInvitation(run.returnId)).toBeUndefined();
  });
});
