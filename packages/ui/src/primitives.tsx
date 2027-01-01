import * as Dialog from '@radix-ui/react-dialog';
import { createPortal } from 'react-dom';
import * as Toast from '@radix-ui/react-toast';
import { X } from 'lucide-react';
import { followDialogSegment, watchDialogTrigger } from './dialogSegment';
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'default' | 'compact' | 'icon';
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'secondary', size = 'default', type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn('fmr-button', `fmr-button--${variant}`, `fmr-button--${size}`, className)}
      {...props}
    />
  );
});

export function Card({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <section className={cn('fmr-card', className)} {...props} />;
}

export interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string;
  error?: string;
}

export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field(
  { id, label, hint, error, className, ...props },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? `fmr-field-${generatedId.replaceAll(':', '')}`;
  const descriptionId = hint || error ? `${inputId}-description` : undefined;
  return (
    <label className="fmr-field" htmlFor={inputId}>
      <span className="fmr-field__label" id={`${inputId}-label`}>
        {label}
      </span>
      <input
        ref={ref}
        id={inputId}
        className={cn('fmr-input', error && 'fmr-input--error', className)}
        aria-labelledby={props['aria-label'] ? undefined : `${inputId}-label`}
        aria-invalid={Boolean(error)}
        aria-describedby={descriptionId}
        {...props}
      />
      {descriptionId ? (
        <span id={descriptionId} className={cn('fmr-field__hint', error && 'fmr-field__error')}>
          {error ?? hint}
        </span>
      ) : null}
    </label>
  );
});

export function StatusBadge({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'success' | 'danger' | 'info' | 'warning';
  children: ReactNode;
}) {
  return <span className={cn('fmr-badge', `fmr-badge--${tone}`)}>{children}</span>;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="fmr-empty">
      {icon}
      <h2>{title}</h2>
      <p>{description}</p>
      {action}
    </div>
  );
}

