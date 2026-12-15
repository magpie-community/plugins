import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

export type AppMenuOption = { value: string; label: string };

type AppMenuProps = {
  label: string;
  value: string;
  options: AppMenuOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
};

const GAP = 4;
const EDGE = 8;
const TALLEST = 280;

/**
 * Places an open list against its trigger, in the window's coordinates. The
 * list lives at the end of <body>, so no card that clips its overflow (the
 * panels round their corners that way) cuts it, and it draws above the cards
 * beside it. It opens below the trigger, or above when there is more room
 * there, aligns its left edge with the trigger's, or its right edge when the
 * window ends first, and scrolls inside itself when neither side has room.
 */
function place(trigger: HTMLElement, list: HTMLElement) {
  const r = trigger.getBoundingClientRect();
  const width = document.documentElement.clientWidth;
  const height = document.documentElement.clientHeight;
  list.style.fontSize = getComputedStyle(trigger).fontSize;
  list.style.minWidth = `${Math.round(r.width)}px`;
  list.style.maxWidth = `${Math.max(0, width - EDGE * 2)}px`;
  list.style.maxHeight = `${TALLEST}px`;
  // measured at the window's left edge, where nothing narrows it
  list.style.left = '0px';
  list.style.top = '0px';
  const w = list.offsetWidth;
  const h = list.offsetHeight;
  const below = height - r.bottom - GAP - EDGE;
  const above = r.top - GAP - EDGE;
  const up = h > below && above > below;
  const tall = Math.max(0, Math.min(h, up ? above : below));
  list.style.maxHeight = `${tall}px`;
  const left = r.left + w > width - EDGE ? r.right - w : r.left;
  list.style.left = `${Math.round(Math.max(EDGE, Math.min(left, width - EDGE - w)))}px`;
  list.style.top = `${Math.round(up ? r.top - GAP - tall : r.bottom + GAP)}px`;
  list.dataset.side = up ? 'top' : 'bottom';
}

/** A Magpie-style listbox trigger, with native keyboard semantics. */
export function AppMenu({ label, value, options, onChange, disabled = false }: AppMenuProps) {
  const id = useId();
  const listId = `app-menu-${id.replace(/:/g, '')}`;
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const selected = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const [active, setActive] = useState(selected);

  useEffect(() => setActive(selected), [selected]);
  const labels = options.map((option) => option.label).join('\n');
  useLayoutEffect(() => {
    if (open && button.current && list.current) place(button.current, list.current);
  }, [open, labels]);
  useEffect(() => {
    // the list sits in the window's coordinates: focusing it scrolls nothing
    if (open) list.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const follow = (event: Event) => {
      if (event.target instanceof Node && list.current?.contains(event.target)) return;
      if (button.current && list.current) place(button.current, list.current);
    };
    addEventListener('resize', follow);
    document.addEventListener('scroll', follow, true);
    return () => {
      removeEventListener('resize', follow);
      document.removeEventListener('scroll', follow, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const inside = (node: EventTarget | null) =>
      node instanceof Node && !!(root.current?.contains(node) || list.current?.contains(node));
    const closeOutside = (event: MouseEvent | PointerEvent) => {
      if (!inside(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  const choose = (next: number) => {
    const option = options[next];
    if (!option) return;
    setActive(next);
    onChange(option.value);
    setOpen(false);
    button.current?.focus();
  };

  const move = (delta: number) => {
    if (!options.length) return;
    setActive((current) => (current + delta + options.length) % options.length);
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      if (!open) setOpen(true);
      move(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActive(Math.max(0, options.length - 1));
    } else if (event.key === 'Tab') {
      setOpen(false);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(active);
    }
  };

  return (
    <div className="app-menu" ref={root}>
      <button
        ref={button}
        type="button"
        className="app-menu-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-controls={listId}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setActive(selected);
          setOpen((current) => !current);
        }}
        onKeyDown={(event) => {
          if (
            event.key === 'ArrowDown' ||
            event.key === 'ArrowUp' ||
            event.key === 'Enter' ||
            event.key === ' '
          ) {
            event.preventDefault();
            setActive(selected);
            setOpen(true);
          } else if (event.key === 'Escape') {
            setOpen(false);
          }
        }}
      >
        <span>{options.find((option) => option.value === value)?.label ?? value}</span>
        <span className="app-menu-chevron" aria-hidden="true">
          ⌄
        </span>
      </button>
      {createPortal(
        <div
        id={listId}
        ref={list}
        className="app-menu-list"
        role="listbox"
        aria-label={label}
        aria-activedescendant={`${listId}-option-${active}`}
        tabIndex={open ? 0 : -1}
        hidden={!open}
        onKeyDown={onListKeyDown}
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          if (!root.current?.contains(next) && !list.current?.contains(next)) setOpen(false);
        }}
      >
        {options.map((option, index) => (
          <button
            key={option.value}
            id={`${listId}-option-${index}`}
            type="button"
            role="option"
            aria-selected={option.value === value}
            className={[option.value === value ? 'selected' : '', index === active ? 'active' : '']
              .filter(Boolean)
              .join(' ')}
            tabIndex={-1}
            onMouseEnter={() => setActive(index)}
            onClick={() => choose(index)}
          >
            <span>{option.label}</span>
            {option.value === value && <span aria-hidden="true">✓</span>}
          </button>
        ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
