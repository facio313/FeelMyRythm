import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';

interface Props {
  tags: readonly string[];
  selected: string;
  onSelect: (tag: string) => void;
  label: string;
  manual?: boolean;
  children: ReactNode;
}

export function PracticeTagTabs({
  tags,
  selected,
  onSelect,
  label,
  manual = false,
  children,
}: Props) {
  const id = useId();
  const tabs = ['', ...tags];
  const active = tabs.includes(selected) ? selected : '';
  const [focused, setFocused] = useState<string>();
  const tabStop = manual && focused !== undefined && tabs.includes(focused) ? focused : active;
  const tabId = (tag: string) => `${id}-tag-${encodeURIComponent(tag)}`;

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowLeft':
        next = (index + tabs.length - 1) % tabs.length;
        break;
      case 'ArrowRight':
        next = (index + 1) % tabs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const tag = tabs[next]!;
    document.getElementById(tabId(tag))?.focus();
    if (!manual) onSelect(tag);
  }

  return (
    <>
      {tags.length > 0 && (
        <div
          className="score-parts"
          role="tablist"
          aria-label={label}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
          }}
        >
          {tabs.map((tag, index) => (
            <button
              type="button"
              role="tab"
              key={tag}
              id={tabId(tag)}
              aria-selected={tag === active}
              aria-controls={`${id}-versions`}
              tabIndex={tag === tabStop ? 0 : -1}
              onFocus={() => {
                if (manual) setFocused(tag);
              }}
              className={tag === active ? 'score-part--active' : ''}
              onClick={() => onSelect(tag)}
              onKeyDown={(event) => navigate(event, index)}
            >
              {tag ? '#' + tag : '전체'}
            </button>
          ))}
        </div>
      )}
      <div
        id={`${id}-versions`}
        role={tags.length ? 'tabpanel' : undefined}
        aria-labelledby={tags.length ? tabId(active) : undefined}
      >
        {children}
      </div>
    </>
  );
}
