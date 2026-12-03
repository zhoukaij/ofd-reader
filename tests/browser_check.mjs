/**
 * 浏览器端闭环：真实 Chrome + CDP（零依赖）。
 *
 * 验的是「页面从后台拿剧本」这件事真的成立：
 * 1. 页面连上 xiyue-agent，日志里有连接信息；
 * 2. 剧本来自 /api/analyze（engine=rule、XML 带 xiyue-agent 签名）；
 * 3. 点播放能真跑；
 * 4. AI 服务面板打开后没有任何密钥输入框；
 * 5. 把服务地址改成死端口后重新编排 → 自动回退浏览器内置规则且不报错。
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

  const evaluate = async (expression, awaitPromise = true) => {
    const res = await send(ws, 'Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sid);
    if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails).slice(0, 300));
    return res.result?.result?.value;
  };
  const shot = async (name) => {
    const res = await send(ws, 'Page.captureScreenshot', { format: 'png' }, sid);
    fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(res.result.data, 'base64'));
  };

  // 等「剧本真的出现」，而不是猜一个秒数：离线规则毫秒级返回，
  // 接上真模型后一次编排要几十秒，固定 delay(5200) 读到的是空剧本。
  const waitScenes = async (min = 1, timeoutMs = 180000) => {
    const deadline = Date.now() + timeoutMs;
    let n = 0;
    while (Date.now() < deadline) {
      n = await evaluate('window.__XY__ ? __XY__.state.scenes.length : 0');
      if (n >= min) return n;
      await delay(1000);
    }
    return n;
  };

  await send(ws, 'Page.navigate', { url: URL_PAGE }, sid);
  await delay(1200);
  // 页面已改成「点『开始编排』才调模型」（刷新不烧 token），
  // 所以这里必须先点按钮，再等剧本——否则读到的是空剧本，会把功能判成坏掉。
  for (let i = 0; i < 60; i++) {
    const ok = await evaluate(`!!(window.__XY__ && document.querySelector('#btnLoadDoc'))`);
    if (ok === true) break;
    await delay(500);
  }
  await evaluate(`document.querySelector('#btnLoadDoc').click()`, false);
  await waitScenes(1, 180000);
  await delay(800);

  const boot = JSON.parse(await evaluate(`JSON.stringify({
    ready: document.readyState,
    hasXY: !!window.__XY__,
    svcAvailable: __XY__.state.svc.available,
    skillCount: __XY__.state.svc.skills,
    scenes: __XY__.state.scenes.length,
    engineLog: document.querySelector('#agentLog').innerText.includes('后台'),
    hasXml: (document.querySelector('#xmlPreview')?.textContent || '').length
  })`));
  console.log('BOOT', boot);

  check('页面加载完成且脚本注入', boot.ready === 'complete' && boot.hasXY, JSON.stringify(boot));
  check('前端连上了后台服务', boot.svcAvailable === true, String(boot.svcAvailable));
  check('读到后台技能库 16 个', boot.skillCount === 16, String(boot.skillCount));
  // 幕数由后台按文档体量决定：离线规则给 12 幕，接模型后会随内容浮动（8~14）。
  check('剧本来自后台（8~14 幕）', boot.scenes >= 8 && boot.scenes <= 14, String(boot.scenes));
  check('日志记录了后台编排', boot.engineLog === true);
  check('XML 预览有内容', boot.hasXml > 500, String(boot.hasXml));

  const detail = JSON.parse(await evaluate(`JSON.stringify({
    engine: document.querySelector('#agentLog').innerText.match(/来源\\s*(.+)/)?.[1] || '',
    xmlHead: (document.querySelector('#xmlPreview').textContent || '').slice(0, 120),
    firstSkill: __XY__.state.scenes[0]?.skill,
    lastSkill: __XY__.state.scenes[__XY__.state.scenes.length-1]?.skill,
    total: __XY__.state.total
  })`));
  console.log('DETAIL', detail);
  // 来源标签：离线是「后台规则导演」，接模型后是「模型 · 工具调用」。
  // 只断言「标了来源且认得出来」，不钉死某一种文案，否则一改文案就误报。
  check('来源标为后台（规则导演或模型）',
    /后台|规则|模型|llm/.test(detail.engine), detail.engine);
  check('XML 带 xiyue-agent 签名', detail.xmlHead.includes('xiyue-agent'), detail.xmlHead);
  check('首幕 reveal / 末幕 stamp', detail.firstSkill === 'reveal' && detail.lastSkill === 'stamp',
    `${detail.firstSkill}/${detail.lastSkill}`);
  check('总时长 15~45s', detail.total >= 15000 && detail.total <= 45000, String(detail.total));

  await shot('01-boot');

  // 播放
  await evaluate(`document.querySelector('#btnPlay').click()`, false);
  await delay(1500);
  const playing = JSON.parse(await evaluate(`JSON.stringify({
    playing: __XY__.state.playing,
    icon: document.querySelector('#btnPlay').textContent.trim(),
    caption: document.querySelector('#caption').classList.contains('show'),
    active: !!document.querySelector('.fx-para.is-active')
  })`));
  console.log('PLAY', playing);
  check('播放已启动', playing.playing === true, JSON.stringify(playing));
  check('播放中有当前段落', playing.active === true);
  await shot('02-playing');

  await evaluate(`document.querySelector('#btnPlay').click()`, false);
  await delay(400);

  // 服务面板
  await evaluate(`document.querySelector('#btnModel').click()`, false);
  await delay(500);
  const panel = JSON.parse(await evaluate(`JSON.stringify({
    open: !!document.querySelector('#modelModal'),
    text: document.querySelector('#modelModal')?.innerText.slice(0, 400) || '',
    keyInputs: document.querySelectorAll('#modelModal input[type=password]').length,
    engines: document.querySelectorAll('#modelModal .eng').length
  })`));
  console.log('PANEL', { open: panel.open, keyInputs: panel.keyInputs, engines: panel.engines });
  check('服务面板可打开', panel.open === true);
  check('面板里没有密钥输入框', panel.keyInputs === 0, String(panel.keyInputs));
  check('面板提供引擎切换', panel.engines === 2, String(panel.engines));
  check('面板说明密钥在服务端', panel.text.includes('服务端'), panel.text.slice(0, 80));
  await shot('03-service-panel');

  await evaluate(`document.querySelector('#svcClose').click()`, false);
  await delay(200);

  // 降级：把服务地址指到死端口，重新编排应回退内置规则且不抛异常
  // 先清空现有剧本，否则「回退后幕数 ≥ 8」会被上一轮的残留满足，等于没验。
  await evaluate(`__XY__.state.scenes.length = 0`, false);
  await evaluate(`__XY__.state.svc.base = ${JSON.stringify(DEAD_BASE)}`, false);
  await evaluate(`__XY__.orchestrate({ autoplay: false })`);
  await waitScenes(1, 40000);
  await delay(600);
  const fallback = JSON.parse(await evaluate(`JSON.stringify({
    scenes: __XY__.state.scenes.length,
    log: document.querySelector('#agentLog').innerText,
    svc: __XY__.state.svc.base
  })`));
  // 页面已明确「后台失败不编造剧本」（不再回退本地假数据），
  // 所以这里验的是「如实报错、不留假剧本」，而不是「回退后还有戏」。
  check('后端不可达时如实报错、不编假剧本',
    fallback.scenes === 0 && /未生成剧本|回退/.test(fallback.log), String(fallback.scenes));
  check('日志说明了回退原因', fallback.log.includes('回退'), fallback.log.slice(-200));
  await shot('04-fallback');

  // 恢复并重新编排，确认还能回到后台
  await evaluate(`__XY__.state.scenes.length = 0`, false);
  await evaluate(`__XY__.state.svc.base = ${JSON.stringify(URL_PAGE.replace(/\/$/, ''))}`, false);
  await evaluate(`__XY__.orchestrate({ autoplay: false })`);
  await waitScenes(1, 180000);
  await delay(600);
  const restored = await evaluate(`__XY__.state.scenes.length`);
  check('恢复后重新走后台', restored >= 8 && restored <= 14, String(restored));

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
