import { ToastProvider, useToast } from '@feelmyrythm/ui';
import { nativeBridge } from '@feelmyrythm/mobile';
import { lazy, useEffect, useEffectEvent, type ComponentType } from 'react';
import {
  Link,
  createBrowserRouter,
  createRoutesFromElements,
  Navigate,
  Outlet,
  Route,
  RouterProvider,
  useNavigate,
  useLocation,
  useParams,
} from 'react-router-dom';
import { clearAccountDeletionChallenge } from './lib/accountDeletionChallenge';
import { AppShell } from './components/AppShell';
import { AuthProvider, useAuth } from './lib/auth';
import { ROUTER_BASENAME } from './lib/paths';
import { rememberJournal } from './lib/recentJournals';
import { MetronomePage } from './pages/MetronomePage';

export { RouteLoadingFallback } from './components/AppShell';

function PageLoadFailure() {
  return (
    <section className="stack" role="alert" aria-labelledby="page-load-failure">
      <h1 id="page-load-failure" tabIndex={-1}>
        화면 파일을 불러오지 못했습니다
      </h1>
      <p>
        앱이 업데이트되었거나 인터넷 연결이 끊겼을 수 있습니다. 다른 작업을 저장하고 연결을 확인한
        뒤 현재 주소를 다시 여세요.
      </p>
      <div className="cluster">
        <button className="fmr-button" type="button" onClick={() => window.location.reload()}>
          이 화면 다시 열기
        </button>
        <Link to="/" className="fmr-button">
          메트로놈으로 돌아가기
        </Link>
      </div>
    </section>
  );
}

// Only intercept a failed route import. Rendering errors keep their normal error boundary.
function loadPage(load: () => Promise<{ default: ComponentType }>) {
  return lazy(() => load().catch(() => ({ default: PageLoadFailure })));
}

function AppUpdateNotice() {
  const { notify } = useToast();
  useEffect(() => {
    if (nativeBridge.native || !navigator.serviceWorker) return;
    const workers = navigator.serviceWorker;
    let previous = workers.controller;
    const changed = () => {
      const current = workers.controller;
      if (previous && current && previous !== current) {
        notify({
          title: '새 앱 버전이 준비되었습니다.',
          description: '재생을 마치고 작업을 저장한 뒤 원하는 때에 이 창을 다시 열어 주세요.',
          tone: 'info',
        });
      }
      previous = current;
    };
    workers.addEventListener('controllerchange', changed);
    return () => workers.removeEventListener('controllerchange', changed);
  }, [notify]);
  return null;
}

const CalibrationPage = loadPage(() =>
  import('./pages/CalibrationPage').then((module) => ({ default: module.CalibrationPage })),
);
const DashboardPage = loadPage(() =>
  import('./pages/DashboardPage').then((module) => ({ default: module.DashboardPage })),
);
const GroupPracticeLibraryPage = loadPage(() =>
  import('./pages/GroupPracticeLibraryPage').then((module) => ({
    default: module.GroupPracticeLibraryPage,
  })),
);
const EditorPage = loadPage(() =>
  import('./pages/EditorPage').then((module) => ({ default: module.EditorPage })),
);
const LoginPage = loadPage(() =>
  import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })),
);
const PracticePage = loadPage(() =>
  import('./pages/PracticePage').then((module) => ({ default: module.PracticePage })),
);
const PracticeHomePage = loadPage(() =>
  import('./pages/PracticeHomePage').then((module) => ({ default: module.PracticeHomePage })),
);
const PrivacyPage = loadPage(() =>
  import('./pages/PrivacyPage').then((module) => ({ default: module.PrivacyPage })),
);
const AccountDeletionPage = loadPage(() =>
  import('./pages/AccountDeletionPage').then((module) => ({
    default: module.AccountDeletionPage,
  })),
);
const ScoresPage = loadPage(() =>
  import('./pages/ScoresPage').then((module) => ({ default: module.ScoresPage })),
);
const SessionPage = loadPage(() =>
  import('./pages/SessionPage').then((module) => ({ default: module.SessionPage })),
);
const SettingsPage = loadPage(() =>
  import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })),
);
const TunerPage = loadPage(() =>
  import('./pages/TunerPage').then((module) => ({ default: module.TunerPage })),
);

export function practiceSurface(
  authenticated: boolean,
  repertoireItemId: string | undefined,
): 'personal' | 'home' | 'project' {
  if (repertoireItemId) return repertoireItemId === 'local' ? 'personal' : 'project';
  return authenticated ? 'home' : 'personal';
}

