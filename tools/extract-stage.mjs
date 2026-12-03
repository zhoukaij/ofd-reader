/**
 * 一次性迁移脚本（已完成，勿再运行）：把 static/stage.html 拆成工程模块。
 *
 * ⚠️ 2026-12-03 实测：static/stage.html 已经**明显落后**于 web/src/stage 下的产物
 * （产物里后续加了编排层、剧本层、目标选字、键盘让路等，源文件都没有）。
 * 直接重跑会把 web/src/stage/engine.js 从 3300+ 行削回 2600 行左右，
 * 覆盖掉这些工作。要改演出，请改 web/src/stage/engine.js 与 stage.css。
 *
 * 拆分原则是「搬运而非重写」：视觉与演出逻辑一行不改，
 * 只做三件事 —— 样式进 CSS 文件、脚本进 ES 模块（从此不再污染 window）、
 * DOM 结构进 Vue 组件。资源路径改成基于 BASE_URL，保证在任意路由下都能取到。
 *
 * 用法（仅当确实要重新迁移时）：node tools/extract-stage.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'static', 'stage.html')
const OUT = join(ROOT, 'web', 'src')

const lines = readFileSync(SRC, 'utf8').split(/\r?\n/)

/** 按 1 基行号切片（含首尾） */
const slice = (a, b) => lines.slice(a - 1, b)

// 行号来自 static/stage.html 的实测结构：<style> 8-822，<body> 825-945，<script> 946-3457
const cssLines = slice(9, 822) // <style> 之后到 </style> 之前
const bodyLines = slice(826, 944) // <body> 之后到 </body> 之前
const jsLines = slice(947, 3456) // <script> 之后到 </script> 之前

// ---- 1. 样式 ----
mkdirSync(join(OUT, 'stage'), { recursive: true })

/** 编排层样式（工程新增，不属于原演出，单独追加在末尾便于区分） */
const SCRIPT_CSS = `
/* ---------------- 编排层：装置页的剧本在舞台上的入口 ----------------
   原来装置页编排出的 14 幕，舞台完全不知道，两边各演各的。
   这里给舞台一个可展开的幕表：看得到每一幕落在哪段、为什么这么演，点一条直接跳过去。 */
#scLayer{position:fixed;right:18px;top:64px;z-index:70;font-family:var(--mono,"Consolas",monospace)}
#scLayer .scBtn{
  display:block;margin-left:auto;padding:6px 11px;border-radius:999px;cursor:pointer;
  border:1px solid rgba(229,180,92,.42);background:rgba(10,11,15,.72);color:#E5B45C;
  font:11px/1 "Songti SC",SimSun,serif;letter-spacing:.08em;backdrop-filter:blur(8px);
  transition:.18s;
}
#scLayer .scBtn:hover{background:rgba(229,180,92,.16)}
#scLayer .scPanel{
  display:none;margin-top:8px;width:268px;max-height:62vh;overflow:auto;
  border:1px solid rgba(229,180,92,.26);border-radius:10px;
  background:rgba(10,11,15,.92);backdrop-filter:blur(10px);
  box-shadow:0 18px 44px rgba(0,0,0,.55);
}
#scLayer.on .scPanel{display:block}
#scLayer .scHd{
  padding:9px 11px;border-bottom:1px solid rgba(255,255,255,.08);
  font:11px/1 "Songti SC",SimSun,serif;color:#CFC7B6;letter-spacing:.1em;
}
#scLayer .scHd span{float:right;color:#8C8577}
#scLayer .scIt{
  display:flex;gap:7px;align-items:baseline;padding:7px 10px;cursor:pointer;
  border-bottom:1px solid rgba(255,255,255,.045);
}
#scLayer .scIt:hover{background:rgba(229,180,92,.12)}
#scLayer .scIt.off{opacity:.42;cursor:default}
#scLayer .scIt b{font:10px/1 var(--mono);color:#C0392B;min-width:16px}
#scLayer .scIt i{font:9.5px/1 var(--mono);color:#7E8794;font-style:normal;min-width:58px}
#scLayer .scIt span{
  font:11px/1.4 "Songti SC",SimSun,serif;color:#B9B3A6;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
`

