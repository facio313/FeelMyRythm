import { within } from '@testing-library/react';
import type { createMemoryRouter } from 'react-router-dom';
import { onTestFailed, onTestFinished } from 'vitest';

/** Report the outstanding step even if a test times out between two assertions. */
export function observeEditorJourney(router: ReturnType<typeof createMemoryRouter>) {
  const began = performance.now();
  const steps: string[] = [];
  const phase = (name: string) => {
    steps.push(name + ' @ ' + Math.round(performance.now() - began) + ' ms');
  };
  // Vitest invokes onTestFailed after Testing Library's cleanup. Retain the
  // last mounted editor state so teardown cannot erase a pending operation.
  let mounted: Element | null = null;
  let lastEditor: { loading: boolean; saving: boolean; dialogs: number } | undefined;
  const observe = new MutationObserver(() => {
    mounted ??= document.querySelector('.editor-page');
    if (!mounted?.isConnected) return;
    lastEditor = {
      loading: mounted.getAttribute('aria-busy') === 'true',
      saving: !!mounted.querySelector('button[aria-busy=true]'),
      dialogs: document.querySelectorAll('[role=dialog]').length,
    };
  });
  observe.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-busy'],
  });
  onTestFinished(() => observe.disconnect());
  phase('opening route');
  onTestFailed(() => {
    console.error('Editor journey', {
      steps,
      path: router.state.location.pathname,
      navigation: router.state.navigation.state,
      lastEditor,
    });
  });
  return phase;
}

// Scope the query to one real action bar. Full-page role lookup also scans
// every section, jump, expression and preview control on each render.
export function editorAction(name: string) {
  const header = document.querySelector<HTMLElement>('.editor-page .page-header');
  if (!header) throw new Error('Editor header not ready');
  return within(header).getByRole('button', { name });
}