function PracticeRoute() {
  const { user } = useAuth();
  const { repertoireItemId } = useParams();
  const surface = practiceSurface(Boolean(user), repertoireItemId);
  const userId = user?.id;
  useEffect(() => {
    if (userId && repertoireItemId && surface === 'project') {
      rememberJournal(userId, repertoireItemId);
    }
  }, [userId, repertoireItemId, surface]);
  if (surface === 'home') return <PracticeHomePage key={userId} />;
  return <PracticePage />;
}

// Route Android back through the existing dismiss handlers, including focus restoration.
export function dismissNativeLayer(): boolean {
  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]');
  const layer =
    dialogs.item(dialogs.length - 1) ??
    document.querySelector<HTMLElement>('[data-native-back="tap"]');
  const target = layer ?? document.activeElement ?? document;
  const handled = !target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
  if (layer || handled) return true;
  if (!document.fullscreenElement) return false;
  void document.exitFullscreen().catch(() => console.warn('Fullscreen could not close.'));
  return true;
}

export function NativeLifecycle() {
  const navigate = useNavigate();
  const location = useLocation();
  const { notify } = useToast();
  const openLink = useEffectEvent((path: string) => {
    // Returning from the browser can deliver the same invitation again after
    // the cold-launch deduplication interval. Back should still leave the room.
    if (
      path.startsWith('/session/') &&
      path === location.pathname + location.search + location.hash
    )
      return;
    void navigate(path);
  });
  useEffect(() => {
    const controller = new AbortController();
    if (nativeBridge.native) {
      void nativeBridge
        .onBackButton(dismissNativeLayer, () => void navigate(-1), controller.signal)
        .catch(() => {
          if (!controller.signal.aborted)
            notify({
              title: '뒤로 가기를 연결할 수 없습니다. 화면의 닫기 버튼을 이용해 주세요.',
              tone: 'danger',
            });
        });
    }
    void nativeBridge
      .onDeepLink(
        (path) => openLink(path),
        controller.signal,
        () => {
          notify({
            title: '링크를 열 수 없습니다. 초대 주소나 확인 메일의 전체 링크를 다시 열어 주세요.',
            urgent: true,
            tone: 'danger',
          });
        },
      )
      .catch(() => {
        if (!controller.signal.aborted)
          notify({
            title: '앱 링크를 받을 수 없습니다. 앱을 다시 열고 시도해 주세요.',
            tone: 'danger',
          });
      });
    return () => controller.abort();
  }, [navigate, notify]);
  return null;
}

function AppProviders() {
  const location = useLocation();
  useEffect(() => {
    const returning =
      location.pathname === '/settings' ||
      (location.pathname === '/login' &&
        (location.state as { accountDeletionChallenge?: boolean } | null)
          ?.accountDeletionChallenge === true &&
        !location.hash);
    if (!returning) clearAccountDeletionChallenge();
  }, [location.pathname, location.state, location.hash]);
  return (
    <AuthProvider>
      <ToastProvider>
        <NativeLifecycle />
        <AppUpdateNotice />
        <Outlet />
      </ToastProvider>
    </AuthProvider>
  );
}

export function createAppRouter(basename = ROUTER_BASENAME) {
  return createBrowserRouter(
    createRoutesFromElements(
      <Route element={<AppProviders />}>
        <Route element={<AppShell />}>
          <Route index element={<MetronomePage />} />
          <Route path="editor/:tempoMapId?" element={<EditorPage />} />
          <Route path="session/:roomId?" element={<SessionPage />} />
          <Route path="scores/:scoreId?" element={<ScoresPage />} />
          <Route path="repertoire/:repertoireItemId/scores/:scoreId?" element={<ScoresPage />} />
          <Route path="practice/:repertoireItemId?" element={<PracticeRoute />} />
          <Route path="tuner" element={<TunerPage />} />
          <Route path="calibration" element={<CalibrationPage />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route
            path="dashboard/groups/:groupId/practice-versions"
            element={<GroupPracticeLibraryPage />}
          />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="login" element={<LoginPage />} />
          <Route path="privacy" element={<PrivacyPage />} />
          <Route path="delete-account" element={<AccountDeletionPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Route>,
    ),
    { basename },
  );
}

let appRouter: ReturnType<typeof createAppRouter> | undefined;

export function App() {
  appRouter ??= createAppRouter();
  return <RouterProvider router={appRouter} />;
}
