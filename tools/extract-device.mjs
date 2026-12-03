/**
 * 一次性迁移脚本（已完成，勿再运行）：把 static/index.html（旧的「沉浸式 OFD
 * 智能体阅读装置」Demo）拆成工程里的三块：
 *   web/src/device/device.css   原样样式
 *   web/src/device/engine.js    原脚本 → ES 模块（不自动 init）
 *   web/src/views/DeviceView.vue 原 body 结构 → Vue 模板
 *
 * ⚠️ 2026-12-03 实测：static/index.html 已经**明显落后**于产物。
 * 重跑会把 device/engine.js 从 2260 行削到 1437 行、把已令牌化的 device.css
 * 退回硬编码色值、把 DeviceView.vue 的主题与面板逻辑删掉。
 * 要改装置页/编排台，请改 web/src/device 与 web/src/panel 下的文件。
 *
 * 原则：视觉与交互一行不改，只做「作用域」和「启动时机」两件事。
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = path.join(ROOT, 'static/index.html')
const OUT = path.join(ROOT, 'web/src')

const html = fs.readFileSync(SRC, 'utf8')
const LF = (s) => s.replace(/\r\n/g, '\n')

/** 取两个标记之间的内容（不含标记） */
function between(text, open, close, from = 0) {
  const a = text.indexOf(open, from)
  if (a < 0) throw new Error('找不到起始标记：' + open)
  const b = text.indexOf(close, a)
  if (b < 0) throw new Error('找不到结束标记：' + close)
  return { body: text.slice(a + open.length, b), start: a, end: b + close.length }
}

/* ---------------- 1. 样式 ---------------- */
const cssBlock = between(html, '<style>', '</style>')
let css = LF(cssBlock.body)

// body.theater 依赖 <body> 上的 class，卸载时由 stopDevice 清掉；这里补一条宿主高度
css += `
/* 工程外壳：装置页在 RouterView 里需要一个满高宿主 */
.device-root{height:100%}

/* 修旧页面的对比度 bug：AI 服务连接成功后 JS 会加 .on（金色渐变底），
   但 .tbtn.accent 的 color:var(--gold) 写在 .tbtn.on 之后且同特异性，
   结果金底金字完全看不清。这里显式压回深色字。 */
.tbtn.on.accent{color:#1a1408;font-weight:600}
`

/* ---------------- 2. 脚本 ---------------- */
const jsBlock = between(html, '<script>', '</script>', cssBlock.end)
let js = LF(jsBlock.body)

// 切段规则改成与舞台共用同一份实现（src/lib/gongwen.ts）。
// 否则装置页按它的规则切出 25 段、舞台按另一套切出 N 段，编排产物里的「第 p 段」就对不上纸面。
{
  const re = /  function parseDoc\(text\) \{[\s\S]*?\n  \}\n/
  if (!re.test(js)) throw new Error('找不到 parseDoc 定义，切段规则无法共享')
  js = js.replace(re, '')
  // 示例正文也共用一份，避免装置页与舞台各用各的样例
  const reSample = /  \/\/ 示例文档[^\n]*\n  const SAMPLE_DOC = \[[\s\S]*?\]\.join\('\\n'\);/
  if (!reSample.test(js)) throw new Error('找不到内置 SAMPLE_DOC，示例文档无法共享')
  js = js.replace(reSample, '')
  js =
    'import { parseGongwen, DEFAULT_DOC_TEXT } from "@/lib/gongwen"\n' +
    'const parseDoc = parseGongwen\nconst SAMPLE_DOC = DEFAULT_DOC_TEXT\n' +
    js
}

// 去掉 IIFE 外壳（模块本身就带严格模式与独立作用域）；开头可能有注释块，不用行首锚点
js = js.replace(/\(function \(\) \{\s*\n\s*'use strict';\s*\n/, '')
if (js.includes("(function () {\n  'use strict';")) throw new Error('IIFE 头未剥离，检查格式是否变化')

// 末尾的 init(); })(); 改为导出
const tailRe = /\n\s*init\(\);\s*\n\}\)\(\);\s*$/
if (!tailRe.test(js)) throw new Error('启动尾部未匹配，检查 init() 调用位置')
js = js.replace(tailRe, '\n')

