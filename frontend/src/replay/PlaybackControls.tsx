import { useState } from 'react';
import { replayStep } from './replayModel';
import styles from './Replay.module.css';

type Props = {
  index: number; limit: number; speed: number; playing: boolean;
  seek: (index: number) => void; toggle: () => void; setSpeed: (n: number) => void;
};

export function PlaybackControls({ index, limit, speed, playing, seek, toggle, setSpeed, decision = false, enabled = true }: Props & { decision?: boolean; enabled?: boolean }) {
  const [input, setInput] = useState<{ index: number; value: string }>();
  const lane = decision ? '单步决策' : '棋局回放';
  return <section className={styles.timeline} aria-label={lane}>
    <div className={styles.timelineTitle}><h3>{lane}</h3><output aria-label={decision ? '当前决策帧' : '当前手数'}>
      {enabled ? decision ? `${index + 1} / ${limit + 1} 帧` : `${index} / ${limit} 手` : '无可播放记录'}
    </output></div>
    <input type="range" min={0} max={limit} value={index} disabled={!limit} aria-label={decision ? '决策时间轴' : '棋局时间轴'}
      onChange={event => seek(Number(event.target.value))} />
    <div className={styles.controls}>
      {!decision && <button type="button" aria-label="首手前" disabled={!index} onClick={() => seek(0)}>│◀</button>}
      <button type="button" aria-label={decision ? '上一帧' : '上一手'} disabled={!index} onClick={() => seek(index - 1)}>‹</button>
      <button className={styles.primary} type="button" disabled={!limit} aria-pressed={playing} onClick={toggle}>
        {playing ? decision ? '暂停决策' : '暂停棋局' : decision ? '播放决策' : '播放棋局'}
      </button>
      <button type="button" aria-label={decision ? '下一帧' : '下一手'} disabled={index >= limit} onClick={() => seek(index + 1)}>›</button>
      {!decision && <button type="button" aria-label="终盘" disabled={index >= limit} onClick={() => seek(limit)}>▶│</button>}
      <select aria-label={decision ? '决策倍速' : '复盘倍速'} value={speed} onChange={event => setSpeed(Number(event.target.value))}>
        {[.5, 1, 2, 4].map(value => <option key={value} value={value}>{value}×</option>)}
      </select>
      {!decision && <form className={styles.jump} onSubmit={event => {
        event.preventDefault();
        seek(replayStep(input?.index === index ? input.value : String(index), limit));
      }}>
        <input type="number" aria-label="跳转手数" min={0} max={limit} required disabled={!limit}
          value={input?.index === index ? input.value : index} onChange={event => setInput({ index, value: event.target.value })} />
        <button type="submit" disabled={!limit}>跳转</button>
      </form>}
    </div>
  </section>;
}
