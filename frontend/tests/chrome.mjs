import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const output = resolve(repo, '.test-data-frontend');
const site = process.env.GOMOKU_TEST_URL ?? 'http://127.0.0.1:5173';
const prototype = process.env.GOMOKU_PROTOTYPE_URL;
const chrome = [
  process.env.GOMOKU_CHROME, join(process.env.ProgramFiles ?? '/opt', 'Google/Chrome/Application/chrome.exe'),
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(path => path && existsSync(path));
assert.ok(chrome, 'Set GOMOKU_CHROME to an installed Chrome or Chromium binary');
await mkdir(output, { recursive: true });

async function until(action, description, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await action();
    if (result) return result;
    await sleep(60);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

async function runBrowser(disableWebgl, run) {
  const profile = await mkdtemp(join(output, 'chrome-profile-'));
  const args = disableWebgl ? ['--disable-webgl'] : process.env.GOMOKU_GPU === 'default'
    ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const browser = spawn(chrome, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--disable-extensions', '--disable-background-networking', '--disable-background-timer-throttling',
    ...(process.env.GOMOKU_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
    ...args, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  const closed = new Promise(resolve => browser.once('close', resolve));
  const port = await until(async () => {
    try { return Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
    catch { return 0; }
  }, 'Chrome DevTools port');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  const responses = new Map();
  const errors = [];
  let id = 0;
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    }
    const handlers = responses.get(message.id);
    if (!handlers) return;
    responses.delete(message.id);
    if (message.error) handlers.reject(new Error(JSON.stringify(message.error)));
    else handlers.accept(message.result);
  });
  ws.addEventListener('close', () => {
    for (const { reject } of responses.values()) reject(new Error('Chrome DevTools connection closed'));
    responses.clear();
  });
  await new Promise((accept, reject) => {
    ws.addEventListener('open', accept, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  function send(method, params = {}) {
    return new Promise((accept, reject) => {
      const request = ++id;
      responses.set(request, { accept, reject });
      ws.send(JSON.stringify({ id: request, method, params }));
    });
  }
  async function js(expression) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  try {
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.boardDraws = 0;
      window.boardGpuLost = 0;
      for (const Type of [WebGLRenderingContext, WebGL2RenderingContext]) {
        for (const method of ['drawArrays','drawElements']) {
          const draw = Type.prototype[method];
          Type.prototype[method] = function(...args) { window.boardDraws++; return draw.apply(this, args); };
        }
        const get = Type.prototype.getExtension;
        Type.prototype.getExtension = function(name) {
          const extension = get.call(this, name);
          if (name === 'WEBGL_lose_context' && extension && !extension.countingLoss) {
            const lose = extension.loseContext.bind(extension);
            extension.loseContext = () => { window.boardGpuLost++; lose(); };
            extension.countingLoss = true;
          }
          return extension;
        };
      }
      const clear = CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect = function(...args) { window.boardDraws++; return clear.apply(this,args); };
    ` });
    const result = await run(send, js);
    assert.deepEqual(errors, [], 'Browser JavaScript errors');
    return result;
  } finally {
    await send('Browser.close').catch(() => {});
    ws.close();
    await closed;
    assert.equal(dirname(profile) + sep, output + sep);
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}

const viewports = [[1440, 900], [1366, 768], [390, 844]];
const count = 'Number(document.querySelector(\'[data-testid="move-count"], #move-count\')?.textContent ?? -1)';
const board = 'document.querySelector(\'[data-renderer], #scene\')';
const active = 'Boolean(document.querySelector(\'[aria-label="Gomoku Arena 首页"]\')?.parentElement.querySelector("button")?.offsetWidth)';
const report = { cpu: cpus()[0]?.model, viewports: [], checks: [] };
const verify = name => { report.checks.push(name); process.stdout.write(`PASS ${name}\n`); };

async function viewport(send, width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  await send('Emulation.setScrollbarsHidden', { hidden: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: width < 500, maxTouchPoints: width < 500 ? 2 : 1 });
}

async function screenshot(send, name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(output, `${name}.png`), Buffer.from(data, 'base64'));
}

async function reload(send, js, url) {
  assert.equal((await send('Page.navigate', { url })).errorText, undefined);
  await until(() => js(`location.href.split('#')[0] === ${JSON.stringify(url)} && document.readyState !== 'loading'`), 'document');
  await js('document.fonts.ready.then(() => true)');
}

async function waitCount(js, min) {
  return until(() => js(`${count} >= ${min}`), `move ${min}`);
}

async function measureFrames(js) {
  const samples = await js(`new Promise(resolve => {
    const samples = []; let first, last;
    function sample(t) {
      first ??= t;
      if (last !== undefined) samples.push(t-last);
      last=t;
      if (samples.length >= 90 || t-first > 2900) return resolve(samples);
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  })`);
  const ordered = [...samples].sort((a, b) => a - b);
  return {
    intervals: samples.length,
    meanFps: 1000 * samples.length / samples.reduce((a, b) => a + b, 0),
    medianMs: ordered[Math.floor(samples.length / 2)],
    p95Ms: ordered[Math.ceil(samples.length * .95) - 1],
  };
}

const adapter = `(() => {
  const gl = document.querySelector('canvas').getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
})()`;

async function mouse(send, js, actions) {
  const { x, y } = await js(`(() => { const r = ${board}.getBoundingClientRect(); return {x:r.x+r.width*.53,y:r.y+r.height*.43}; })()`);
  for (const [type, dx = 0, dy = 0, delay = 0] of actions) {
    if (delay) await sleep(delay);
    const buttons = type === 'mouseReleased' ? 0 : 1;
    await send('Input.dispatchMouseEvent', { type, x: x + dx, y: y + dy, button: 'left', buttons, clickCount: 1 });
  }
}

async function collectScene(send, js, { url, width, height, name, original = false, fallback = false }) {
  await viewport(send, width, height);
  await reload(send, js, url);
  await until(() => js(original
    ? 'document.querySelector("#scene")?.getContext("webgl") !== null'
    : `${board}?.dataset.renderer === "${fallback ? 'canvas' : 'webgl'}"`), 'renderer');
  const initial = await js(count);
  assert.ok(initial >= 0 && initial < 4, `early frame at move ${initial}`);
  await screenshot(send, `${name}-${width}-initial`);
  await waitCount(js, 10);
  const perf = !original && width === 1440 && await measureFrames(js);
  await waitCount(js, 21);
  await screenshot(send, `${name}-${width}-mid`);
  await waitCount(js, 43);
  if (original) await until(() => js('getComputedStyle(document.querySelector("#motion-switch")).visibility === "hidden"'), 'prototype finished');
  else await until(() => js(`!${active}`), 'playback completed');
  await screenshot(send, `${name}-${width}-final`);
  const layout = await js(`(() => {
    const title = [...document.querySelector('h1').children].map(el => {
      const range = document.createRange(); range.selectNodeContents(el);
      const r=range.getBoundingClientRect(); return [r.left, r.right];
    });
    const gl = document.querySelector('canvas').getContext('${original ? 'webgl' : 'webgl2'}');
    const gpu = gl?.getExtension('WEBGL_debug_renderer_info');
    return { width: document.documentElement.scrollWidth, title, adapter: gpu ? gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL) : null };
  })()`);
  assert.equal(layout.width, width);
  assert.equal(layout.title.length, 2);
  assert.ok(layout.title.every(([left, right]) => left >= 0 && right <= width));
  report.viewports.push({ name, width, height, ...layout });
  if (perf) {
    report.performance ??= {};
    report.performance[name] = { ...perf, adapter: layout.adapter };
  }
  verify(`${name} ${width}×${height}: opening, move 21+, final, two title lines and no overflow`);
}

if (process.argv.includes('--benchmark')) {
  const measurements = await runBrowser(false, async (send, js) => {
    await viewport(send, 1440, 900);
    await reload(send, js, site + '/');
    await waitCount(js, 10);
    const renderPath = await js(`${board}.dataset.renderer`);
    const chrome = (await send('Browser.getVersion')).product;
    return { ...await measureFrames(js), renderPath, adapter: await js(adapter), chrome, cpu: report.cpu };
  });
  const name = process.env.GOMOKU_GPU === 'default' ? 'default' : 'swiftshader';
  await writeFile(join(output, `performance-${name}.json`), JSON.stringify(measurements, null, 2) + '\n');
  console.log(measurements);
  process.exit(0);
}

if (process.argv.includes('--legacy')) {
  const legacy = process.env.GOMOKU_LEGACY_URL ?? 'http://127.0.0.1:8080';
  await runBrowser(false, async (send, js) => {
    await viewport(send, 1440, 900);
    await reload(send, js, legacy + '/');
    await until(() => js(`document.querySelector('#connection')?.dataset.state === 'online'
      || document.querySelector('#connection')?.textContent.includes('已连接')`), 'legacy WebSocket');
    assert.equal(Number(await js(`document.querySelector('#online-count').textContent`)), 3);
    assert.ok(await js(`document.querySelectorAll('#opening-options input').length >= 8
      && document.querySelector('#human-form select').options.length === 3
      && Boolean(document.querySelector('#schedule') && document.querySelector('#standings'))`));
    await screenshot(send, 'legacy-arena');
    if (process.env.GOMOKU_LEGACY_WRITE_TEST === '1') {
      await js(`document.querySelector('#start-human').click()`);
      await until(() => js(`document.querySelector('#board').dataset.playable === 'true'`), 'human turn');
      const center = await js(`(() => {
        const board = document.querySelector('#board');
        board.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = board.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...center });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...center });
      await until(() => js(`document.querySelector('#game-status').textContent.includes('第 3 手')`), 'human H8 and AI reply');
      await js(`document.querySelector('#resign-human').click()`);
      await until(() => js(`document.querySelector('#fixture-rows a[data-game-id]')?.dataset.gameId`), 'persisted human replay');
      const gameId = await js(`document.querySelector('#fixture-rows a[data-game-id]').dataset.gameId`);
      const response = await fetch(`${legacy}/api/games/${gameId}`);
      assert.equal(response.status, 200);
      const game = await response.json();
      assert.equal(game.result.reason, 'RESIGN');
      assert.deepEqual([game.moves[0].x, game.moves[0].y, game.moves[0].color], [7, 7, 1]);
      assert.equal(game.moves[1].color, 2);
      const tournamentResponse = await fetch(`${legacy}/api/tournaments/${game.tournament_id}`);
      assert.equal(tournamentResponse.status, 200);
      const event = await tournamentResponse.json();
      assert.equal(event.status, 'COMPLETED');
      assert.equal(event.fixtures[0].record_saved, true);
      assert.deepEqual(event.standings.map(row => [row.wins, row.losses]).sort(), [[0, 1], [1, 0]]);
      verify('legacy isolated human match: real H8 click, bot reply, resign, persisted replay and score');
    }
    const game = 'f1a4620f44b94a8dba58e42302847a6c';
    const labUrl = legacy + `/static/lab.html?game=${game}&step=28&study=1`;
    await reload(send, js, labUrl);
    await until(() => js(`document.querySelector('#jump')?.value === '28' && !document.querySelector('#desk').hidden`), 'case 23 replay');
    await js(`document.querySelector('#bookmark').click()`);
    const book = JSON.stringify('marks:' + game);
    assert.ok(await js(`JSON.parse(localStorage.getItem(${book})).includes(28)`));
    assert.ok(await js(`!document.querySelector('#run').disabled`));
    await js(`document.querySelector('#run').click()`);
    assert.match(await js(`document.querySelector('#run').textContent`), /暂停/);
    await js(`document.querySelector('#play').click()`);
    assert.match(await js(`document.querySelector('#play').textContent`), /暂停/);
    assert.doesNotMatch(await js(`document.querySelector('#run').textContent`), /暂停/);
    await reload(send, js, labUrl);
    await until(() => js(`document.querySelector('#marks')?.textContent.includes('28')`), 'bookmark after refresh');
    await screenshot(send, 'legacy-replay');
    verify('legacy real browser: live connection, roster and controls, case deep link, playback exclusivity and bookmark recovery');
  });
  await writeFile(join(output, 'legacy-browser-results.json'), JSON.stringify(report, null, 2) + '\n');
  process.exit(0);
}

if (prototype) {
  await runBrowser(false, async (send, js) => {
    for (const [width, height] of viewports) {
      await collectScene(send, js, { url: prototype, width, height, name: 'before', original: true });
      if (width !== 1440) continue;
      await mouse(send, js, [['mousePressed'], ['mouseMoved', 144, 41, 350], ['mouseReleased', 144, 41]]);
      await sleep(350);
      assert.equal(await js(count), 43);
      await screenshot(send, 'before-1440-drag');
      for (const tab of ['mcts', 'ab']) {
        await js(`document.querySelector('[data-algo="${tab}"]').click(); document.querySelector('#algo-info').scrollIntoView({block:'end',behavior:'instant'});`);
        assert.equal(await js(`document.querySelector('[data-algo="${tab}"]').getAttribute('aria-selected')`), 'true');
        await sleep(550);
        await screenshot(send, `before-1440-${tab}`);
      }
    }
  });
}

await runBrowser(false, async (send, js) => {
  for (const [width, height] of viewports) {
    await collectScene(send, js, { url: site + '/', width, height, name: 'after' });
    if (width === 390) {
      const y = await js(`${board}.getBoundingClientRect().top + 240`);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 181, y, id: 1 }] });
      for (let i = 1; i <= 5; i++) {
        await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 181, y: y - i * 22, id: 1 }] });
      }
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await until(() => js('window.scrollY > 50'), 'touch scroll from the board');
      assert.equal(await js(count), 43);
      await js('window.scrollTo({ top: 0, behavior: "instant" })');
      const mobileDraws = await js('boardDraws');
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 165, y, id: 1 }] });
      await sleep(360);
      await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 255, y, id: 1 }] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(550);
      assert.equal(await js(count), 43);
      assert.ok((await js('boardDraws')) > mobileDraws);
      await screenshot(send, 'after-390-drag');
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 165, y, id: 1 }] });
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 165, y, id: 1 }, { x: 215, y, id: 2 }] });
      await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      assert.equal(await js(count), 43);
      verify('mobile pan-y, horizontal touch orbit, two touches and native touch cancellation');
    }
    if (width !== 1440) continue;
    const drawTotal = await js('boardDraws');
    await sleep(350);
    assert.equal(await js('boardDraws'), drawTotal, 'no GPU draws in settled final state');
    await mouse(send, js, [['mousePressed'], ['mouseReleased', 0, 0, 350]]);
    assert.equal(await js(count), 43);
    await mouse(send, js, [['mousePressed'], ['mouseMoved', -350, -180], ['mouseMoved'], ['mouseReleased']]);
    assert.equal(await js(count), 43);
    await js(`${board}.addEventListener('pointerdown', event => window.activePointer = event.pointerId)`);
    await mouse(send, js, [['mousePressed']]);
    await js(`${board}.releasePointerCapture(window.activePointer)`);
    await mouse(send, js, [['mouseMoved', 1], ['mouseReleased', 1]]);
    assert.equal(await js(count), 43);
    const beforeRotate = await js('boardDraws');
    await mouse(send, js, [['mousePressed'], ['mouseMoved', 144, 41, 350], ['mouseReleased', 144, 41]]);
    await sleep(550);
    assert.ok((await js('boardDraws')) > beforeRotate);
    assert.equal(await js(count), 43);
    await screenshot(send, 'after-1440-drag');
    verify('settled frame idles, long press rotates at move 43, outside-and-back and lost-capture do not replay');

    await js(`document.querySelector('[role="tab"]').focus(); document.querySelector('[role="tabpanel"]').scrollIntoView({ block:'end', behavior:'instant' });`);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    assert.equal(await js('document.activeElement.id'), 'tab-mcts');
    assert.match(await js('document.querySelector("[role=tabpanel]:not([hidden])").textContent'), /选择扩展模拟回传/);
    await sleep(600);
    await screenshot(send, 'after-1440-mcts');
    await js('document.querySelector("#tab-ab").click()');
    assert.match(await js('document.querySelector("[role=tabpanel]:not([hidden])").textContent'), /评估局面更新边界剪枝/);
    await sleep(600);
    await screenshot(send, 'after-1440-ab');
    verify('algorithm tab by arrow key and click, selected tab and linked illustrative panel');

    await js('window.scrollTo({top:0,behavior:"instant"})');
    await mouse(send, js, [['mousePressed'], ['mouseReleased']]);
    await until(() => js(`${active} && ${count} < 5`), 'board replay');
    await waitCount(js, 3);
    assert.equal(await js('document.querySelectorAll("header button").length'), 0);
    await waitCount(js, 5);
    await js(`${board}.focus()`);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await until(() => js(`${count} < 3`), 'keyboard replay');
    verify('short click and Enter restart without navigation, playback advances automatically');

    const beforeLoss = await js(count);
    await js(`(() => {
      window.loseContext = ${board}.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context');
      window.loseContext.loseContext();
    })()`);
    await until(() => js(`${board}.dataset.renderer === 'canvas'`), 'context-loss fallback');
    await waitCount(js, beforeLoss + 1);
    await js('window.loseContext.restoreContext()');
    await until(() => js(`${board}.dataset.renderer === 'webgl'`), 'restored WebGL');
    const detached = await js(`(() => {
      const before = window.boardGpuLost;
      // Vite serves this app on / and all React Router routes; history traversal triggers the route.
      window.history.pushState({}, '', '/unavailable');
      window.dispatchEvent(new PopStateEvent('popstate'));
      return before;
    })()`);
    await until(() => js('Boolean(document.querySelector(".missing")) && window.boardGpuLost > ' + detached), 'unmount and GPU release');
    await js('document.querySelector(".missing a").click()');
    await until(() => js(`${board}?.dataset.renderer === 'webgl' && ${count} < 3`), 'navigation remount');
    verify('context loss switches to Canvas, restores WebGL, route exit releases GPU and re-entry starts once');
  }
});

