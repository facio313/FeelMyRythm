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

export function followScoreRegion(stage: HTMLElement, selector?: string): () => void {
  // PDF pages may have different sizes and finish rendering after the transport moves to them.
  const surface = stage.querySelector('.score-page-surface');
  const observer = new ResizeObserver(() => revealScoreRegion(stage, selector));
  if (surface) observer.observe(surface);
  const frame = requestAnimationFrame(() => revealScoreRegion(stage, selector));
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
  };
}
