const key = 'fmr.invitation.registration.v1';
const routePattern = /^\/session\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const maxAgeMs = 60 * 60 * 1000;

export function registrationInvitation(path: string) {
  return routePattern.test(path) ? { returnId: crypto.randomUUID(), path } : undefined;
}

export function forgetInvitation() {
  try {
    localStorage.removeItem(key);
  } catch {
    // Invitation recovery is optional in private browsing.
  }
}

export function rememberInvitation(
  invitation: ReturnType<typeof registrationInvitation>,
  expiresInSec: number,
) {
  forgetInvitation();
  if (!invitation || !Number.isFinite(expiresInSec) || expiresInSec <= 0) return;
  try {
    const expiresAt = Date.now() + Math.min(maxAgeMs, expiresInSec * 1000);
    localStorage.setItem(key, JSON.stringify({ ...invitation, expiresAt }));
  } catch {
    // The owner can still complete registration and re-open the original link.
  }
}

export function consumeInvitation(verifiedReturnId: string | null | undefined) {
  try {
    const record: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (
      !verifiedReturnId ||
      !record ||
      typeof record !== 'object' ||
      !('returnId' in record) ||
      record.returnId !== verifiedReturnId ||
      !('path' in record) ||
      typeof record.path !== 'string' ||
      !routePattern.test(record.path) ||
      !('expiresAt' in record) ||
      typeof record.expiresAt !== 'number' ||
      record.expiresAt <= Date.now() ||
      record.expiresAt > Date.now() + maxAgeMs
    )
      return;
    return record.path;
  } catch {
    return;
  } finally {
    forgetInvitation();
  }
}