await runBrowser(true, async (send, js) => {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await collectScene(send, js, { url: site + '/', width: 1440, height: 900, name: 'fallback', fallback: true });
  const flat = () => js(`${board}.querySelectorAll("canvas")[1].toDataURL()`);
  const snapshot = await flat();
  await mouse(send, js, [['mousePressed'], ['mouseMoved', -114, 44, 350], ['mouseReleased', -114, 44]]);
  await sleep(300);
  assert.notEqual(await flat(), snapshot);
  assert.equal(await js(count), 43);
  await screenshot(send, 'fallback-1440-drag');
  verify('Canvas with WebGL disabled and reduced motion retains replay, five-in-a-row and rotation');
});

if (process.env.GOMOKU_VERIFY_PROXY === '1') {
  const roster = await (await fetch(site + '/api/players')).json();
  assert.equal(roster.filter(player => player.online).length, 3);
  const live = await new Promise((resolve, reject) => {
    const ws = new WebSocket(site.replace(/^http/, 'ws') + '/ws/live');
    const timer = setTimeout(() => { ws.close(); reject(new Error('Timed out waiting for proxied WS')); }, 5000);
    ws.addEventListener('message', event => { clearTimeout(timer); resolve(JSON.parse(event.data)); ws.close(); }, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  assert.ok('game' in live && 'tournament' in live);
  const lab = await fetch(site + '/static/lab.html?game=f1a4620f44b94a8dba58e42302847a6c&step=28&study=1');
  assert.match(await lab.text(), /复盘实验室/);
  assert.equal((await fetch(site + '/api/games/f1a4620f44b94a8dba58e42302847a6c')).status, 200);
  verify('aiohttp remains reachable through /api, /ws/live and the original replay deep link');
}

await writeFile(join(output, 'browser-results.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Browser results saved in', output);
