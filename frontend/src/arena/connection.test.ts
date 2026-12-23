import { afterEach, expect, it, vi } from 'vitest';
import { subscribeLive } from './connection';

afterEach(() => vi.useRealTimers());

class Socket extends EventTarget {
  close() { this.dispatchEvent(new Event('close')); }
  sendFrame(revision: number) {
    this.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'SNAPSHOT', revision, tournament: null, players: [], game: null, save_error: null }),
    }));
  }
}

it('uses one connection on mount, accepts a reset revision after reconnect, and cancels pending retry on exit', async () => {
  vi.useFakeTimers();
  const accepted: [number, boolean][] = [];
  const statuses: string[] = [];
  const sockets: Socket[] = [];
  const settings = {
    open() {
      const socket = new Socket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    accept: async (snapshot: { revision: number }, first: boolean) => { accepted.push([snapshot.revision, first]); },
    status: (state: string) => { statuses.push(state); },
  };
  subscribeLive(settings)();
  const stop = subscribeLive(settings);
  await vi.advanceTimersByTimeAsync(0);
  expect(sockets).toHaveLength(1);
  sockets[0].sendFrame(90);
  sockets[0].sendFrame(90);
  sockets[0].sendFrame(91);
  await vi.advanceTimersByTimeAsync(0);
  expect(accepted).toEqual([[90, true], [91, false]]);
  sockets[0].close();
  await vi.advanceTimersByTimeAsync(799);
  expect(sockets).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  sockets[1].sendFrame(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(accepted.at(-1)).toEqual([1, true]);
  expect(statuses).toEqual(['online', 'offline', 'online']);
  sockets[1].close();
  stop();
  await vi.runAllTimersAsync();
  expect(sockets).toHaveLength(2);
});
