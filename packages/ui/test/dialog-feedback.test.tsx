import { useRef, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Modal, ToastProvider, useToast } from '../src';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Notify() {
  const { notify } = useToast();
  return (
    <>
      <input aria-label="일지" defaultValue="다음 마디" />
      <button onClick={() => notify({ title: '저장했습니다', tone: 'success' })}>저장</button>
      <button
        onClick={() => notify({ title: '저장 위치를 선택하세요', tone: 'danger', urgent: true })}
      >
        복구
      </button>
    </>
  );
}

it('leaves the input alone when empty, handles F8 only with a toast and returns to the caret', async () => {
  render(
    <ToastProvider>
      <Notify />
    </ToastProvider>,
  );
  const input = screen.getByRole('textbox') as HTMLInputElement;
  input.focus();
  input.setSelectionRange(2, 3);
  fireEvent.keyDown(input, { key: 'F8', code: 'F8' });
  expect(input).toHaveFocus();
  expect(screen.getByRole('region')).toHaveAccessibleName('알림 목록');
  const send = screen.getByRole('button', { name: '저장' });
  fireEvent.click(send);
  fireEvent.click(send);
  expect(document.querySelectorAll('.fmr-toast')).toHaveLength(1);
  expect(screen.getByRole('region')).toHaveAccessibleName('알림 목록 (F8)');
  const live = await screen.findByRole('status');
  expect(live).toHaveAttribute('aria-live', 'polite');
  await waitFor(() => expect(live).toHaveTextContent('알림 저장했습니다'));
  fireEvent.keyDown(input, { key: 'F8', code: 'F8' });
  const close = screen.getByRole('button', { name: '알림 닫기' });
  expect(close).toHaveFocus();
  fireEvent.click(close);
  await waitFor(() => expect(input).toHaveFocus());
  expect(input.selectionStart).toBe(2);
  expect(input.selectionEnd).toBe(3);
  expect(document.querySelectorAll('.fmr-toast')).toHaveLength(0);
});

it('shows one message at a time and announces urgent action ahead of pending confirmations', async () => {
  render(
    <ToastProvider>
      <Notify />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  fireEvent.click(screen.getByRole('button', { name: '복구' }));
  expect(document.querySelectorAll('.fmr-toast')).toHaveLength(1);
  expect(document.querySelector('.fmr-toast')).toHaveTextContent('저장 위치를 선택하세요');
  expect(await screen.findByRole('status')).toHaveAttribute('aria-live', 'assertive');
  fireEvent.click(screen.getByRole('button', { name: '알림 닫기' }));
  expect(document.querySelector('.fmr-toast')).toHaveTextContent('저장했습니다');
});

it('keeps background notifications from taking Escape away from an active dialog', async () => {
  function Update() {
    const [open, setOpen] = useState(true);
    return (
      <Modal open={open} onOpenChange={setOpen} title="편집">
        <Notify />
      </Modal>
    );
  }
  render(
    <ToastProvider>
      <Update />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  expect(document.querySelector('.fmr-toast')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '복구' }));
  expect(screen.getByRole('dialog')).toContainElement(screen.getByRole('alert'));
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.querySelector('.fmr-toast')).toHaveTextContent('저장했습니다');
  expect(screen.queryByText('저장 위치를 선택하세요')).toBeNull();
});

function LockedDialog() {
  const [open, setOpen] = useState(false);
  const [locked, setLocked] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)}>열기</button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="확인"
        initialFocus="title"
        dismissible={!locked}
      >
        <button onClick={() => setLocked(false)}>마침</button>
      </Modal>
    </>
  );
}

it('uses the opener pane, resets on a single display, and gates dismissal only during an operation', () => {
  const viewport = {
    segments: [
      { left: 0, top: 0, width: 380, height: 840 },
      { left: 400, top: 0, width: 380, height: 840 },
    ],
  };
  vi.stubGlobal('viewport', viewport);
  render(<LockedDialog />);
  const opener = screen.getByRole('button', { name: '열기' });
  opener.focus();
  vi.spyOn(opener, 'getBoundingClientRect').mockReturnValue(new DOMRect(510, 90, 50, 40));
  fireEvent.click(opener);
  const dialog = screen.getByRole('dialog');
  expect(dialog.style.getPropertyValue('--pane-left')).toBe('590px');
  expect(screen.getByRole('heading')).toHaveFocus();
  expect(screen.queryByRole('button', { name: '닫기' })).toBeNull();
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(dialog).toBeVisible();
  viewport.segments = [];
  fireEvent(window, new Event('resize'));
  expect(dialog).not.toHaveAttribute('data-segment');
  fireEvent.click(screen.getByRole('button', { name: '마침' }));
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps the focused pane for a programmatic open, even when a synthetic click carries coordinates', async () => {
  vi.stubGlobal('viewport', {
    segments: [
      { left: 0, top: 0, width: 380, height: 840 },
      { left: 400, top: 0, width: 380, height: 840 },
    ],
  });
  render(
    <ToastProvider>
      <input aria-label="현재 위치" />
      <LockedDialog />
    </ToastProvider>,
  );
  const active = screen.getByRole('textbox');
  const other = screen.getByRole('button', { name: '열기' });
  vi.spyOn(active, 'getBoundingClientRect').mockReturnValue(new DOMRect(490, 70, 150, 40));
  vi.spyOn(other, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 40, 80, 40));
  active.focus();
  fireEvent.click(other, { detail: 1, clientX: 70, clientY: 60 });
  const dialog = screen.getByRole('dialog');
  expect(dialog.style.getPropertyValue('--pane-left')).toBe('590px');
  fireEvent.click(screen.getByRole('button', { name: '마침' }));
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await waitFor(() => expect(active).toHaveFocus());
});

it('returns to the parent dialog despite a delayed callback from a replaced dialog', async () => {
  function Nested() {
    const trigger = useRef<HTMLButtonElement>(null);
    const [notice, showNotice] = useState(false);
    return (
      <Modal open initialFocus="title" onOpenChange={() => {}} title="더보기">
        <button ref={trigger} onClick={() => showNotice(true)}>
          안내
        </button>
        <Modal
          open={notice}
          returnFocusRef={trigger}
          onOpenChange={showNotice}
          title="안내 내용"
          initialFocus="title"
        >
          <button onClick={() => showNotice(false)}>확인</button>
        </Modal>
      </Modal>
    );
  }
  function ReplaceDialog() {
    const [replaced, setReplaced] = useState(false);
    return (
      <>
        <main>
          <h1 tabIndex={-1}>곡 목록</h1>
        </main>
        {replaced ? (
          <Nested />
        ) : (
          <Modal open initialFocus="title" onOpenChange={() => {}} title="이전 창">
            <button onClick={() => setReplaced(true)}>다음</button>
          </Modal>
        )}
      </>
    );
  }
  render(<ReplaceDialog />);
  fireEvent.click(screen.getByRole('button', { name: '다음' }));
  const trigger = screen.getByRole('button', { name: '안내' });
  fireEvent.click(trigger);
  expect(screen.getByRole('heading', { name: '안내 내용' })).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: '확인' }));
  await waitFor(() => expect(trigger).toHaveFocus());
});
