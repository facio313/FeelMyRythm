import { useLayoutEffect, useRef } from 'react';

/** Reserve just the part of the scrollport covered by the fixed save bar.
 * The mobile navigation may already have its own grid row or disappear
 * while the software keyboard is active. */
export function useEditorSaveBar(ready: boolean) {
  const saveBar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = saveBar.current;
    const content = bar?.closest<HTMLElement>('.app-content');
    if (!ready || !bar || !content) return;
    const visual = window.visualViewport;
    const nav = content.parentElement?.querySelector<HTMLElement>('.bottom-nav');
    const gap = 12;
    let frame: number | undefined;
    const update = () => {
      frame = undefined;
      if (!bar.offsetHeight) {
        content.style.removeProperty('--editor-clearance');
        delete content.dataset.editorOverlay;
        delete bar.dataset.inline;
        return;
      }
      const bounds = content.getBoundingClientRect();
      const top = Math.max(bounds.top, visual?.offsetTop ?? 0);
      const navTop = nav?.offsetHeight ? nav.getBoundingClientRect().top : innerHeight;
      const bottom = Math.min(
        bounds.bottom,
        navTop,
        (visual?.offsetTop ?? 0) + (visual?.height ?? innerHeight),
      );
      // With a very short viewport, put the save action back in document flow.
      // Also keep it in flow if the on-screen keyboard covers the fixed action.
      const inline =
        bottom - top < bar.offsetHeight + 2 * 48 + 2 * gap ||
        (visual && visual.offsetTop + visual.height < Math.min(bounds.bottom, navTop) - gap);
      if (inline) bar.dataset.inline = 'true';
      else delete bar.dataset.inline;
      const available = inline ? bottom : Math.min(bottom, bar.getBoundingClientRect().top);
      const clearance = Math.max(0, bounds.bottom - available) + gap;
      content.style.setProperty('--editor-clearance', Math.ceil(clearance) + 'px');
      content.dataset.editorOverlay = 'true';
      const target = document.activeElement;
      if (
        !(target instanceof HTMLElement) ||
        target === content ||
        !content.contains(target) ||
        (!inline && bar.contains(target))
      )
        return;
      const rect = target.getBoundingClientRect();
      const delta =
        rect.top < top + gap || rect.height > available - top - 2 * gap
          ? rect.top - top - gap
          : Math.max(0, rect.bottom - available + gap);
      if (Math.abs(delta) >= 1) content.scrollTop += delta;
    };
    const queue = () => {
      if (frame === undefined) frame = window.requestAnimationFrame(update);
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(queue) : undefined;
    observer?.observe(bar);
    observer?.observe(content);
    if (nav) observer?.observe(nav);
    content.addEventListener('focusin', queue);
    window.addEventListener('resize', queue);
    visual?.addEventListener('resize', queue);
    visual?.addEventListener('scroll', queue);
    update();
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      content.removeEventListener('focusin', queue);
      window.removeEventListener('resize', queue);
      visual?.removeEventListener('resize', queue);
      visual?.removeEventListener('scroll', queue);
      content.style.removeProperty('--editor-clearance');
      delete content.dataset.editorOverlay;
      delete bar.dataset.inline;
    };
  }, [ready]);
  return saveBar;
}
