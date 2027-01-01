type Segment = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>;
type ViewportSegments = { segments?: readonly Segment[] };
type WindowSegments = Window & {
  viewport?: ViewportSegments;
  getWindowSegments?: () => readonly Segment[];
};

function getSegments() {
  const browser = window as WindowSegments;
  try {
    const available =
      browser.viewport?.segments ??
      (browser.visualViewport as ViewportSegments | null)?.segments ??
      browser.getWindowSegments?.();
    return available?.filter(
      ({ left, top, width, height }) =>
        [left, top, width, height].every(Number.isFinite) && width > 0 && height > 0,
    );
  } catch {
    // Some embedded views expose the API without granting access to display geometry.
    return undefined;
  }
}

// WebKit can leave focus on the main region when a button opens a dialog. Keep only the
// physical click that is opening the panel. Keyboard and programmatic opens use normal focus.
export function watchDialogTrigger(trigger: { current: HTMLElement | null }) {
  let frame: number | undefined;
  function clear() {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
    trigger.current = null;
  }
  function remember(event: MouseEvent) {
    clear();
    if (!event.isTrusted || event.detail === 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLElement>('button, a[href], [role="button"]');
    if (!button || button === document.activeElement) return;
    trigger.current = button;
    frame = window.requestAnimationFrame(clear);
  }
  document.addEventListener('click', remember, true);
  document.addEventListener('focusin', clear, true);
  document.addEventListener('keydown', clear, true);
  document.addEventListener('visibilitychange', clear);
  return () => {
    clear();
    document.removeEventListener('click', remember, true);
    document.removeEventListener('focusin', clear, true);
    document.removeEventListener('keydown', clear, true);
    document.removeEventListener('visibilitychange', clear);
  };
}

// Keep the overlay across both panes, and the actionable dialog on the opening control's pane.
export function followDialogSegment(element: HTMLElement, trigger: Element | null) {
  function position() {
    const segments = getSegments();
    if (!segments || segments.length < 2) {
      element.removeAttribute('data-segment');
      return;
    }
    const bounds = trigger?.getBoundingClientRect();
    const x = bounds ? bounds.left + bounds.width / 2 : 0;
    const y = bounds ? bounds.top + bounds.height / 2 : 0;
    const segment =
      segments.find(
        (s) => s.left <= x && x < s.left + s.width && s.top <= y && y < s.top + s.height,
      ) ?? segments[0]!;
    element.style.setProperty('--pane-left', segment.left + segment.width / 2 + 'px');
    element.style.setProperty('--pane-top', segment.top + segment.height / 2 + 'px');
    element.style.setProperty('--pane-width', Math.max(1, segment.width - 16) + 'px');
    element.style.setProperty('--pane-height', Math.max(1, segment.height - 16) + 'px');
    element.setAttribute('data-segment', '');
  }
  position();
  window.addEventListener('resize', position);
  window.visualViewport?.addEventListener('resize', position);
  return () => {
    window.removeEventListener('resize', position);
    window.visualViewport?.removeEventListener('resize', position);
  };
}
