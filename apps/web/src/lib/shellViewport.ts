type ScrollPosition = { top: number; left: number };

// A short loading view can clamp the scroll offset before the saved list exists.
export function restoreRouteScroll(
  main: HTMLElement,
  restored: ScrollPosition | undefined,
  remember: (position: ScrollPosition) => void,
) {
  let pending = restored;
  let changes: MutationObserver | undefined;
  let sizes: ResizeObserver | undefined;
  const position = () => ({ left: main.scrollLeft, top: main.scrollTop });
  const stop = () => {
    pending = undefined;
    changes?.disconnect();
    sizes?.disconnect();
    for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin']) {
      document.removeEventListener(event, cancel, true);
    }
  };
  function cancel(event: Event) {
    if (event.type === 'focusin' && event.target === main) return;
    stop();
    remember(position());
  }
  function restore() {
    if (!pending) return;
    main.scrollTop = pending.top;
    main.scrollLeft = pending.left;
    // A partial result may already be tall enough, but more groups can be inserted above it.
    if (
      Math.abs(main.scrollTop - pending.top) < 1 &&
      Math.abs(main.scrollLeft - pending.left) < 1 &&
      !main.querySelector('[aria-busy="true"]') &&
      main.getAttribute('aria-busy') !== 'true'
    ) {
      stop();
    }
  }
  const onScroll = () => {
    if (!pending) remember(position());
  };
  if (!pending) {
    main.scrollTop = 0;
    main.scrollLeft = 0;
  } else {
    restore();
    if (pending && (pending.top || pending.left)) {
      sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(restore);
      const watch = () => {
        sizes?.disconnect();
        for (const child of main.children) sizes?.observe(child);
        restore();
      };
      changes = new MutationObserver(watch);
      changes.observe(main, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-busy'],
      });
      watch();
      if (pending)
        for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin']) {
          document.addEventListener(event, cancel, { capture: true, passive: true });
        }
    } else stop();
  }
  main.addEventListener('scroll', onScroll, { passive: true });
  return () => {
    stop();
    main.removeEventListener('scroll', onScroll);
  };
}

export function trackKeyboardViewport() {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  let width = window.innerWidth;
  let baseline = window.innerHeight;
  const refresh = () => {
    const viewportHeight = viewport?.height ?? window.innerHeight;
    const editable = document.activeElement?.matches(
      'textarea,[contenteditable="true"],input:not([type]),input:is([type="text"],[type="number"],[type="email"],[type="search"],[type="password"],[type="tel"],[type="url"])',
    );
    if (Math.abs(window.innerWidth - width) > 40) {
      width = window.innerWidth;
      baseline = window.innerHeight;
    }
    if (!editable) baseline = window.innerHeight;
    const reduced = Math.max(baseline, window.innerHeight) - viewportHeight > 100;
    root.toggleAttribute(
      'data-fmr-keyboard',
      Boolean(editable && reduced && (viewport?.scale ?? 1) === 1),
    );
  };
  refresh();
  document.addEventListener('focusin', refresh);
  document.addEventListener('focusout', refresh);
  window.addEventListener('resize', refresh);
  viewport?.addEventListener('resize', refresh);
  return () => {
    document.removeEventListener('focusin', refresh);
    document.removeEventListener('focusout', refresh);
    window.removeEventListener('resize', refresh);
    viewport?.removeEventListener('resize', refresh);
    root.removeAttribute('data-fmr-keyboard');
  };
}

// Directional keys act only within shell controls. Form widgets keep their native arrow handling.
export function trackRemoteNavigation() {
  const root = document.documentElement;
  const leave = () => root.removeAttribute('data-fmr-remote');
  const move = (event: KeyboardEvent) => {
    if (event.key === 'Tab') leave();
    if (
      window.innerWidth < 840 ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.isComposing ||
      (!event.key.startsWith('Arrow') && event.key !== 'Escape') ||
      document.fullscreenElement ||
      document.querySelector('[role="dialog"],.app-shell > .sidebar[inert]')
    )
      return;
    const current = document.activeElement;
    if (!(current instanceof HTMLElement)) return;
    const side = Array.from(document.querySelectorAll<HTMLElement>('.app-shell > .sidebar a'));
    const top = Array.from(
      document.querySelectorAll<HTMLElement>('.topbar__actions :is(a,button:not(:disabled))'),
    );
    const s = side.indexOf(current),
      t = top.indexOf(current);
    const active = side.find((link) => link.getAttribute('aria-current') === 'page') ?? side[0];
    let target: HTMLElement | undefined;
    if (event.key === 'Escape') {
      if (s < 0 && t < 0) return;
      target =
        document.querySelector<HTMLElement>('#main-content h1') ??
        document.getElementById('main-content') ??
        undefined;
    } else if (s >= 0) {
      if (event.key === 'ArrowRight' || (s === 0 && event.key === 'ArrowUp')) target = top[0];
      else if (event.key === 'ArrowUp') target = side[s - 1];
      else if (event.key === 'ArrowDown') target = side[s + 1] ?? side[0];
    } else if (t >= 0) {
      if (event.key === 'ArrowDown') target = active;
      else if (event.key === 'ArrowLeft') target = top[t - 1] ?? active;
      else if (event.key === 'ArrowRight') target = top[t + 1] ?? top[0];
    } else if (
      current === document.body ||
      current.matches('#main-content,#main-content h1,#main-content #account')
    ) {
      if (event.key === 'ArrowLeft') target = active;
      else if (event.key === 'ArrowRight') target = top[0];
    }
    if (!target || target.closest('[inert],[aria-hidden="true"]')) return;
    event.preventDefault();
    root.setAttribute('data-fmr-remote', '');
    target.focus();
  };
  document.addEventListener('keydown', move);
  document.addEventListener('pointerdown', leave);
  return () => {
    document.removeEventListener('keydown', move);
    document.removeEventListener('pointerdown', leave);
    leave();
  };
}