// 原 IIFE 里 clearAllFx 被声明了两次（后一个覆盖前一个，旧代码靠函数提升兜住），
// 但 ES 模块是词法作用域，重复声明会直接 SyntaxError。删掉被覆盖的那个（无参版本）。
{
  const re = /  function clearAllFx\(\) \{[\s\S]*?\n  \}\n/
  if (!re.test(js)) throw new Error('找不到被覆盖的 clearAllFx 定义')
  js = js.replace(re, '')
}

// 文档与剧本要能被外壳（进而被舞台）拿到：在两个关键节点发通知
{
  // 载入正文完成后（此时 docTitle 已写好）
  const at = js.indexOf('    renderDoc();\n    renderScenes();')
  if (at < 0) throw new Error('找不到 loadDocument 的渲染节点')
  js = js.slice(0, at) + '    notifyDoc();\n' + js.slice(at)

  // 编排产物落地后
  const s2 = '    state.scenes = scenes;'
  if (!js.includes(s2)) throw new Error('找不到 scenes 赋值节点')
  js = js.replace(s2, s2 + '\n    notifyScenes();')
}

// bind() 里的 document/window 监听在重复挂载时会叠加（空格键会播放两次）。
// 用 AbortController 让每次 bind 先撤掉上一次的全局监听，元素级 onclick 照常重绑。
js = js.replace(
  'function bind() {',
  `let bindAbort = null
function bind() {
  if (bindAbort) bindAbort.abort()
  bindAbort = new AbortController()
  const sig = { signal: bindAbort.signal }`,
)
// keydown 监听同样要挂 abort 信号：定位到该段结尾的 `});` 后补参数
{
  const key = "document.addEventListener('keydown'"
  const at = js.indexOf(key)
  if (at < 0) throw new Error('找不到 keydown 监听')
  const end = js.indexOf('\n    });', at)
  if (end < 0) throw new Error('找不到 keydown 监听结尾')
  js = js.slice(0, end) + '\n    }, sig);' + js.slice(end + '\n    });'.length)
  // 顺带把可能已被移除的元素点击改成防御式（DOM 卸载后按键不应抛错）
  js = js.replace("if (e.code === 'Space') { e.preventDefault(); $('#btnPlay').click(); }",
    "if (e.code === 'Space') { e.preventDefault(); const b = $('#btnPlay'); if (b) b.click(); }")
  js = js.replace("if (e.key === 't' || e.key === 'T') $('#btnTheater').click();",
    "if (e.key === 't' || e.key === 'T') { const b = $('#btnTheater'); if (b) b.click(); }")
}
js = js.replace('    window.addEventListener(\'resize\', fitCanvas);', '    window.addEventListener(\'resize\', fitCanvas, sig);')

// 模块出口：外壳挂载后调用 startDevice()，离开前 stopDevice()
js += `

/* ---------------- 工程出口 ---------------- */
let started = false;

/* 文档 / 剧本的对外通知：外壳注册回调后，装置页一载入正文、一拿到编排结果，
   就把同一份数据交给 store —— 舞台据此排版，两边看到的是同一份文档。 */
let docCb = null;
let sceneCb = null;

function notifyDoc() {
  if (!docCb) return;
  try {
    docCb(
      BLOCKS.map((b) => ({ k: b.k, t: b.t, l: b.l, r: b.r })),
      state.docTitle || ''
    );
  } catch (e) {}
}

function notifyScenes() {
  if (!sceneCb) return;
  try { sceneCb(state.scenes.slice()); } catch (e) {}
}

/** 外壳注册「文档变了」的回调；注册时立刻回放一次当前文档 */
export function watchDeviceDoc(cb) {
  docCb = cb;
  notifyDoc();
}

/** 外壳注册「剧本变了」的回调；注册时立刻回放一次当前剧本 */
export function watchDeviceScenes(cb) {
  sceneCb = cb;
  notifyScenes();
}

/** 由 DeviceView 在 DOM 就绪后调用；重复调用只重新 init，不叠加全局监听 */
export function startDevice() {
  started = true;
  init();
}

/** 离开装置页：停播放、停粒子、撤掉 theater 全局态 */
export function stopDevice() {
  if (!started) return;
  try { stopPlay(true); } catch (e) {}
  try { cancelAnimationFrame(state.raf); } catch (e) {}
  try { if (praf) { cancelAnimationFrame(praf); praf = 0; parts.length = 0; } } catch (e) {}
  try { document.body.classList.remove('theater'); } catch (e) {}
  try {
    document.querySelectorAll('.toast.show, .caption.show').forEach(n => n.classList.remove('show'));
  } catch (e) {}
}

/** 调试出口保持原样（控制台 __XY__ 仍可用） */
export function deviceState() { return state; }
`