writeFileSync(
  join(OUT, 'stage', 'stage.css'),
  `/* 由 tools/extract-stage.mjs 自 static/stage.html 机械抽取，请勿手改；
   后续若调整视觉，改这里并在 git 里对比原文件。 */\n${cssLines.join('\n')}\n${SCRIPT_CSS}\n`,
  'utf8',
)

// ---- 2. 脚本 ----
let js = jsLines.join('\n')

/** 资源路径统一带 BASE_URL，避免在 /stage 路由下相对路径解析到 /stage/doc.json */
const BASE_DECL = `/* 资源基址：dev 与生产都从站点根取 doc.json / fonts / image_*.png */\nconst ASSET_BASE = import.meta.env.BASE_URL || '/';\nconst asset = (p) => ASSET_BASE + String(p).replace(/^\\/+/, '');\n`

js = js
  // 字体
  .replace(/\['XYFS','fonts\/font_10_10\.ttf'\], \['XYXBS','fonts\/font_17_17\.ttf'\],/, (m) => m)
  .replace(/src:url\('\$\{src\}'\)/g, "src:url('${asset(src)}')")
  // 印章 / 图片
  .replace(/img\.src='image_'\+im\.res\+'\.png';/, "img.src=asset('image_'+im.res+'.png');")
  // 文档
  .replace(/fetch\('doc\.json'/, "fetch(asset('doc.json')")

// 末尾的 boot 启动改成导出：由 Vue 组件在挂载后调用，路由切走时可停
const TAIL = `
/* ---------------- 对外接口（Vue 外壳专用） ----------------
   引擎内部仍是全局单例 S；外壳只通过这几个口子控制它，
   不再让外部代码直接摸 document.querySelector。 */
let __started = false;

/* 外部文档：由外壳在启动前塞进来（装置页的同一份正文排成的纸页）。
   没有就用站点自带的 doc.json —— 但那是另一份公文，只作离线兜底。 */
let __extDoc = null;

export function setStageDoc(doc){
  if(!doc) return;
  if(!S.doc){ __extDoc = doc; return; }      /* 还没启动：boot 会用它 */
  if(S.doc === doc) return;
  __extDoc = doc;
  rebuildWithDoc(doc);
}

/** 换一份文档重建舞台（保持播放状态） */
function rebuildWithDoc(doc){
  const playing = S.playing;
  S.doc = doc;
  fitStage(); renderPages(); buildCharRecords(); measure(); buildBlocks();
  S.pages.forEach(p=>p.chars.forEach(c=>{ if(!c.block){ c.fx=FX.body; c.kind='body'; c.i=0; c.n=1; } }));
  buildMarks(); buildTimeline(); decorate(); buildCue(); buildTOC(); buildGauge();
  S.rpages = null;
  S.beatKey=''; S._hud=-1; S._clock=null; S._tocCur=-2;
  if(S.readerOpen){ buildReader(); }
  S.T = 0;
  resetAll(); paint(); setPlaying(playing);
  document.title = '戏阅 · 立体演出 · ' + doc.name;
  paintScriptLayer();
}

export function startStage(){
  if(__started) return Promise.resolve();
  __started = true;
  return boot().catch(err => {
    __started = false;
    document.body.insertAdjacentHTML('beforeend',
      '<pre style="position:fixed;left:20px;top:80px;color:#f66;z-index:99;font-size:12px">'
      + String(err && err.stack || err) + '</pre>');
    throw err;
  });
}

export function stopStage(){
  try{ setPlaying(false); }catch{}
  /* 编排层挂在 body 上，不在舞台 DOM 子树里：离开页面必须自己收，
     否则它会一路浮在工作台上。 */
  const el = document.getElementById('scLayer'); if(el) el.style.display = 'none';
}

/** 路由切回时恢复播放（外壳用 KeepAlive 保住 DOM，引擎只暂停不销毁） */
export function resumeStage(){
  try{ setPlaying(true); }catch{}
  const el = document.getElementById('scLayer'); if(el) el.style.display = '';
}

export function openReaderMode(){ const b=document.querySelector('#btnRead'); if(b) b.click(); }
export function closeReaderMode(){ const b=document.querySelector('#btnBack'); if(b) b.click(); }

/* ---------------- 编排层 ----------------
   装置页跑完编排后，剧本存在 store 里。舞台若不知道它，
   就成了「同一份纸、却和编排毫无关系」的另一场演出。
   这里把每一幕落到纸上的具体段落：可看、可读理由、可跳转。
   ------------------------------------------------------------------ */
let __scenes = [];

export function setStageScenes(list){
  __scenes = Array.isArray(list) ? list.slice() : [];
  paintScriptLayer();
}

/** 一幕 → 纸上的 block：靠 typeset 时记下的 段落→seg 映射反查 */
function blockOfScene(sc){
  const refs = S.doc && S.doc.blocks;
  if(!refs || sc.p == null) return null;
  const ref = refs.find(b => b.p === sc.p);
  if(!ref || !ref.segIds || !ref.segIds.length) return null;
  for(const id of ref.segIds){
    const el = document.querySelector('#deck .pg:nth-child(' + (ref.page + 1) + ') .seg[data-id="' + id + '"]');
    const ch = el && el.querySelector('.ch');
    if(ch && ch.__b) return ch.__b;
  }
  return null;
}

function paintScriptLayer(){
  let el = document.getElementById('scLayer');
  if(!__scenes.length){ if(el) el.remove(); return; }
  if(!el){
    el = document.createElement('div');
    el.id = 'scLayer';
    document.body.appendChild(el);
    el.addEventListener('click', e => {
      const btn = e.target.closest('.scBtn');
      if(btn) el.classList.toggle('on');
    });
  }
  const n = __scenes.length;
  el.innerHTML =
    '<button class="scBtn">编排 ' + n + ' 幕</button>' +
    '<div class="scPanel"><div class="scHd">编排剧本<span>' + n + ' 幕</span></div><div class="scList"></div></div>';
  const list = el.querySelector('.scList');
  __scenes.forEach((sc, i) => {
    const b = blockOfScene(sc);
    const row = document.createElement('div');
    row.className = 'scIt' + (b ? '' : ' off');
    row.innerHTML =
      '<b>' + String(i + 1).padStart(2, '0') + '</b>' +
      '<i>' + esc(sc.skill || '—') + '</i>' +
      '<span>' + esc(String(sc.target || sc.text || sc.tag || '').slice(0, 24)) + '</span>';
    row.title = String(sc.why || '') ;
    if(b){
      row.addEventListener('click', () => {
        /* 跳到这一幕所在段：时间轴上该块开始的位置，相机与聚光会跟过去 */
        S.T = Math.max(0, (b.t0 || 0) + 8);
        resetAll();
        paint();
      });
    }
    list.appendChild(row);
  });
}

export const stageState = S;
`

// 文本排版的文档改用系统字体栈：内嵌 ttf 是原公文的子集字体，
// 渲染别的正文时缺字会得到 0 宽字形，整行被压成一条。
{
  const from = 'function familyFor(fid){\n  switch(String(fid)){'
  if (!js.includes(from)) throw new Error('找不到 familyFor')
  const extra =
    'function familyFor(fid){\n' +
    "  const k = String(fid);\n" +
    "  if(k === 'sys-fs')  return \"'FangSong','STFangsong','仿宋','Songti SC','SimSun','Noto Serif CJK SC',serif\";\n" +
    "  if(k === 'sys-xbs') return \"'Songti SC','STSong','SimSun','Noto Serif CJK SC',serif\";\n" +
    "  if(k === 'sys-ht')  return \"'SimHei','黑体','Heiti SC','Noto Sans CJK SC',sans-serif\";\n" +
    '  switch(k){'
  js = js.replace(from, extra)
}

// 字幕元素引用改成惰性获取。
// 原来写成模块顶层 `const capEl=$('#caption') ...`：模块求值早于 Vue 挂载 DOM 时
// 这些引用恒为 null，首次 paint 就抛 "Cannot set properties of null (setting 'textContent')"。
// dev 下按需编译、求值晚，所以不暴露；生产包里必现。
{
  const re =
    /const capEl=\$\('#caption'\), capKind=\$\('#capKind'\), capFx=\$\('#capFx'\),\s*\n\s*capWhy=\$\('#capWhy'\), capBar=\$\('#capBar'\), capMeta=\$\('#capMeta'\);/
  if (!re.test(js)) throw new Error('找不到字幕元素常量，惰性化失败')
  js = js.replace(
    re,
    `let capEl=null, capKind=null, capFx=null, capWhy=null, capBar=null, capMeta=null;
function capRefs(){
  if(capEl) return;
  capEl=$('#caption'); capKind=$('#capKind'); capFx=$('#capFx');
  capWhy=$('#capWhy'); capBar=$('#capBar'); capMeta=$('#capMeta');
}`,
  )
  js = js.replace('function paintChrome(T, act){', 'function paintChrome(T, act){\n  capRefs();')
}

// boot 末尾挂一次编排层（此时 S.blocks 已就绪，剧本才能落到段上）
{
  const from = '  document.title=`戏阅 · 立体演出 · ' + '${doc.name}`;'
  if (!js.includes(from)) throw new Error('找不到 boot 尾部的标题赋值')
  js = js.replace(from, from + '\n  paintScriptLayer();')
}

// 去掉原来的自启动：末尾的 boot().catch(...) 整块摘掉，改由 startStage() 显式触发
js = js.replace(/boot\(\)\.catch\([\s\S]*?\}\);\s*$/, '')

