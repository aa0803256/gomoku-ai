import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

// Keep recent history entries in this tab only. Scrubbing uses REPLACE and must not scroll.
const offsets = new Map<string, number>();

export function PagePosition() {
  const { key, pathname, hash } = useLocation();
  const type = useNavigationType();
  const previous = useRef(pathname);

  useLayoutEffect(() => {
    const original = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    return () => { history.scrollRestoration = original; };
  }, []);

  useLayoutEffect(() => {
    const changed = previous.current !== pathname;
    previous.current = pathname;
    const y = type === 'POP' ? offsets.get(key) : undefined;
    let observer: ResizeObserver | undefined;
    const stop = () => observer?.disconnect();
    const restore = () => {
      window.scrollTo({ top: y ?? 0, behavior: 'instant' });
      if (window.scrollY >= (y ?? 0) - 1) stop();
    };
    if (y && !hash) {
      // Replay and long archives can finish loading after navigation.
      observer = new ResizeObserver(restore);
      observer.observe(document.body);
      restore();
    } else if (!hash && changed) restore();
    const timer = observer && window.setTimeout(stop, 2500);
    const remember = () => {
      offsets.set(key, window.scrollY);
      if (offsets.size > 60) offsets.delete(offsets.keys().next().value!);
    };
    const events = new AbortController();
    window.addEventListener('scroll', remember, { signal: events.signal, passive: true });
    for (const event of ['wheel', 'pointerdown', 'keydown']) {
      window.addEventListener(event, stop, { signal: events.signal, passive: true });
    }
    return () => {
      events.abort();
      clearTimeout(timer);
      stop();
      remember();
    };
  }, [key, pathname, type, hash]);
  return null;
}
