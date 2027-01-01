/** Reveal the active bar only when it is outside the readable part of the score. */
function revealScoreRegion(stage: HTMLElement, selector = '.measure-region--current'): void {
  const current = stage.querySelector(selector)?.getBoundingClientRect();
  const content = stage.closest<HTMLElement>('.app-content');
  if (!current?.height || !content) return;
  const viewport = content.getBoundingClientRect();
  const controls = content.querySelector<HTMLElement>(
    '.score-playback[data-playing="true"][data-mode="view"], .session-page--score > .session-layout',
  );
  // Sticky controls pin to the padded scrollport. Its outer edge can be above the card.
  const stickyHeight =
    controls && getComputedStyle(controls).position === 'sticky'
      ? controls.offsetHeight +
        (Number.parseFloat(getComputedStyle(content).paddingTop) || 0) +
        (Number.parseFloat(getComputedStyle(controls).top) || 0)
      : 0;
  const top = viewport.top + stickyHeight + 8;
  const toolbar = stage.closest('.score-layout')?.querySelector<HTMLElement>('.score-toolbar');
  const bottom =
    Math.min(
      viewport.bottom,
      toolbar && getComputedStyle(toolbar).position === 'fixed'
        ? toolbar.getBoundingClientRect().top
        : viewport.bottom,
    ) - 8;
  if (bottom <= top) return;
  if (current.top < top || Math.min(current.height, bottom - top) > bottom - current.top) {
    content.scrollTop += current.top - top;
  }
  const stageBounds = stage.getBoundingClientRect();
  if (current.left < stageBounds.left || current.right > stageBounds.right) {
    stage.scrollLeft += current.left - stageBounds.left;
  }
}

/** Pause only for reader movement that originated on this score. Some WebKit scrolls
 * retarget wheel to the control under the pointer after the viewport has moved. */
export function pauseOnManualScoreScroll(stage: HTMLElement, pause: () => void): () => void {
  const viewport = stage.closest<HTMLElement>('.app-content') ?? stage;
  const position = () => ({ top: viewport.scrollTop, left: stage.scrollLeft });
  type Position = ReturnType<typeof position>;
  const moved = (before: Position) =>
    before.top !== viewport.scrollTop || before.left !== stage.scrollLeft;
  let mouse: (Position & { x: number; y: number }) | undefined;
  let touch: Position | undefined;
  let gesture: (Position & { time: number }) | undefined;
  const confirm = () => {
    if (gesture && performance.now() - gesture.time < 400 && moved(gesture)) {
      gesture = undefined;
      pause();
    }
  };
  const point = (event: MouseEvent) => {
    mouse = event.composedPath().includes(stage)
      ? { ...position(), x: event.clientX, y: event.clientY }
      : undefined;
  };
  const wheel = (event: WheelEvent) => {
    const origin =
      mouse && mouse.x === event.clientX && mouse.y === event.clientY && moved(mouse)
        ? mouse
        : event.composedPath().includes(stage)
          ? position()
          : undefined;
    gesture = origin && { ...origin, time: performance.now() };
    confirm();
  };
  const start = () => {
    touch = position();
  };
  const swipe = () => {
    gesture = touch && { ...touch, time: performance.now() };
    confirm();
  };
  const events = { passive: true, capture: true };
  viewport.addEventListener('mousemove', point, events);
  viewport.addEventListener('wheel', wheel, events);
  viewport.addEventListener('scroll', confirm, events);
  stage.addEventListener('touchstart', start, events);
  stage.addEventListener('touchmove', swipe, events);
  return () => {
    viewport.removeEventListener('mousemove', point, true);
    viewport.removeEventListener('wheel', wheel, true);
    viewport.removeEventListener('scroll', confirm, true);
    stage.removeEventListener('touchstart', start, true);
    stage.removeEventListener('touchmove', swipe, true);
  };
}

export function followScoreRegion(stage: HTMLElement, selector?: string): () => void {
  // PDF pages may have different sizes and finish rendering after the transport moves to them.
  const surface = stage.querySelector('.score-page-surface');
  const observer =
    typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(() => revealScoreRegion(stage, selector));
  if (surface) observer?.observe(surface);
  const page = stage.closest('.score-page');
  const toolbar = page?.querySelector('.score-toolbar');
  const playback = page?.querySelector('.score-playback');
  if (toolbar) observer?.observe(toolbar);
  if (playback) observer?.observe(playback);
  // Run before the first paint with the new highlight. Recheck after layout has settled.
  revealScoreRegion(stage, selector);
  const frame = requestAnimationFrame(() => revealScoreRegion(stage, selector));
  return () => {
    cancelAnimationFrame(frame);
    observer?.disconnect();
  };
}
