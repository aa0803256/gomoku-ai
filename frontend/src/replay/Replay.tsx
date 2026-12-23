import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArenaTopBar } from '../arena/ArenaTopBar';
import { arenaApi } from '../arena/protocol';
import type { GameRecord, Summary, Tournament } from '../arena/protocol';

import arena from '../arena/Arena.module.css';
import { ReplayDesk } from './ReplayDesk';
import { parseImported, validateRecord } from './replayImport';
import type { ImportedGame } from './replayImport';
import { replayable, replayPlayerLabel, replayStep, validArchiveId } from './replayModel';
import styles from './Replay.module.css';

type Archive = { record: GameRecord; event?: Tournament };
type Load = { key: string; archive?: Archive; event?: Tournament; error?: string };
const date = (value: string) => value.slice(0, 16).replace('T', ' ');
const eventCaption = (event: Summary | Tournament) => {
  const source = event.source?.match(/^\d{4}-(\d\d-\d\d)(?:-(\d\d)(\d\d)\d\d)?(?:-|$)/);
  if (source) return `实验归档 · ${source[1]}${source[2] ? ` ${source[2]}:${source[3]}` : ''}`;
  return event.source?.replaceAll('-', ' ') || `${event.kind === 'human' ? '人机对战' : '双循环赛'} · ${date(event.created_at)}`;
};
const importCache = new Map<string, ImportedGame>();
const message = (error: unknown) => error instanceof Error ? error.message : '无法读取棋谱。';

function unpack(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object' && 'games' in value && Array.isArray(value.games)) return value.games;
  return [value];
}

