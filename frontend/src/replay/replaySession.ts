import { createStore } from 'zustand/vanilla';
import type { Algorithm, Mode } from './analysisModel';

export function replaySession() {
  return createStore(() => ({
    mode: 'record' as Mode, algorithm: 'alpha' as Algorithm,
    frames: {} as Record<string, number>, speed: 1, analysisSpeed: 1,
    player: null as 'game' | 'analysis' | null,
    heat: false, reverse: false, minimax: false, teachingExample: false,
    focus: undefined as number | undefined, hover: undefined as number | undefined, preview: undefined as number[] | undefined,
  }));
}
export type ReplaySession = ReturnType<typeof replaySession>;
