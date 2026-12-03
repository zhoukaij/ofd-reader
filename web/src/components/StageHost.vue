<script setup lang="ts">
/**
 * 舞台宿主 DOM（由 extract-stage.mjs 自 static/stage.html 抽取）。
 * 这里只放结构，不放逻辑：引擎按 id 接管这些节点。
 * 用 markRaw 语义上等同静态模板，Vue 不做任何响应式追踪。
 *
 * 样式按需注入，不进全局：
 * stage.css 里有 #stage{position:fixed} / .brand{flex-direction:column} / header button
 * 这类裸选择器，一旦被入口预加载，就会把装置页的纸张钉死在左上、把顶栏品牌挤成竖排。
 * 所以只在舞台挂载期间注入，卸载即移除 —— 与 DeviceView 注入 device.css 同一套规矩。
 */
import { onActivated, onBeforeUnmount, onDeactivated, onMounted } from 'vue'
import stageCss from '@/stage/stage.css?inline'

let styleEl: HTMLStyleElement | null = null

/* 注入用幂等函数，挂载和激活两条路都走它。
   之前只挂 onMounted/onBeforeUnmount，但 StageView 被 KeepAlive 缓存：
   离开时组件不卸载，stage.css 就留在 head 里，它自带的那套暗色 :root
   会继续覆盖全局令牌 —— 亮色主题下从剧场回到工作台，整页会被拽回暗色。 */
function inject(): void {
  if (styleEl) return
  styleEl = document.createElement('style')
  styleEl.dataset.stage = '1'
  styleEl.textContent = stageCss
  document.head.appendChild(styleEl)
}

function remove(): void {
  styleEl?.remove()
  styleEl = null
}

onMounted(inject)
onActivated(inject)
onDeactivated(remove)
onBeforeUnmount(remove)
</script>

<template>

<div id="stage">
  <div id="beam"></div>
  <div id="pool"></div>
  <div id="world"><div id="deck"></div></div>
</div>
<canvas id="dust"></canvas>
<div id="vignette"></div>
<div id="grain"></div>
<div id="fx"><div id="rush"></div><div id="flash"></div><div id="shock"></div>
  <div id="chap"><div id="chapLine"></div><div id="chapNo"></div></div>
  <div id="digit"></div>
  <div id="kw"></div>
</div>
<div id="toc"></div>
<div id="gauge"><div class="track"></div><div class="cap">目标年</div></div>

<header>
  <span class="logo">阅</span>
  <div class="brand"><b>OFD 阅读器</b><span>三维沉浸式阅读</span></div>
  <div class="grow"></div>
  <slot name="reading-modes" />
  <button id="btnRead" title="全屏阅读（F）">▤ 阅读</button>
  <button id="btnFx" title="特效与角色预设">✦ 特效</button>
  <button id="btnPersona" title="切换决策/执行/审计画像">◈ 决策</button>
  <button id="btnSound" title="声音（All synthesized in WebAudio）">◍ 声音</button>
  <button id="btnCue">分镜表</button>
  <button id="btnRestart">⟲ 重播</button>
</header>

<div id="hud">
  <div class="no"><b id="hudNo">01</b><span> / 06</span></div>
  <div class="dots" id="hudDots"></div>
</div>

<div id="caption">
  <div class="bar" id="capBar"></div>
  <div class="body">
    <div class="row1"><span id="capKind">语义</span><span id="capFx">特效</span></div>
    <div id="capWhy"></div>
    <div id="capMeta"></div>
  </div>
</div>

<div id="hint">空格 播放/暂停 · ← → 上一幕/下一幕 · R 重播 · C 分镜表</div>
<div id="fps"></div>

<aside id="cue">
  <div class="hd">
    <b>分镜表 / CUE SHEET</b>
    <p>每一段按语义分派动作，点任意一条直接跳到那一刻。</p>
  </div>
  <div id="cueList"></div>
</aside>

