import { createStore } from 'zustand/vanilla';

type Playback = {
  phase: 'loading' | 'playing' | 'paused' | 'finished';
  count: number;
  winning: boolean;
};

export const createPlaybackStore = () => createStore<Playback>()(() => ({
  phase: 'loading',
  count: 0,
  winning: false,
}));

export type PlaybackStore = ReturnType<typeof createPlaybackStore>;
