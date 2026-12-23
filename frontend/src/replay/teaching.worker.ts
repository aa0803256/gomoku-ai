import { teach } from './teaching';

self.addEventListener('message', (event: MessageEvent<{ board: number[]; side: number }>) => {
  const { board, side } = event.data;
  if (board.length !== 225 || board.some(cell => cell !== 0 && cell !== 1 && cell !== 2) || ![1, 2].includes(side)) return;
  self.postMessage(teach(board, side));
});