// 文档来源改为「外壳给的当前文档」优先。
// 原来写死 fetch doc.json，于是从装置页点进 3D 演出永远是另一份公文。
{
  const from = "  const doc=await (await fetch(asset('doc.json'),{cache:'no-store'})).json();"
  if (!js.includes(from)) throw new Error('找不到 boot 里的 doc.json 加载语句')
  js = js.replace(
    from,
    `  /* 文档来源：外壳塞进来的当前文档优先；没有才回落到站点自带的 doc.json（离线兜底，
     内容是另一份公文，只在直接打开 /stage 且 store 为空时才会用到）。 */
  const doc = __extDoc || await (await fetch(asset('doc.json'),{cache:'no-store'})).json();`,
  )
}

writeFileSync(
  join(OUT, 'stage', 'engine.js'),
  `/* 由 tools/extract-stage.mjs 自 static/stage.html 机械抽取，请勿手改。
   本文件是「演出内核」：OFD 几何排版 + 时间轴 + 特效。
   已从全局脚本变成 ES 模块 —— 此前散落在 window 上的上千个符号不再污染全局。 */
import './stage.css';
${BASE_DECL}
${js}
${TAIL}
`,
  'utf8',
)

// ---- 3. DOM ----
const tpl = bodyLines.join('\n')
writeFileSync(
  join(OUT, 'components', 'StageHost.vue'),
  `<script setup lang="ts">
/**
 * 舞台宿主 DOM（由 extract-stage.mjs 自 static/stage.html 抽取）。
 * 这里只放结构，不放逻辑：引擎按 id 接管这些节点。
 * 用 markRaw 语义上等同静态模板，Vue 不做任何响应式追踪。
 */
</script>

<template>
${tpl}
</template>
`,
  'utf8',
)

console.log(
  `ok: css=${cssLines.length}行 engine=${js.split('\n').length}行 host=${bodyLines.length}行`,
)
