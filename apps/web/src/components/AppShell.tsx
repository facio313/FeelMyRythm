import {
  ArrowLeft,
  AudioLines,
  BookOpen,
  Gauge,
  LayoutDashboard,
  ListMusic,
  Menu,
  Moon,
  Radio,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Tally4,
  UserRound,
} from 'lucide-react';
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Link,
  NavigationType,
  NavLink,
  Outlet,
  useLocation,
  useNavigationType,
} from 'react-router-dom';
import { cn, Modal } from '@feelmyrythm/ui';
import { nativeBridge } from '@feelmyrythm/mobile';
import { StoragePressureNotice } from './StoragePressureNotice';
import { useAuth } from '../lib/auth';
import { managedLocalSsoModeEnabled, portfolioSsoEnabled } from '../lib/runtimeMode';
import { applyTheme, readStoredTheme, type AppTheme } from '../lib/theme';
import { TemporaryOperationsNotice } from './TemporaryOperationsNotice';
import { RouteHeadingReadyContext } from './PageHeader';
import {
  restoreRouteScroll,
  trackKeyboardViewport,
  trackRemoteNavigation,
} from '../lib/shellViewport';

const navigation = [
  { to: '/', label: '메트로놈', icon: Tally4, end: true },
  { to: '/editor', label: '템포맵', icon: SlidersHorizontal },
  { to: '/session', label: '앙상블', icon: Radio },
  { to: '/scores', label: '악보', icon: BookOpen },
  { to: '/practice', label: '연습', icon: ListMusic },
  { to: '/tuner', label: '튜너', icon: Gauge },
  { to: '/calibration', label: '출력 보정', icon: AudioLines },
  { to: '/dashboard', label: '프로젝트', icon: LayoutDashboard },
];

const mobilePrimary = ['/', '/scores', '/session', '/practice'].flatMap(
  (path) => navigation.find((item) => item.to === path) ?? [],
);

const mobileMore = [
  ...navigation.filter(({ to }) =>
    ['/editor', '/tuner', '/dashboard', '/calibration'].includes(to),
  ),
  { to: '/settings', label: '설정', icon: Settings },
];

const legalNavigation = [
  { to: '/privacy', label: '개인정보 처리 안내' },
  { to: '/delete-account', label: '계정 삭제' },
];

export function isNavigationPathActive(pathname: string, destination: string): boolean {
  if (destination === '/') return pathname === '/';
  if (destination === '/scores') {
    return (
      pathname === '/scores' ||
      pathname.startsWith('/scores/') ||
      /^\/repertoire\/[^/]+\/scores(?:\/|$)/.test(pathname)
    );
  }
  return pathname === destination || pathname.startsWith(`${destination}/`);
}

const waitingMessage = '화면을 준비하는 중…';
export function RouteLoadingFallback({ onLoading }: { onLoading?: (busy: boolean) => void }) {
  useLayoutEffect(() => {
    onLoading?.(true);
    return () => onLoading?.(false);
  }, [onLoading]);
  return (
    <div
      className="loading-panel"
      {...(onLoading
        ? { 'aria-hidden': true }
        : { role: 'status', 'aria-live': 'polite' as const })}
    >
      {waitingMessage}
    </div>
  );
}

function RouteOutlet({ onReady }: { onReady: () => void }) {
  const location = useLocation();

  useEffect(() => {
    onReady();
  }, [location.key, onReady]);

  return <Outlet />;
}

