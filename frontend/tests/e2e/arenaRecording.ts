import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';

const ffmpeg = promisify(execFile);

export async function recordArena(page: Page, directory: string) {
  const session = await page.context().newCDPSession(page);
  const frames: { data: string; at: number }[] = [];
  let started: number | undefined = performance.now();
  let elapsed = 0;
  const position = () => elapsed + (started === undefined ? 0 : performance.now() - started);
  session.on('Page.screencastFrame', frame => {
    void session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
    const at = position();
    if (started !== undefined) frames.push({ data: frame.data, at });
  });
  await session.send('Page.startScreencast', { format: 'jpeg', quality: 78, maxWidth: 1440, maxHeight: 900, everyNthFrame: 2 });
  function pause() {
    elapsed = position();
    started = undefined;
  }
  async function finish() {
    await sleep(1200);
    pause();
    await session.send('Page.stopScreencast');
    await session.detach();
    if (frames.length < 5) throw new Error('Chromium did not produce enough video frames');
    const source = join(directory, 'frames');
    await mkdir(source, { recursive: true });
    const manifest = ['ffconcat version 1.0'];
    const end = Math.max(18_000, Math.min(24_000, elapsed));
    const scale = Math.min(1, end / elapsed);
    for (const [index, frame] of frames.entries()) {
      const name = index + '.jpg';
      await writeFile(join(source, name), Buffer.from(frame.data, 'base64'));
      const from = index ? frame.at * scale : 0;
      const next = frames[index + 1];
      const till = next ? next.at * scale : end;
      manifest.push(`file '${name}'`, `duration ${((till - from) / 1000).toFixed(5)}`);
    }
    manifest.push(`file '${frames.length - 1}.jpg'`);
    await writeFile(join(source, 'sequence.ffconcat'), manifest.join('\n') + '\n', 'utf8');
    await ffmpeg('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-i', 'sequence.ffconcat', '-t', String(end / 1000),
      '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-movflags', '+faststart',
      join(directory, 'arena-interaction.mp4')], { cwd: source, windowsHide: true });
  }
  return { pause, resume: () => { started ??= performance.now(); }, finish };
}
