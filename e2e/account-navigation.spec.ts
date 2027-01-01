import { expect, test } from '@playwright/test';

const login = '/feelmyrythm/login';
const api = '**/feelmyrythm/api/auth/';

test('returns keyboard focus after local account steps and announces a failed retry', async ({
  page,
}) => {
  const address = 'reader@example.test';
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const reset = button('비밀번호를 잊으셨나요?');
  const registration = button('처음인가요? 계정 만들기');
  const back = button('로그인으로 돌아가기');
  let registrations = 0;
  let signIns = 0;
  await page.route(api + 'register', (route) => {
    registrations++;
    return route.fulfill({
      headers: { 'Retry-After': '60' },
      json: { email: address, expiresIn: 1800, message: 'Pending' },
    });
  });
  await page.route(api + 'login', (route) => {
    signIns++;
    return route.fulfill({
      status: signIns === 1 ? 503 : 401,
      json: { detail: 'Untranslated detail' },
    });
  });
  await page.goto(login);
  await reset.press('Enter');
  await expect(page.getByLabel('재설정 이메일')).toBeFocused();
  await expect(page).toHaveTitle('비밀번호 재설정 요청 · FeelMyRythm');
  await back.press('Enter');
  await expect(reset).toBeFocused();
  await registration.press('Enter');
  await expect(page).toHaveTitle('계정 만들기 · FeelMyRythm');
  const name = page.getByLabel('이름', { exact: true });
  await expect(name).toBeFocused();
  await name.fill('Reader');
  const email = page.getByLabel('이메일', { exact: true });
  await email.fill(address);
  await email.press('Enter');
  await expect(page.getByRole('heading', { name: '메일을 확인해 주세요' })).toBeFocused();
  await expect(page).toHaveTitle('이메일 확인 · FeelMyRythm');
  await expect(button('인증 메일 다시 보내기')).toBeDisabled();
  await expect(page.getByRole('timer')).toContainText('초');
  await back.press('Enter');
  await expect(registration).toBeFocused();
  await expect(page).toHaveTitle('로그인 · FeelMyRythm');
  expect(registrations).toBe(1);
  await email.fill(address);
  const password = page.getByLabel('비밀번호', { exact: true });
  await password.fill('sample-for-local-ui');
  await password.press('Enter');
  const notice = page.locator('#auth-form-error');
  await expect(notice).toContainText('지금 요청이 많습니다');
  await expect(notice).toBeFocused();
  await button('로그인').press('Enter');
  await expect(notice).toContainText('비밀번호를 확인해 주세요');
  await expect(notice).toBeFocused();
  expect(signIns).toBe(2);
});

test('limits the mail reminder to the visit that consumed the link', async ({ page }) => {
  let previews = 0;
  await page.route(api + 'email-link', (route) => {
    previews++;
    return route.fulfill({
      json: { userId: 'test-player', maskedEmail: 'r***@example.test', displayName: 'Reader' },
    });
  });
  const form = page.getByLabel('새 비밀번호', { exact: true });
  const reminder = page.getByText(/링크는 새로고침 후 복원하지 않습니다/);
  const open = async () => {
    await page.goto(login + '#passwordResetToken=fixture');
    await expect(form).toBeVisible();
    await expect(page).toHaveTitle('새 비밀번호 설정 · FeelMyRythm');
    await expect.poll(() => new URL(page.url()).hash).toBe('');
  };
  await open();
  await page.reload();
  await expect(reminder).toBeVisible();
  await expect(form).toHaveCount(0);
  await page.getByRole('button', { name: '안내 닫기' }).click();
  await page.reload();
  await expect(page.getByRole('heading', { name: '다시 연습을 시작하세요' })).toBeVisible();
  await expect(reminder).toHaveCount(0);
  await open();
  await page.goto('/feelmyrythm/settings');
  await page.goto(login);
  await expect(page.getByRole('heading', { name: '다시 연습을 시작하세요' })).toBeVisible();
  await expect(reminder).toHaveCount(0);
  await open();
  await page.getByRole('button', { name: '취소하고 로그인으로 돌아가기' }).click();
  await page.reload();
  await expect(page.getByRole('heading', { name: '다시 연습을 시작하세요' })).toBeVisible();
  await expect(reminder).toHaveCount(0);
  expect(previews).toBe(3);
  await expect(page).toHaveTitle('로그인 · FeelMyRythm');
  await page.goto(login + '#verificationToken=fixture');
  await expect(form).toBeVisible();
  await expect(page).toHaveTitle('가입 비밀번호 설정 · FeelMyRythm');
  await page.getByRole('button', { name: '취소하고 로그인으로 돌아가기' }).click();
  await expect(page).toHaveTitle('로그인 · FeelMyRythm');
  expect(previews).toBe(4);
});
