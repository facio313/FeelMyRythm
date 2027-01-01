import { StrictMode, type ComponentType, type CSSProperties } from 'react';
import { createRoot } from 'react-dom/client';
import { establishSafePwaRuntime, withStartupDeadline, type PwaCheckPhase } from './lib/pwaCache';
import { PwaRuntimeContext } from './lib/offlineApp';
import { applyStoredTheme } from './lib/theme';
import './index.css';

const securityPageStyle: CSSProperties = {
  minHeight: '100dvh',
  display: 'grid',
  placeItems: 'center',
  padding: 'max(24px, env(safe-area-inset-top)) 16px max(24px, env(safe-area-inset-bottom))',
  overflowWrap: 'anywhere',
  gridTemplateColumns: 'minmax(0, 1fr)',
};

const securityCardStyle: CSSProperties = {
  width: 'min(100%, 520px)',
  display: 'grid',
  gap: '16px',
  padding: 'clamp(24px, 5vw, 40px)',
  border: '1px solid var(--border)',
  borderRadius: '16px',
  background: 'var(--surface)',
  boxShadow: 'var(--shadow-card)',
};

const retryButtonStyle: CSSProperties = {
  minHeight: 'var(--fmr-touch-target, 44px)',
  border: 0,
  borderRadius: '10px',
  padding: '10px 16px',
  color: 'var(--bg)',
  background: 'var(--accent)',
  fontWeight: 700,
  cursor: 'pointer',
};

type StartupPhase = PwaCheckPhase | 'verify' | 'application' | 'compatibility';
const progress: Record<StartupPhase, string> = {
  compatibility: '필수 브라우저 기능을 확인하고 있습니다.',
  verify: '이전 로그인 데이터와 앱 상태를 확인하고 있습니다.',
  cache: '이전 로그인 데이터가 남아 있는지 확인하고 있습니다.',
  registry: '브라우저에 설치된 앱 버전을 확인하고 있습니다.',
  registration: '앱 업데이트를 확인하고 있습니다.',
  control: '이 창에서 업데이트를 적용하고 있습니다.',
  retirement: '이전 버전의 앱이 종료되기를 기다리고 있습니다.',
  application: '앱 화면을 불러오고 있습니다.',
};

const recovery: Record<StartupPhase, string> = {
  compatibility:
    '자료 식별자를 만드는 기능(crypto.randomUUID)이 필요합니다. 사이트 데이터와 기존 악보를 지우지 마세요. 브라우저나 기기 운영체제를 업데이트하고 같은 브라우저에서 보안 연결(HTTPS)로 다시 열어 주세요.',
  verify: '앱의 안전한 시작을 확인할 수 없습니다. 브라우저 설정과 인터넷 연결을 확인해 주세요.',
  cache:
    '이전 로그인 데이터를 정리했는지 확인할 수 없습니다. 이 사이트의 저장소 사용 권한과 기기의 여유 공간을 확인해 주세요.',
  registry:
    '브라우저의 앱 등록 정보를 확인할 수 없습니다. 이 사이트의 저장소 사용 권한과 브라우저 업데이트를 확인해 주세요.',
  registration: '앱 업데이트를 내려받지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도하세요.',
  control:
    '이 창에 업데이트를 적용하지 못했습니다. 연결을 확인하고 다른 탭이나 앱 창이 열려 있다면 작업을 저장한 뒤 닫아 주세요.',
  retirement:
    '이전 버전의 앱이 아직 실행 중입니다. 다른 탭이나 앱 창에서 작업을 저장하고 닫은 뒤 다시 확인하세요.',
  application:
    '앱 화면에 필요한 파일을 읽을 수 없습니다. 인터넷에 연결하고 이 화면을 다시 열어 주세요.',
};

function SecurityStartup({
  phase,
  failed = false,
  onRetry,
}: {
  phase: StartupPhase;
  failed?: boolean;
  onRetry: () => void;
}) {
  const heading =
    phase === 'compatibility'
      ? '브라우저 업데이트가 필요합니다'
      : phase === 'application'
        ? failed
          ? '앱 화면을 불러오지 못했습니다'
          : '앱 화면을 여는 중'
        : failed
          ? '보안 업데이트를 완료하지 못했습니다'
          : '보안 업데이트 확인 중';
  return (
    <main style={securityPageStyle}>
      <section
        style={securityCardStyle}
        role={failed ? 'alert' : 'status'}
        aria-labelledby="pwa-security-heading"
        aria-live={failed ? 'assertive' : 'polite'}
      >
        <h1 id="pwa-security-heading">{heading}</h1>
        <p>{failed ? recovery[phase] : progress[phase]}</p>
        {failed ? (
          <button type="button" style={retryButtonStyle} onClick={onRetry}>
            다시 확인
          </button>
        ) : null}
      </section>
    </main>
  );
}

interface BootstrapDependencies {
  establishPwaRuntime?: typeof establishSafePwaRuntime;
  loadApp?: () => Promise<{ App: ComponentType }>;
  pwaEnabled?: boolean;
  reload?: () => void;
}

export async function bootstrap(dependencies: BootstrapDependencies = {}): Promise<void> {
  applyStoredTheme();

  const rootElement = document.getElementById('root');
  if (!rootElement) throw new Error('Root element was not found');
  const root = createRoot(rootElement);
  const reload = dependencies.reload ?? (() => window.location.reload());
  let phase: StartupPhase = 'verify';
  const showProgress = (next: StartupPhase) => {
    phase = next;
    root.render(<SecurityStartup phase={phase} onRetry={reload} />);
  };
  showProgress(phase);

  try {
    const establishPwaRuntime = dependencies.establishPwaRuntime ?? establishSafePwaRuntime;
    const runtime = await establishPwaRuntime({
      enableServiceWorker: dependencies.pwaEnabled ?? (import.meta.env.PROD && __FMR_PWA_ENABLED__),
      onPhase: showProgress,
    });
    if (typeof globalThis.crypto?.randomUUID !== 'function') {
      root.render(<SecurityStartup phase="compatibility" failed onRetry={reload} />);
      return;
    }
    showProgress('application');
    const loadApp = dependencies.loadApp ?? (() => import('./App'));
    const { App } = await withStartupDeadline(loadApp);
    root.render(
      <StrictMode>
        <PwaRuntimeContext value={runtime}>
          <App />
        </PwaRuntimeContext>
      </StrictMode>,
    );
  } catch (error) {
    console.error(
      'Application startup failed',
      phase,
      error instanceof Error ? error.name : 'UnknownError',
    );
    root.render(<SecurityStartup phase={phase} failed onRetry={reload} />);
  }
}

if (import.meta.env.MODE !== 'test') void bootstrap();
