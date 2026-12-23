import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import styles from './ArenaDialog.module.css';

export function ArenaDialog({ title, wide, locked, settled, close, children, variant }: {
  title: string; wide?: boolean; locked?: boolean; settled?: boolean; close: () => void; variant?: 'play';
  children: (dismiss: () => void) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [closing, setClosing] = useState(false);
  useLayoutEffect(() => {
    const node = dialog.current!;
    const opener = document.activeElement;
    node.showModal();
    node.querySelector<HTMLElement>('[data-initial]')?.focus({ preventScroll: true });
    return () => {
      clearTimeout(timer.current);
      node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (!settled || closing) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { close(); return; }
    setClosing(true);
    timer.current = setTimeout(close, 160);
  }, [settled, closing, close]);

  function dismiss() {
    if (locked || closing || settled) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { close(); return; }
    setClosing(true);
    timer.current = setTimeout(close, 160);
  }

  function contain(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab') return;
    const focusable = [...event.currentTarget.querySelectorAll<HTMLElement>('button, input, select, a[href], [tabindex]')]
      .filter(node => !node.matches(':disabled,[tabindex="-1"]') && node.getClientRects().length);
    const first = focusable[0], last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-label={title} data-wide={wide} data-closing={closing} data-variant={variant}
    onCancel={event => { event.preventDefault(); dismiss(); }} onKeyDown={contain}>
    <div className={styles.heading}>
      <h2>{title}</h2><button onClick={dismiss} disabled={locked || closing || settled} aria-label="关闭" data-initial>×</button>
    </div>
    {children(dismiss)}
  </dialog>;
}