export default function Replay() {
  const [params, update] = useSearchParams();
  const gameId = params.get('game'), eventId = params.get('event');
  const local = params.get('local') === '1';
  const study = params.get('study') === '1';
  const key = `${gameId ?? ''}/${eventId ?? ''}`;
  const [history, setHistory] = useState<Summary[]>();
  const [historyError, setHistoryError] = useState('');
  const [retry, setRetry] = useState(0);
  const [load, setLoad] = useState<Load>();
  const [imports, setImports] = useState(() => [...importCache.values()]);
  const [importReport, setImportReport] = useState<{ accepted: number; errors: string[] }>();
  const [importing, setImporting] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const directory = useRef<HTMLInputElement>(null);
  const batch = useRef<AbortController | undefined>(undefined);
  const index = useRef(params);
  index.current = params;

  useEffect(() => {
    const request = new AbortController();
    void arenaApi.history(request.signal).then(result => {
      if (!request.signal.aborted) { setHistory(result); setHistoryError(''); }
    }).catch(error => {
      if (!request.signal.aborted) { setHistory([]); setHistoryError(message(error)); }
    });
    return () => request.abort();
  }, [retry]);
  useEffect(() => { directory.current?.setAttribute('webkitdirectory', ''); return () => batch.current?.abort(); }, []);

  const fallback = !gameId && !eventId ? history?.find(item => item.completed_count > 0)?.tournament_id : undefined;
  const historyReady = history !== undefined;
  useEffect(() => {
    if (local || !gameId && !eventId && !historyReady) return;
    const request = new AbortController();
    async function open() {
      let event: Tournament | undefined;
      try {
        if (gameId !== null && !validArchiveId(gameId) || eventId !== null && !validArchiveId(eventId)) throw new Error('棋谱链接无效。');
        if (!gameId) {
          const target = eventId ?? fallback;
          if (!target) throw new Error('暂无可复盘的棋谱。');
          event = await arenaApi.tournament(target, request.signal);
          if (!replayable(event).length) throw new Error('该赛事暂无已保存棋谱。');
        }
        const record = validateRecord(await arenaApi.game(gameId ?? replayable(event!).at(-1)!.game_id, request.signal));
        if (eventId && record.tournament_id !== eventId) throw new Error('棋局不属于所选赛事。');
        event ??= await arenaApi.tournament(record.tournament_id, request.signal);
        if (!request.signal.aborted) setLoad({ key, archive: { record, event }, event });
      } catch (error) {
        if (!request.signal.aborted) setLoad({ key, event, error: message(error) });
      }
    }
    void open();
    return () => request.abort();
  }, [key, gameId, eventId, fallback, historyReady, retry, local]);

  const remote = load?.key === key || gameId && load?.archive?.record.game_id === gameId && (!eventId || load.event?.tournament_id === eventId) ? load : undefined;
  const localGame = gameId ? importCache.get(gameId) : imports.at(0);
  const current = local ? localGame ? { key, archive: { record: localGame.record } } : { key, error: '该链接指向本地棋谱。请重新导入原文件。' } : remote;
  const archive = current?.archive, event = current?.event;
  const archiveId = archive?.record.game_id;
  const step = archive ? replayStep(params.get('step'), archive.record.moves.length) : 0;
  const eventValue = local ? 'local' : eventId ?? event?.tournament_id ?? '';
  const navigate = useRef(update);
  navigate.current = update;
  const seek = useCallback((value: number, openStudy?: boolean) => {
    if (!archiveId) return;
    navigate.current({ game: archiveId, ...(local ? { local: '1' } : eventId ? { event: eventId } : {}),
      step: String(value), ...(openStudy ? { study: '1' } : {}) }, { replace: !openStudy });
  }, [archiveId, eventId, local]);

  async function importFiles(files: FileList | null) {
    const selected = [...(files ?? [])].filter(item => /\.json(?:l|lines)?$/i.test(item.name));
    if (!selected.length) { setImportReport({ accepted: 0, errors: ['请选择含 JSON 或 JSON Lines 棋谱的文件。'] }); return; }
    batch.current?.abort();
    const request = new AbortController();
    batch.current = request;
    const errors: string[] = [], accepted: ImportedGame[] = [];
    setImporting(true);
    setImportReport(undefined);
    if (selected.length > 500 || selected.reduce((size, item) => size + item.size, 0) > 100 * 1024 * 1024) {
      setImporting(false);
      setImportReport({ accepted: 0, errors: ['单次导入最多 500 个文件，合计不超过 100 MiB。'] });
      return;
    }
    for (const source of selected) {
      if (request.signal.aborted) return;
      const name = source.webkitRelativePath || source.name;
      try {
        if (source.size > 32 * 1024 * 1024) throw new Error('单个文件不能超过 32 MiB。');
        const content = (await source.text()).replace(/^\uFEFF/, '');
        const records: unknown[] = /\.json(?:l|lines)$/i.test(source.name)
          ? content.split(/\r?\n/).flatMap((line, i) => {
            if (!line.trim()) return [];
            try { return unpack(JSON.parse(line)); } catch { errors.push(`${name} · 第 ${i + 1} 行无法解析。`); return []; }
          }) : unpack(JSON.parse(content));
        if (!records.length) throw new Error('该文件没有可读取的棋谱。');
        for (const [i, value] of records.entries()) {
          if (request.signal.aborted) return;
          try { accepted.push(await parseImported(value)); }
          catch (error) { errors.push(`${name}${records.length > 1 ? ` · 第 ${i + 1} 条` : ''} · ${message(error)}`); }
        }
      } catch (error) { errors.push(`${name} · ${message(error)}`); }
    }
    if (request.signal.aborted) return;
    const imported: ImportedGame[] = [];
    for (const item of accepted) {
      const existing = importCache.get(item.record.game_id);
      if (existing && existing.fingerprint !== item.fingerprint) {
        errors.push(`棋局 ${item.record.game_id} 的内容与已导入记录不同。`);
        continue;
      }
      importCache.set(item.record.game_id, item);
      imported.push(item);
    }
    setImports([...importCache.values()]);
    setImportReport({ accepted: imported.length, errors });
    setImporting(false);
    if (!imported.length) return;
    const wanted = index.current.get('game');
    const recover = index.current.get('local') === '1' && wanted && importCache.has(wanted);
    navigate.current({ game: recover ? wanted : imported[0].record.game_id, local: '1',
      step: recover ? index.current.get('step') ?? '0' : '0' });
  }

  return <div className={arena.room}>
    <ArenaTopBar />
    <main className={styles.lab}>
      <header className={styles.header}>
        <h1>复盘实验室</h1>
        <div className={styles.selectors}>
          <label>赛事<select aria-label="选择赛事" value={eventValue} onChange={change => {
            const value = change.target.value;
            update(value === 'local' ? { local: '1' } : value ? { event: value } : {});
          }}>
            <option value="">最近存档</option>
            {(local || imports.length > 0) && <option value="local">本地导入 · {imports.length} 局</option>}
            {eventValue && !local && !history?.some(item => item.tournament_id === eventValue) && <option value={eventValue}>{event ? eventCaption(event) : '所选赛事'}</option>}
            {history?.map(item => <option key={item.tournament_id} value={item.tournament_id}>{eventCaption(item)} · {item.completed_count} 局</option>)}
          </select></label>
          <label>对局<select aria-label="选择对局" value={archiveId ?? ''} disabled={local ? !imports.length : !event || !replayable(event).length}
            onChange={change => { if (change.target.value) update({ game: change.target.value, step: '0', ...(local ? { local: '1' } : event ? { event: event.tournament_id } : {}) }); }}>
            <option value="">选择对局</option>
            {local ? imports.map(({ record }) => <option key={record.game_id} value={record.game_id}>
              {record.sequence ? `第 ${record.sequence} 局 · ` : ''}{replayPlayerLabel(record.black.player_id, [record.black])} / {replayPlayerLabel(record.white.player_id, [record.white])}
            </option>) : event && replayable(event).map(fixture => <option key={fixture.game_id} value={fixture.game_id}>
              第 {fixture.sequence} 局 · {replayPlayerLabel(fixture.black_id, event.players)} / {replayPlayerLabel(fixture.white_id, event.players)}{fixture.draft ? ' · 中断' : ''}
            </option>)}
          </select></label>
          <div className={styles.files}>
            <input ref={file} hidden type="file" accept=".json,.jsonl,.jsonlines" multiple aria-label="本地棋谱文件" onChange={change => { void importFiles(change.target.files); change.target.value = ''; }} />
            <input ref={directory} hidden type="file" multiple aria-label="本地棋谱目录" onChange={change => { void importFiles(change.target.files); change.target.value = ''; }} />
            <button type="button" disabled={importing} onClick={() => file.current?.click()}>导入棋谱</button>
            <button type="button" disabled={importing} onClick={() => directory.current?.click()}>导入目录</button>
          </div>
        </div>
      </header>
      {historyError && !local && <p className={styles.hint} role="alert">赛事目录读取失败。{historyError}</p>}
      {importing && <p className={styles.hint} role="status">正在逐份校验棋谱…</p>}
      {importReport && <div className={styles.importReport} role="status">
        <span>已读入 {importReport.accepted} 局{importReport.errors.length > 0 && ` · ${importReport.errors.length} 条错误`}</span>
        {importReport.errors.length > 0 && <details><summary>查看错误</summary><ul>{importReport.errors.slice(0, 50).map((error, i) => <li key={i}>{error}</li>)}</ul></details>}
        <button aria-label="关闭导入结果" onClick={() => setImportReport(undefined)}>×</button>
      </div>}
      {!current && <p className={styles.empty} role="status">正在读取棋谱…</p>}
      {current?.error && <div className={styles.empty}><p role="alert">{current.error}</p>{!local && <button onClick={() => { setLoad(undefined); setRetry(value => value + 1); }}>重试</button>}</div>}
      {archive && <>
        <ReplayDesk key={`${local ? 'local' : 'server'}:${archiveId}`} record={archive.record} event={archive.event} step={step} seek={seek} study={study}
          source={<div className={styles.source}>
        <details className={styles.archiveInfo}><summary>棋谱标识</summary><p>棋局 <code>{archiveId}</code></p>{event && <p>赛事 <code>{event.tournament_id}</code></p>}{event?.source && <p>来源 <code>{event.source}</code></p>}</details>
        {!local && <a className={styles.legacy} href={`/static/lab.html?game=${archiveId}&step=${step + archive.record.initial_moves.length}`}>在旧版复盘中打开</a>}
          </div>} />
      </>}
    </main>
  </div>;
}
