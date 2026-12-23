import { snapshotSchema } from './protocol';
import type { Snapshot } from './protocol';

export type Connection = 'connecting' | 'online' | 'offline';
type Options = {
  open: () => WebSocket;
  accept: (snapshot: Snapshot, first: boolean, signal: AbortSignal) => Promise<void>;
  status: (state: Connection, message?: string) => void;
};

export function subscribeLive({ open, accept, status }: Options) {
  let disposed = false;
  let delay = 800;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let close: (() => void) | undefined;

  function retry(message?: string) {
    status('offline', message);
    timer = setTimeout(connect, delay);
    delay = Math.min(delay * 2, 6000);
  }

  function connect() {
    if (disposed) return;
    let socket: WebSocket;
    try { socket = open(); }
    catch { retry(); return; }
    const lifetime = new AbortController();
    const options = { signal: lifetime.signal };
    let revision: number | undefined;
    let failure: string | undefined;
    let messages = Promise.resolve();

    close = () => {
      lifetime.abort();
      socket.close();
    };
    socket.addEventListener('message', event => {
      messages = messages.then(async () => {
        if (lifetime.signal.aborted) return;
        const frame = snapshotSchema.safeParse(JSON.parse(event.data));
        if (!frame.success) throw new Error('收到无法识别的实时消息');
        if (revision !== undefined && frame.data.revision <= revision) return;
        await accept(frame.data, revision === undefined, lifetime.signal);
        if (lifetime.signal.aborted) return;
        if (revision === undefined) status('online');
        revision = frame.data.revision;
        delay = 800;
      }).catch(error => {
        if (lifetime.signal.aborted) return;
        failure = error instanceof Error ? error.message : '实时同步失败';
        socket.close();
      });
    }, options);
    socket.addEventListener('error', () => socket.close(), options);
    socket.addEventListener('close', () => {
      lifetime.abort();
      close = undefined;
      if (!disposed) retry(failure);
    }, options);
  }

  // StrictMode disposes the first setup synchronously, before a socket is needed.
  timer = setTimeout(connect, 0);
  return () => {
    disposed = true;
    clearTimeout(timer);
    close?.();
  };
}

export function openLiveSocket() {
  const url = new URL('/ws/live', location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return new WebSocket(url);
}