/* ---------------- 3. 模板 ---------------- */
const appBlock = between(html, '<div class="app">', '<canvas class="fx-canvas"')
// canvas 自身要保留标签（between 只给中间内容），toast 单独补
const canvasStart = html.indexOf('<canvas class="fx-canvas"')
const toastStart = html.indexOf('<div class="toast"')
const extra = { body: html.slice(canvasStart, toastStart) }
const toastLine = '<div class="toast" id="toast"></div>'

const tmpl = (appBlock.body.startsWith('\n') ? '<div class="app">' : '<div class="app">') + appBlock.body
const tpl = `\n${tmpl}\n${extra.body.trimEnd()}\n${toastLine}\n`

// 装置页顶栏补一个去 3D 演出的入口：旧页面里没有这一栏，
// 但两个页面现在同属一个 SPA，没有入口就互相到不了。
const tplWithStage = tpl.replace(
  '<button class="tbtn" id="btnTheater">',
  '<RouterLink to="/stage" class="tbtn" style="text-decoration:none"><span class="ic">▣</span>3D 演出</RouterLink>\n      <RouterLink to="/console" class="tbtn" style="text-decoration:none"><span class="ic">▤</span>工作台</RouterLink>\n      <button class="tbtn" id="btnTheater">',
)
if (tplWithStage === tpl) throw new Error('顶栏入口注入失败：btnTheater 标记变了')

const vue = `<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import deviceCss from '@/device/device.css?inline'
import { useDocStore, type Scene } from '@/stores/doc'
import type { GongwenBlock } from '@/lib/gongwen'

/**
 * 沉浸式阅读装置（原 static/index.html）。
 *
 * 三块都是从旧页机械抽取，视觉与交互未改：
 *   device.css  → 原 <style>
 *   device/engine.js → 原 <script>（去掉 IIFE 与自动 init）
 *   本模板      → 原 <body> 结构
 *
 * 三个工程化处理：
 * 1. 样式含 body / * 等全局选择器，只在挂载期间注入，离开即移除，避免污染其它路由；
 * 2. 引擎用 document.querySelector 找 DOM，所以本页不做 KeepAlive 缓存，
 *    与 /stage 的 3D 引擎互斥存在，不会出现两份 #stage；
 * 3. 这一页是「文档的入口」：载入正文、跑完编排后，把同一份段落与剧本交给 store，
 *    舞台据此排版。之前两边各读各的文档，看起来就是两个无关的 demo 拼在一起。
 */
defineOptions({ name: 'DeviceView' })

interface DeviceEngine {
  startDevice(): void
  stopDevice(): void
  watchDeviceDoc(cb: (blocks: GongwenBlock[], name: string) => void): void
  watchDeviceScenes(cb: (scenes: Scene[]) => void): void
}

let engine: DeviceEngine | null = null
let styleEl: HTMLStyleElement | null = null
const docStore = useDocStore()

onMounted(async () => {
  styleEl = document.createElement('style')
  styleEl.dataset.device = '1'
  styleEl.textContent = deviceCss
  document.head.appendChild(styleEl)

  engine = (await import('@/device/engine.js')) as unknown as DeviceEngine
  // 先注册再启动：init() 会立刻载入示例正文，回调要能收到第一份文档
  engine.watchDeviceDoc((blocks, name) => docStore.adopt(blocks, name))
  engine.watchDeviceScenes((list) => docStore.setScenes(list))
  engine.startDevice()
})

onBeforeUnmount(() => {
  engine?.stopDevice()
  styleEl?.remove()
  styleEl = null
})
</script>

<template>
  <div class="device-root">${tplWithStage}</div>
</template>
`

fs.mkdirSync(path.join(OUT, 'device'), { recursive: true })
fs.writeFileSync(path.join(OUT, 'device/device.css'), css)
fs.writeFileSync(path.join(OUT, 'device/engine.js'), js)
fs.writeFileSync(path.join(OUT, 'views/DeviceView.vue'), vue)

console.log('device.css   ', css.split('\n').length, 'lines')
console.log('engine.js    ', js.split('\n').length, 'lines')
console.log('DeviceView.vue', vue.split('\n').length, 'lines')
