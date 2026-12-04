/**
 * 浏览器端闭环：真实 Chrome + CDP（零依赖）。
 *
 * 验的是「页面从后台拿剧本」这条主链，在当前首页（3D 舞台 + 右栏编排台）上真的成立：
 *  A. 装载：Vue 挂载、舞台引擎注入、正文落到纸上；
 *  B. 连接：前端认到后台服务，技能数与 /api/health 对齐；
 *  C. 演示剧本：内置剧本能就位，播放键真的能起停；
 *  D. 真编排：点「开始编排」后拿到后端 job + 剧本 + 带签名的 XML；
 *  E. 降级：服务指到死端口时如实报错、不编假剧本，复位后还能回到后台。
 *
 * 历史包袱说明：本文件早先针对的是单体页（#btnLoadDoc / #agentLog / #btnModel），
 * 那些 id 在 Vue 重构（/ 舞台 + /console 工作台）后已不存在，它从未在新页面上跑过。
 * 现值按当前 DOM 契约重写：选择器一律取 Panel.vue / StageHost.vue 里真实存在的 id。
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = 'C:/Users/admin/AppData/Local/Google/Chrome/Application/chrome.exe';
const PORT = 9431;
const PROFILE = path.resolve('.tmp-chrome-xiyue');
const SHOTS = path.resolve('tests/shots');
const URL_PAGE = 'http://127.0.0.1:8099/';
const HEALTH = 'http://127.0.0.1:8099/api/health';
// 降级测试专用的“死端口”：故意挑一个本机没有服务的端口，
// 不要用服务真实端口，否则断网场景会打到活服务上、断言永远通过。
const DEAD_BASE = 'http://127.0.0.1:8199';

fs.mkdirSync(PROFILE, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--no-first-run',
  '--disable-gpu',
  '--hide-scrollbars',
  '--window-size=1600,1000',
  'about:blank',
], { stdio: 'ignore' });

let seq = 0;
function send(ws, method, params = {}, sessionId) {
  const id = ++seq;
  const msg = { id, method, params };
  if (sessionId) msg.sessionId = sessionId;
  ws.send(JSON.stringify(msg));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout ' + method)), 20000);
    const handler = (event) => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.id === id) {
        clearTimeout(timer);
        ws.removeEventListener('message', handler);
        resolve(data);
      }
    };
    ws.addEventListener('message', handler);
  });
}

const failures = [];
function check(name, ok, detail = '') {
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${!ok && detail ? ' :: ' + detail : ''}`);
  if (!ok) failures.push(name);
}

async function main() {
  let list;
  for (let i = 0; i < 40; i++) {
    try {
      list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      if (list.length) break;
    } catch { /* 端口还没起来 */ }
    await delay(250);
  }
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; ws.onerror = r; setTimeout(r, 6000); });

  const exceptions = [];
  ws.addEventListener('message', (event) => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(JSON.stringify(msg.params.exceptionDetails).slice(0, 300));
    }
  });

  const { result: attach } = await send(ws, 'Target.attachToTarget', { targetId: page.id, flatten: true });
  const sid = attach.sessionId;
  await send(ws, 'Runtime.enable', {}, sid);
  await send(ws, 'Page.enable', {}, sid);
  await send(ws, 'Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false }, sid);

  /* evaluate 不把异常抛成 FATAL：一条断言取不到值，应该记一次 FAIL 并继续，
     否则后面九条永远没机会跑，日志里只剩一句 "Cannot read properties"。 */
  const evaluate = async (expression, awaitPromise = true) => {
    const res = await send(ws, 'Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sid);
    if (res.result?.exceptionDetails) {
      const d = res.result.exceptionDetails;
      throw new Error(String(d.exception?.description || d.text).slice(0, 200));
    }
    return res.result?.result?.value;
  };
  const soft = async (expression) => { try { return await evaluate(expression); } catch { return undefined; } };
  const shot = async (name) => {
    const res = await send(ws, 'Page.captureScreenshot', { format: 'png' }, sid);
    fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(res.result.data, 'base64'));
  };

  /** 轮询布尔表达式；超时不抛，交给断言去判 */
  const waitFor = async (expr, timeoutMs, everyMs = 400) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await soft(expr) === true) return true;
      await delay(everyMs);
    }
    return false;
  };

  /* 编排状态一次取全，判据只看后端真认过的 jobId（device/engine.js 里
     只有后台成功返回才赋值），不看幕数——内置演示剧本也有幕，会骗过判据。 */
  const panelState = () => soft(`JSON.stringify({
    jobId: __XY__.state.jobId,
    scenes: __XY__.state.scenes.length,
    total: __XY__.state.total,
    skills: __XY__.state.svc.skills,
    available: __XY__.state.svc.available,
    status: (document.getElementById('orchestrationStatus') || {}).textContent || '',
    paneCount: (document.getElementById('paneCount') || {}).textContent || '',
    xml: ((document.getElementById('xmlPreview') || {}).textContent || '').length,
    chat: ((document.getElementById('chatList') || {}).innerText || '').slice(0, 600)
  })`).then((s) => (typeof s === 'string' ? JSON.parse(s) : null));

  /* 等「换了一个新 job」而不是「有 job」：降级/失败时引擎不会清掉上一次的 jobId
     （aiAnalyze 在 callApi 抛错前就退出了，走不到清理分支），只判非空会被旧值
     立刻满足，把还没开始的编排当成已完成。 */
  const waitJob = async (timeoutMs, prevId = '') => {
    const deadline = Date.now() + timeoutMs;
    let st = null;
    while (Date.now() < deadline) {
      st = await panelState();
      if (st && st.jobId && st.jobId !== prevId) return st;
      await delay(1000);
    }
    return await panelState();
  };

  /* ---------------- A. 装载 ---------------- */
  await send(ws, 'Page.navigate', { url: URL_PAGE }, sid);
  const booted = await waitFor(`document.readyState === 'complete' && !!window.__XY__ && !!window.__STAGE__`, 30000);
  check('页面加载完成且双引擎注入', booted, 'readyState/__XY__/__STAGE__');

  const papered = await waitFor(`document.querySelectorAll('.seg .ch').length > 500`, 20000);
  check('正文落到纸上（>500 字节点）', papered,
    String(await soft(`document.querySelectorAll('.seg .ch').length`)));

  /* ---------------- B. 连接 ---------------- */
  const health = await (await fetch(HEALTH)).json();
  const st0 = await panelState();
  check('前端连上后台服务', st0?.available === true, String(st0?.available));
  check('技能数与后台 /api/health 对齐', st0?.skills === health.skills,
    `前端 ${st0?.skills} / 后台 ${health.skills}`);
  check('对话流记录了连接与文档', /已连接/.test(st0?.chat || '') && /文档就绪/.test(st0?.chat || ''),
    (st0?.chat || '').slice(0, 80));
  check('右栏编排台默认展开', await soft(`document.body.classList.contains('panel-open')`) === true);

  /* ---------------- C. 演示剧本可播 ---------------- */
  check('内置演示剧本已就位（≥8 幕）', (st0?.scenes || 0) >= 8, String(st0?.scenes));
  await shot('01-boot');

  await evaluate(`document.getElementById('btnPlay').click()`, false);
  const started = await waitFor(`document.getElementById('btnPlay').getAttribute('aria-pressed') === 'true'`, 6000);
  const clock1 = await soft(`(document.getElementById('clock') || {}).textContent || ''`);
  check('播放键能起演', started === true, String(clock1));
  await shot('02-playing');

  await evaluate(`document.getElementById('btnPlay').click()`, false);
  const stopped = await waitFor(`document.getElementById('btnPlay').getAttribute('aria-pressed') === 'false'`, 6000);
  check('再点播放键能停演', stopped === true);

  /* ---------------- D. 真编排 ---------------- */
  await evaluate(`document.getElementById('btnOrchestrate').click()`, false);
  const st1 = await waitJob(180000, st0?.jobId || '');
  check('点「开始编排」后拿到后端 job', !!st1?.jobId, 'jobId=' + (st1?.jobId || '(空)'));
  check('后端返还了剧本（≥1 幕）', (st1?.scenes || 0) >= 1, String(st1?.scenes));
  check('总时长落在 15~60s', (st1?.total || 0) >= 15000 && (st1?.total || 0) <= 60000, String(st1?.total));
  check('状态条报出幕数与时长', /\d+\s*幕/.test(st1?.status || ''), st1?.status || '');
  check('XML 带 xiyue-agent 签名',
    await soft(`((document.getElementById('xmlPreview') || {}).textContent || '').includes('xiyue-agent')`) === true);

  const detail = await soft(`JSON.stringify({
    engine: ((document.getElementById('chatList') || {}).innerText || '').match(/来源\\s*(.+)/)?.[1] || '',
    firstSkill: __XY__.state.scenes[0]?.skill,
    lastSkill: __XY__.state.scenes[__XY__.state.scenes.length - 1]?.skill
  })`);
  const d = typeof detail === 'string' ? JSON.parse(detail) : {};
  check('首幕 reveal / 末幕 stamp', d.firstSkill === 'reveal' && d.lastSkill === 'stamp',
    `${d.firstSkill}/${d.lastSkill}`);
  await shot('03-orchestrated');

  /* ---------------- E. 降级 ---------------- */
  /* 只验「不编假剧本 + 说清失败原因」。不要求 jobId 被清空 ——
     引擎现状是降级时保留上一次的 jobId（见 aiAnalyze 的 catch 位置），
     那是既有行为，不属于这条闭环要守的契约。 */
  await evaluate(`__XY__.state.scenes.length = 0`, false);
  await evaluate(`__XY__.state.svc.base = ${JSON.stringify(DEAD_BASE)}`, false);
  await evaluate(`__XY__.orchestrate({ autoplay: false })`, false);
  const fell = await waitFor(
    `__XY__.state.scenes.length === 0
     && /没有生成剧本|未生成剧本|回退/.test((document.getElementById('chatList') || {}).innerText || '')`,
    45000, 1000);
  const st2 = await panelState();
  check('后端不可达时如实报错、不编假剧本', fell === true,
    `scenes=${st2?.scenes} jobId=${st2?.jobId || '(空)'}`);
  check('日志说明了失败原因',
    /没有生成剧本|未生成剧本|回退/.test(st2?.chat || ''), (st2?.chat || '').slice(-160));
  await shot('04-fallback');

  /* ---------------- F. 复位 ---------------- */
  await evaluate(`__XY__.state.scenes.length = 0`, false);
  await evaluate(`__XY__.state.svc.base = ''`, false);
  await evaluate(`__XY__.orchestrate({ autoplay: false })`, false);
  const st3 = await waitJob(180000, st2?.jobId || '');
  check('复位后重新走后台', !!st3?.jobId && st3.jobId !== (st2?.jobId || '') && (st3?.scenes || 0) >= 1,
    `jobId=${st3?.jobId || '(空)'} scenes=${st3?.scenes}`);

  check('全程无运行时异常', exceptions.length === 0, exceptions.join(' | '));

  ws.close();
  chrome.kill();
  console.log(`\n${'='.repeat(52)}\n${failures.length ? '失败 ' + failures.length + ' 项: ' + failures.join(', ') : '全部通过'}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error('FATAL', err.message);
  try { chrome.kill(); } catch { /* ignore */ }
  process.exit(1);
});