<aside id="fxPanel">
  <div class="hd">
    <b>演出编辑 / FX &amp; FOCUS</b>
    <p>每一类语义的入场动作可单独换；节奏倍率与角色画像即时生效。<br>只改"怎么演"，不改事件、数字、专名与对白。</p>
  </div>
  <div id="fxBody">
    <div class="grp"><h4>语义入场动作</h4><div id="fxKinds"></div>
      <p class="hintline">「原」= 保留默认分派。换动作后字色仍是原文，只有入场方式不同。</p>
    </div>
    <div class="grp"><h4>单段时长倍率</h4>
      <input type="range" id="fxDur" min="60" max="150" value="100" step="5">
      <p class="hintline">当前 <span class="slider-val" id="fxDurVal">1.00×</span>，改完点「重建时间轴」生效。总时长会随之改变。</p>
    </div>
    <div class="grp"><h4>跨文档锚点</h4><div id="fxAnchors"></div>
      <p class="hintline">点锚点跳到该数据/印章所在段落，供多文档对照时定位。</p>
    </div>
  </div>
  <div class="ft">
    <button id="fxReset">恢复默认</button>
    <button id="fxRebuild">重建时间轴</button>
  </div>
</aside>

<div id="endcard">
  <div class="veil"></div>
  <div class="card">
    <div class="eyebrow"><i class="seal-dot">档</i> ARCHIVE COMPLETE · 归档完成</div>
    <div class="t1">文件已归档</div>
    <div class="line"></div>
    <div class="meta">
      <div class="mi"><span>发文字号</span><b id="endDocno">—</b></div>
      <div class="mi"><span>版式页数</span><b id="endPages">—</b></div>
      <div class="mi"><span>发文机关</span><b id="endSign">—</b></div>
      <div class="mi"><span>成文日期</span><b id="endDate">—</b></div>
    </div>
    <div class="t2">归 档 封 存</div>
    <div class="endhint">按 R 重新阅读 · 按 F 进入全文阅读</div>
  </div>
</div>

<footer>
  <button class="play" id="btnPlay" aria-label="播放" aria-pressed="false"><span class="ico">▶</span><span class="lbl">播放</span></button>
  <div id="rail"><div id="railFill"></div><div id="ticks"></div></div>
  <span class="time" id="clock">0:00 / 0:00</span>
  <div class="speed" id="speedBox">
    <button data-speed="1" class="on">1×</button>
    <button data-speed="1.5">1.5×</button>
    <button data-speed="2.2">2.2×</button>
  </div>
  <div id="stagePager" title="在 3D 舞台上按页阅读（PageUp / PageDown）">
    <button id="btnStagePrev" title="上一页 (PageUp)">‹ 上一页</button>
    <span class="pg" id="stagePage">1 / 1</span>
    <button id="btnStageNext" title="下一页 (PageDown)">下一页 ›</button>
  </div>
</footer>

<div id="fade"></div>

<!-- 阅读器：跟 3D 舞台完全独立。它不参与时间轴，也不做任何透视 —— 
     用户按下"阅读"要的是能看清每一个字，不是再看一次演出。 -->
<div id="reader">
  <div id="rbar">
    <span class="t">OFD 阅读器 · 阅读</span>
    <span class="p" id="rpage">1 / 6</span>
    <span id="rsema">悬停文段看语义</span>
    <div class="grow"></div>
    <button id="btnNotes" class="on">批注栏</button>
    <button id="btnTwo">双页</button>
    <button id="btnPrev">↑ 上一页</button>
    <button id="btnNext">↓ 下一页</button>
    <button id="btnBack">返回演出</button>
  </div>
  <div id="rbody">
    <div id="rscroll"><div id="rstack"></div></div>
    <aside id="rnotes"><div class="nh"><b>批阅 · 关键点</b><span id="rnoteCount"></span></div></aside>
  </div>
  <div id="flip"><div class="blade"><div class="face"></div><div class="face bk"></div></div><div class="shadow"></div></div>
</div>
</template>