export function AppShell() {
  const { user } = useAuth();
  const location = useLocation();
  const navigationType = useNavigationType();
  const { pathname } = location;
  const accountActive = Boolean(user && pathname === '/settings' && location.hash === '#account');
  const accountDestination = user ? '/settings#account' : '/login';
  const accountSelected = user ? accountActive : pathname === '/login';
  const [routeLoading, setRouteLoading] = useState(false);
  useEffect(trackKeyboardViewport, []);
  useEffect(trackRemoteNavigation, []);
  const [moreEntry, setMoreEntry] = useState<string | null>(null);
  const moreOpen = moreEntry === location.key;
  // Only a committed route change owns a new key. A cancelled blocker keeps the menu.
  if (moreEntry !== null && !moreOpen) setMoreEntry(null);
  const setMoreOpen = (open: boolean) => setMoreEntry(open ? location.key : null);
  const moreButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!moreOpen || !window.matchMedia) return;
    const wide = window.matchMedia('(min-width: 840px)');
    let frame: number | undefined;
    const closeMore = () => {
      if (!wide.matches) return;
      const active = document.activeElement;
      const href = active?.closest('a')?.getAttribute('href');
      const desktopLinks = document.querySelectorAll<HTMLElement>(
        '.sidebar a,.topbar__actions a,.topbar__identity a',
      );
      const alternative = href
        ? Array.from(desktopLinks).find((link) => link.getAttribute('href') === href)
        : active?.closest('.mobile-more__theme')
          ? document.querySelector<HTMLElement>('.topbar .app-theme-toggle')
          : active?.closest('.mobile-more__operations,.temporary-operations')
            ? document.querySelector<HTMLElement>('.topbar .temporary-operations-trigger')
            : null;
      setMoreEntry(null);
      frame = window.requestAnimationFrame(() => {
        const destination =
          alternative ??
          document.querySelector<HTMLElement>(
            '.sidebar [aria-current="page"],.topbar__actions [aria-current="page"]',
          ) ??
          document.querySelector<HTMLElement>('.sidebar a');
        if (destination?.isConnected) destination.focus();
      });
    };
    wide.addEventListener?.('change', closeMore);
    return () => {
      wide.removeEventListener?.('change', closeMore);
      if (frame !== undefined && !wide.matches) window.cancelAnimationFrame(frame);
    };
  }, [moreOpen]);
  const calibrationState = /^\/session\/[^/]+$/.test(pathname) ? { returnTo: pathname } : undefined;
  const [theme, setTheme] = useState<AppTheme>(() => readStoredTheme());
  const themeToggleLabel = theme === 'dark' ? '라이트 테마로 전환' : '다크 테마로 전환';
  const operationsNoticeEnabled = managedLocalSsoModeEnabled();
  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    applyTheme(nextTheme);
  };
  const visibleLegalNavigation = portfolioSsoEnabled()
    ? legalNavigation.filter(({ to }) => to !== '/delete-account')
    : legalNavigation;
  const scrollPositionsRef = useRef(new Map<string, { left: number; top: number }>());
  const activeLocationKeyRef = useRef<string | null>(null);
  const pendingFocusOriginRef = useRef<Element | null>(null);
  const moreActive =
    pathname.startsWith('/login') ||
    mobileMore.some(({ to }) => isNavigationPathActive(pathname, to)) ||
    visibleLegalNavigation.some(({ to }) => isNavigationPathActive(pathname, to));

  useEffect(() => {
    const syncTheme = () => {
      setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
    };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  const focusReadyRoute = useCallback(() => {
    const expected = pendingFocusOriginRef.current;
    if (!expected) return;
    pendingFocusOriginRef.current = null;
    if (document.activeElement !== expected) return;
    const mainContent = document.getElementById('main-content');
    if (!mainContent) return;
    const account = accountActive
      ? mainContent.querySelector<HTMLElement>('#account')
      : pathname === '/settings' && location.hash === '#offline'
        ? mainContent.querySelector<HTMLElement>('#offline')
        : null;
    if (account) {
      account.focus({ preventScroll: true });
      account.scrollIntoView?.({ block: 'center' });
      return;
    }
    const heading = mainContent.querySelector<HTMLElement>('h1');
    if (heading) {
      if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    } else {
      // The lazy route can replace this fallback later, unless the user moves focus first.
      mainContent.focus({ preventScroll: true });
      pendingFocusOriginRef.current = mainContent;
    }
  }, [accountActive, pathname, location.hash]);

  useLayoutEffect(() => {
    const mainContent = document.getElementById('main-content');
    const scrollPositions = scrollPositionsRef.current;
    const previousLocationKey = activeLocationKeyRef.current;
    const isEntryChange = previousLocationKey !== null && previousLocationKey !== location.key;
    activeLocationKeyRef.current = location.key;
    const active = document.activeElement;
    // Moving between URL-backed parts is still navigation inside the same tablist.
    // Only carry the previous entry forward when its selected tab retained focus.
    const partSwitch =
      isEntryChange &&
      mainContent?.contains(active) &&
      active?.matches('[role="tab"][aria-selected="true"][data-preserve-scroll]');
    const restored =
      navigationType === NavigationType.Pop && isEntryChange
        ? scrollPositions.get(location.key)
        : partSwitch
          ? scrollPositions.get(previousLocationKey)
          : undefined;
    const hasFocusedRouteControl =
      active !== mainContent &&
      active !== mainContent?.querySelector('h1') &&
      mainContent?.contains(active);
    pendingFocusOriginRef.current = restored || hasFocusedRouteControl ? null : active;
    let lastPosition = restored;
    const stopTracking = mainContent
      ? restoreRouteScroll(mainContent, restored, (position) => {
          lastPosition = position;
        })
      : undefined;
    if (restored && !hasFocusedRouteControl) mainContent?.focus({ preventScroll: true });
    const frame = restored ? undefined : window.requestAnimationFrame(focusReadyRoute);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (mainContent) {
        stopTracking?.();
        scrollPositions.set(
          location.key,
          lastPosition ?? { left: mainContent.scrollLeft, top: mainContent.scrollTop },
        );
      }
    };
  }, [focusReadyRoute, location.key, navigationType]);

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          if (
            event.defaultPrevented ||
            event.button !== 0 ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          ) {
            return;
          }
          const main = document.getElementById('main-content');
          if (!main) return;
          // A fragment navigation may trigger a router POP and move focus back to the heading.
          event.preventDefault();
          pendingFocusOriginRef.current = null;
          main.focus({ preventScroll: true });
        }}
      >
        본문으로 건너뛰기
      </a>
      <header className="topbar">
        <div className="topbar__identity">
          <NavLink className="brand" to="/" aria-label="FeelMyRythm 홈">
            <span className="brand__mark" aria-hidden>
              F
            </span>
            <span className="brand__name">FeelMyRythm</span>
          </NavLink>
          {!nativeBridge.native ? (
            <a
              className="bonifacio-return-link"
              href="https://bonifacio.work/"
              aria-label="← Bonifacio"
            >
              <span aria-hidden>←</span>
              <span className="bonifacio-return-link__label" aria-hidden>
                Bonifacio
              </span>
            </a>
          ) : null}
        </div>
        <nav className="topbar__actions" aria-label="계정과 화면 설정">
          <TemporaryOperationsNotice key={location.key} enabled={operationsNoticeEnabled} />
          <button
            type="button"
            className="icon-link app-theme-toggle"
            aria-label={themeToggleLabel}
            title={themeToggleLabel}
            onClick={toggleTheme}
          >
            {theme === 'dark' ? <Sun size={20} aria-hidden /> : <Moon size={20} aria-hidden />}
          </button>
          <Link
            className="icon-link"
            to="/settings"
            aria-label="설정"
            aria-current={pathname === '/settings' && !accountActive ? 'page' : undefined}
          >
            <Settings size={20} aria-hidden />
          </Link>
          <Link
            className="account-link"
            to={accountDestination}
            aria-current={accountSelected ? 'page' : undefined}
            title={user ? user.displayName + ' 계정' : '로그인'}
          >
            <UserRound size={18} aria-hidden />
            <span>{user ? user.displayName + ' 계정' : '로그인'}</span>
          </Link>
        </nav>
      </header>

      <aside className="sidebar">
        <nav aria-label="주요 메뉴">
          {navigation.map(({ to, label, icon: Icon }) => {
            const isActive = isNavigationPathActive(pathname, to);
            return (
              <Link
                key={to}
                to={to}
                state={to === '/calibration' ? calibrationState : undefined}
                aria-current={isActive ? 'page' : undefined}
                className={cn('nav-link', isActive && 'nav-link--active')}
              >
                <Icon size={20} aria-hidden />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>
        <nav className="sidebar__legal" aria-label="개인정보와 계정">
          {visibleLegalNavigation.map(({ to, label }) => (
            <Link
              key={to}
              to={to}
              aria-current={pathname === to ? 'page' : undefined}
              aria-label={label}
              title={label}
            >
              {to === '/privacy' ? (
                <ShieldCheck size={18} aria-hidden />
              ) : (
                <UserRound size={18} aria-hidden />
              )}
              <span>{label}</span>
            </Link>
          ))}
        </nav>
      </aside>

      <div className="sr-only" role="status" aria-live="polite">
        {routeLoading ? waitingMessage : null}
      </div>
      <main id="main-content" className="app-content" tabIndex={-1} aria-busy={routeLoading}>
        <StoragePressureNotice key={location.key} />
        <RouteHeadingReadyContext value={focusReadyRoute}>
          <Suspense fallback={<RouteLoadingFallback onLoading={setRouteLoading} />}>
            <RouteOutlet onReady={focusReadyRoute} />
          </Suspense>
        </RouteHeadingReadyContext>
      </main>

      <nav className="bottom-nav" aria-label="모바일 주요 메뉴">
        {mobilePrimary.map(({ to, label, icon: Icon }) => {
          const isActive = isNavigationPathActive(pathname, to);
          return (
            <Link
              key={to}
              to={to}
              aria-current={isActive ? 'page' : undefined}
              className={cn('bottom-nav__link', isActive && 'bottom-nav__link--active')}
              title={label}
            >
              <Icon size={21} aria-hidden />
              <span>{label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          className={cn('bottom-nav__link', moreActive && 'bottom-nav__link--active')}
          aria-haspopup="dialog"
          ref={moreButton}
          aria-expanded={moreOpen}
          aria-current={moreActive ? 'page' : undefined}
          onClick={() => setMoreOpen(true)}
        >
          <Menu size={21} aria-hidden />
          <span>더보기</span>
        </button>
      </nav>

      <Modal
        open={moreOpen}
        returnFocusRef={moreButton}
        initialFocus="title"
        onOpenChange={setMoreOpen}
        title="더보기"
        description="편집, 튜닝, 프로젝트 관리와 계정·화면 설정 메뉴입니다."
      >
        <nav className="mobile-more" aria-label="모바일 전체 메뉴">
          {/* An explicit zero keeps links in the Tab order in WebKit's default keyboard mode. */}
          {mobileMore.map(({ to, label, icon: Icon }) => {
            const isActive = !accountActive && isNavigationPathActive(pathname, to);
            return (
              <Link
                key={to}
                to={to}
                tabIndex={0}
                state={to === '/calibration' ? calibrationState : undefined}
                aria-current={isActive ? 'page' : undefined}
                className={cn('mobile-more__link', isActive && 'mobile-more__link--active')}
              >
                <Icon size={22} aria-hidden />
                <span>{label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            className="mobile-more__link mobile-more__theme"
            aria-label={themeToggleLabel}
            onClick={toggleTheme}
          >
            {theme === 'dark' ? <Sun size={22} aria-hidden /> : <Moon size={22} aria-hidden />}
            <span>{themeToggleLabel}</span>
          </button>
          <Link
            to={accountDestination}
            tabIndex={0}
            aria-current={accountSelected ? 'page' : undefined}
            className={cn('mobile-more__link', accountSelected && 'mobile-more__link--active')}
          >
            <UserRound size={22} aria-hidden />
            <span>{user ? `${user.displayName} 계정` : '로그인'}</span>
          </Link>
          {!nativeBridge.native ? (
            <a
              className="mobile-more__link mobile-more__portfolio"
              tabIndex={0}
              href="https://bonifacio.work/"
              aria-label="← Bonifacio"
            >
              <ArrowLeft size={22} aria-hidden />
              <span>Bonifacio</span>
            </a>
          ) : null}
          {operationsNoticeEnabled ? (
            <div className="mobile-more__link mobile-more__operations">
              <TemporaryOperationsNotice enabled />
              <span className="mobile-more__operations-label" aria-hidden>
                현재 운영 구성
              </span>
            </div>
          ) : null}
          {visibleLegalNavigation.map(({ to, label }) => (
            <NavLink key={to} to={to} tabIndex={0} className="mobile-more__link">
              <ShieldCheck size={22} aria-hidden />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
      </Modal>
    </div>
  );
}