const DialogFeedback = createContext<{
  registerPanel: (element: HTMLDivElement | null) => void | (() => void);
  clickedButton: () => HTMLElement | null;
} | null>(null);

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  initialFocus,
  dismissible = true,
  returnFocusRef,
}: {
  initialFocus?: 'title';
  dismissible?: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const { registerPanel, clickedButton } = useContext(DialogFeedback) ?? {};
  const opener = useRef<HTMLElement | null>(null);
  const contentRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      const clicked = clickedButton?.();
      const active =
        returnFocusRef?.current ?? (clicked?.isConnected ? clicked : document.activeElement);
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      return followDialogSegment(element, opener.current);
    },
    [clickedButton, returnFocusRef],
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  const originalUrl = useRef<string>('');
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next || dismissible) onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fmr-dialog__overlay" />
        <Dialog.Content
          className="fmr-dialog__content"
          ref={contentRef}
          onEscapeKeyDown={(event) => {
            if (!dismissible) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (!dismissible) event.preventDefault();
          }}
          {...(!description ? { 'aria-describedby': undefined } : {})}
          onOpenAutoFocus={(event) => {
            originalUrl.current = window.location.href;
            if (initialFocus === 'title' && headingRef.current) {
              event.preventDefault();
              headingRef.current.focus({ preventScroll: true });
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const active = document.activeElement;
            if (active && active !== document.body && !active.closest('[role="dialog"]')) return;
            const target = opener.current;
            // A delayed close can run after another portal opens. Only its own
            // controls can receive focus while that dialog remains in front.
            const front = document.querySelector<HTMLElement>(
              '.fmr-dialog__content[data-state="open"]:not([aria-hidden="true"])',
            );
            if (front && !front.contains(target)) return;
            if (
              target?.isConnected &&
              !target.matches(':disabled') &&
              originalUrl.current === window.location.href
            ) {
              target.focus({ preventScroll: true });
              if (document.activeElement === target) return;
            }
            if (front) return;
            const heading = document.querySelector<HTMLElement>('#main-content h1, main h1');
            if (heading) {
              if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
              heading.focus({ preventScroll: true });
            }
          }}
        >
          <Dialog.Title className="fmr-dialog__title" ref={headingRef} tabIndex={-1}>
            {title}
          </Dialog.Title>
          {description ? (
            <Dialog.Description className="fmr-dialog__description">
              {description}
            </Dialog.Description>
          ) : null}
          {children}
          {registerPanel ? <div ref={registerPanel} className="fmr-dialog__feedback" /> : null}
          {dismissible ? (
            <Dialog.Close asChild>
              <Button className="fmr-dialog__close" size="icon" variant="ghost" aria-label="닫기">
                <X aria-hidden size={20} />
              </Button>
            </Dialog.Close>
          ) : null}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface ToastMessage {
  id: number;
  title: string;
  description?: string;
  tone?: 'neutral' | 'success' | 'danger' | 'info';
  urgent?: boolean;
}

interface ToastContextValue {
  notify: (message: Omit<ToastMessage, 'id'>) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState<ToastMessage[]>([]);
  const sequence = useRef(0);
  const [panels, setPanels] = useState<HTMLDivElement[]>([]);
  const displayed = useRef(new WeakMap<HTMLDivElement, number>());
  // The most recently opened dialog owns Escape. Keep background messages queued until it closes.
  const registerPanel = useCallback((panel: HTMLDivElement | null) => {
    if (!panel) return;
    setPanels((panels) => [...panels, panel]);
    return () => {
      setPanels((panels) => panels.filter((item) => item !== panel));
      const id = displayed.current.get(panel);
      if (id !== undefined) setMessages((current) => current.filter((item) => item.id !== id));
    };
  }, []);
  const viewport = useRef<HTMLOListElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const notify = useCallback((message: Omit<ToastMessage, 'id'>) => {
    const fresh = { id: ++sequence.current, ...message };
    setMessages((current) => {
      const duplicate = current.findIndex(
        (item) =>
          item.title === message.title &&
          item.description === message.description &&
          item.tone === message.tone &&
          item.urgent === message.urgent,
      );
      if (duplicate >= 0) return current.map((item, index) => (index === duplicate ? fresh : item));
      return message.urgent ? [fresh, ...current] : [...current, fresh];
    });
  }, []);
  const value = useMemo(() => ({ notify }), [notify]);
  const trigger = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => watchDialogTrigger(trigger), []);
  const feedback = useMemo(
    () => ({ registerPanel, clickedButton: () => trigger.current }),
    [registerPanel],
  );
  const panel = panels.at(-1);
  const inline = panel ? messages.find((item) => item.urgent || item.tone === 'danger') : undefined;
  const message = panel ? undefined : messages[0];
  useLayoutEffect(() => {
    if (panel && inline) displayed.current.set(panel, inline.id);
  }, [panel, inline]);
  useEffect(() => {
    if (!message) return;
    function read(event: KeyboardEvent) {
      if (
        (event.code !== 'F8' && event.key !== 'F8') ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.metaKey ||
        document.querySelector('[role="dialog"]')
      )
        return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && !viewport.current?.contains(active))
        origin.current = active;
      event.preventDefault();
      close.current?.focus();
    }
    document.addEventListener('keydown', read);
    return () => document.removeEventListener('keydown', read);
  }, [message]);
  useLayoutEffect(() => {
    const target = origin.current;
    if (!target) return;
    const active = document.activeElement;
    if (active === document.body || viewport.current?.contains(active)) {
      if (message) {
        close.current?.focus();
        return;
      }
      if (target.isConnected && !target.closest('[inert]')) target.focus({ preventScroll: true });
    }
    origin.current = null;
  }, [message]);

  return (
    <ToastContext.Provider value={value}>
      <Toast.Provider duration={4000} swipeDirection="right" label="알림">
        <DialogFeedback.Provider value={feedback}>{children}</DialogFeedback.Provider>
        {panel && inline
          ? createPortal(
              <div className="fmr-dialog__notice" role={inline.urgent ? 'alert' : 'status'}>
                <div>
                  <strong>{inline.title}</strong>
                  {inline.description ? <p>{inline.description}</p> : null}
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="알림 닫기"
                  onClick={() => {
                    panel
                      .closest('[role="dialog"]')
                      ?.querySelector<HTMLElement>('.fmr-dialog__title')
                      ?.focus();
                    setMessages((current) => current.filter((item) => item.id !== inline.id));
                  }}
                >
                  <X aria-hidden size={18} />
                </Button>
              </div>,
              panel,
            )
          : null}
        {message ? (
          <Toast.Root
            key={message.id}
            className={cn('fmr-toast', `fmr-toast--${message.tone ?? 'neutral'}`)}
            type={message.urgent ? 'foreground' : 'background'}
            defaultOpen
            onOpenChange={(open) => {
              if (!open) setMessages((current) => current.filter((item) => item.id !== message.id));
            }}
          >
            <div>
              <Toast.Title className="fmr-toast__title">{message.title}</Toast.Title>
              {message.description ? (
                <Toast.Description className="fmr-toast__description">
                  {message.description}
                </Toast.Description>
              ) : null}
            </div>
            <Toast.Close asChild>
              <Button ref={close} size="icon" variant="ghost" aria-label="알림 닫기">
                <X aria-hidden size={18} />
              </Button>
            </Toast.Close>
          </Toast.Root>
        ) : null}
        <Toast.Viewport
          ref={viewport}
          className="fmr-toast__viewport"
          hotkey={[]}
          label={message ? '알림 목록 (F8)' : '알림 목록'}
          aria-label="알림 목록"
        />
      </Toast.Provider>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToast must be used inside ToastProvider');
  return value;
}
