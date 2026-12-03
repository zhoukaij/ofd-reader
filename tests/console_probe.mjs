// 临时探针：用零依赖 CDP 打开编排工作台，跑一遍全链并截图。
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:/Users/admin/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9335;
const URL = 'http://127.0.0.1:8099/admin';
const OUT = 'D:/webstorm/xiyue-agent/var/_shot';
const profile = mkdtempSync(join(tmpdir(), 'cdp-console-'));

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-gpu', '--window-size=1500,960', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' });

async function targets() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page;
    } catch (_) {}
    await delay(250);
  }
  throw new Error('chrome 没起来');
}

const page = await targets();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res) => { ws.onopen = res; ws.onerror = res; setTimeout(res, 5000); });

let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  let msg;
  try { msg = JSON.parse(ev.data); } catch (_) { return; }
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
function send(method, params = {}, sessionId) {
  const id = ++seq;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

const { result: attached } = await send('Target.attachToTarget', { targetId: page.id, flatten: true });
const sid = attached.sessionId;
await send('Page.enable', {}, sid);
await send('Runtime.enable', {}, sid);
await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 960, deviceScaleFactor: 1, mobile: false }, sid);

const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sid);
  if (r.result?.exceptionDetails) return 'EXC:' + JSON.stringify(r.result.exceptionDetails).slice(0, 300);
  return r.result?.result?.value;
};

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' }, sid);
  if (!r.result?.data) { console.log('shot fail', name); return; }
  writeFileSync(join(OUT, name + '.png'), Buffer.from(r.result.data, 'base64'));
  console.log('shot', name);
}

await send('Page.navigate', { url: URL }, sid);
await delay(2200);
console.log('boot', await evaluate(`document.getElementById('svcTxt').textContent`));
console.log('steps', await evaluate(`[...document.querySelectorAll('.step .nm')].map(e=>e.textContent).join(' | ')`));
await shot('c0_empty');

const SKIP = process.env.SKIP_RUN === '1';

// 建任务
if (!SKIP) {
  await evaluate(`document.getElementById('btnNew').click()`);
  await delay(1500);
  console.log('job', await evaluate(`document.getElementById('stTitle') ? '' : document.getElementById('stName').textContent`));
  await shot('c1_job');
}

// 全链（真模型，最多等 6 分钟）
if (!SKIP) await evaluate(`document.getElementById('btnRunAll').click()`);
let done = SKIP;
for (let i = 0; i < (SKIP ? 0 : 120); i++) {
  await delay(3000);
  const st = await evaluate(`JSON.stringify(Object.fromEntries(Object.entries(window.S?{}:{})))`);
  const statuses = await evaluate(`[...document.querySelectorAll('.step')].map(b=>b.querySelector('.dot').className.replace('dot ',''))`);
  const err = await evaluate(`document.getElementById('errbox').className.includes('on') ? document.getElementById('errbox').textContent : ''`);
  process.stdout.write(`  t=${(i + 1) * 3}s ${JSON.stringify(statuses)}\n`);
  if (err) { console.log('ERROR:', err); break; }
  if (Array.isArray(statuses) && statuses.filter((s) => s === 'done' || s === 'edited').length >= 6) { done = true; break; }
}
console.log('finished', done);
await shot('c2_done');

// 切到守护段看幕表
await evaluate(`[...document.querySelectorAll('.step')].find(b=>b.dataset.sid==='guard').click()`);
await delay(600);
await evaluate(`[...document.querySelectorAll('.tab')].find(t=>t.dataset.view==='table')?.click()`);
await delay(500);
console.log('scenes', await evaluate(`document.querySelectorAll('#gridBox tbody tr').length`));
await shot('c3_guard_table');

// 看模型原始返回
await evaluate(`[...document.querySelectorAll('.step')].find(b=>b.dataset.sid==='classify').click()`);
await delay(600);
await shot('c4_classify_rail');

console.log('summary', await evaluate(`JSON.stringify({
  stages:[...document.querySelectorAll('.step')].map(b=>b.dataset.sid+':'+b.querySelector('.dot').className.replace('dot ','')),
  flow:[...document.querySelectorAll('.chip')].map(c=>c.textContent).join('→')
})`));

ws.close();
chrome.kill();
process.exit(0);
