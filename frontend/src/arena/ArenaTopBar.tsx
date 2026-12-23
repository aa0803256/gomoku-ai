import { Navigation } from '../Navigation';
import type { Connection } from './connection';
import styles from './Arena.module.css';

export function ArenaTopBar({ connection }: { connection?: Connection }) {
  return <Navigation>
    {connection && <span className={styles.connection} data-connection={connection} role="status">
      {{ connecting: '正在连接', online: '实况已连接', offline: '连接中断 · 正在重连' }[connection]}
    </span>}
  </Navigation>;
}
