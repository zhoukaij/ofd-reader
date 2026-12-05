/* 起源于 tools/extract-stage.mjs 自 static/stage.html 的机械抽取，
   但**之后一直是在本文件上继续维护的**（编排层、剧本层、目标选字、键盘让路……）：
   static/stage.html 已经落后，重跑抽取会把这些全部覆盖掉，不要再跑。
   视觉仍以 stage.css 为准；资源路径改成了 BASE_URL 形式，与原文件也不同。 */
/* 资源基址：dev 与生产都从站点根取 doc.json / fonts / image_*.png */
import { shortcutBlocked } from '@/lib/keys'
const ASSET_BASE = import.meta.env.BASE_URL || '/';
const asset = (p) => ASSET_BASE + String(p).replace(/^\/+/, '');

/* =========================================================================
   0. 常量 / 工具
   ========================================================================= */
const CVS = 0.87;                 // 基线→字顶 的经验比例（与版式一致）
/* 未读的字不该是白纸。
   原来是 0.04 —— 一张纸在开演前几乎是空的，观众看到的是"卡了"而不是"还没读到"。
   现在：当前页的未读字留 0.62（像铅笔先描过的底稿），前后邻页 0.26（在纵深里），
   读到的字落在 1。演出从"凭空写字"变成"墨色一点点加深"，纸始终是可读的。 */
const GHOST = 0.62;
const GHOST_OFF = 0.26;
const OP_FLOOR = 0.3;            // 写字动画的透明度下限：任何字都不许整帧消失
const STEP = 25;                  // 相邻纸页在圆周上的夹角（度）—— 决定"多页透视"的纵深
/* 装置页编排出的剧本（AI 幕表）。放在这里而不是文件末尾，是因为
   buildTimeline 要在建时间轴的同时把幕落到字上。 */
let __scenes = [];
const $ = s => document.querySelector(s);

const clamp = (v,a,b)=> v<a?a:(v>b?b:v);
const lerp  = (a,b,t)=> a+(b-a)*t;
const easeOutCubic = t => 1-Math.pow(1-t,3);
const easeOutQuint = t => 1-Math.pow(1-t,5);
const easeInQuad   = t => t*t;
const easeInCubic  = t => t*t*t;
const easeInOutCubic = t => t<.5 ? 4*t*t*t : 1-Math.pow(-2*t+2,3)/2;
const easeOutBack  = t => 1+2.2*Math.pow(t-1,3)+1.2*Math.pow(t-1,2);

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

/* =========================================================================
   1. 语义 → 动作 词典
   ========================================================================= */
const KIND = {
  redhead:{label:'红头',      fx:'红头压印',  why:'从纸面上方带压感落下，落定后一道光带横扫'},
  docno:  {label:'发文字号',  fx:'字号归位',  why:'字符从两侧散开处收拢成正位，色泽转灰'},
  title:  {label:'文件标题',  fx:'立体抬起',  why:'逐字从纸面深处抬升对焦，落定后画金线'},
  addr:   {label:'主送机关',  fx:'折页滑入',  why:'整段沿折页方向从左侧推入，带一点斜切'},
  h2:     {label:'章节标题',  fx:'墨线擦出',  why:'逐字从左擦出，左侧竖标随字生长'},
  item:   {label:'条款',      fx:'条款逐字',  why:'编号先亮，正文逐字上浮跟进'},
  body:   {label:'正文',      fx:'随笔上浮',  why:'逐字 6px 上浮，模拟视线的扫读节奏'},
  sign:   {label:'落款',      fx:'钢笔手写',  why:'钢笔贴着字底走，字随笔尖逐个写出'},
  date:   {label:'成文日期',  fx:'钤印落定',  why:'日期浮现后，公章从高处砸下、震一下纸'},
  note:   {label:'附注',      fx:'边注淡入',  why:'页边附注轻淡入，不与正文抢台'},
  page:   {label:'页码',      fx:'页码',      why:'页码随纸出现，不参与表演'}
};

/* 每个语义的字级动作：at(p,i,n) 返回该帧的样式片段 */
const FX = {
  redhead:{charDur:760, stag:34, col:'#B0202A',
    at(p){ const e=easeInQuad(p);
      return {o:Math.min(1,p*3.2), ty:-44*(1-e), s:1.18-.18*e, blur:(1-e)*2.8, color:'#B0202A'}; }},
  docno:{charDur:620, stag:15, col:'#4B4E57',
    at(p,i,n){ const e=easeOutQuint(p); const d=i-(n-1)/2;
      return {o:Math.min(1,p*2.4), tx:d*7.5*(1-e), color:'#4B4E57'}; }},
  title:{charDur:860, stag:24, col:'#14161B',
    at(p){ const e=easeOutCubic(p);
      return {o:Math.min(1,p*3.4), ty:26*(1-e), s:.72+.28*e, sy:.82+.18*e, blur:(1-e)*6, color:'#14161B'}; }},
  addr:{charDur:700, stag:9, col:'#262930',
    at(p){ const e=easeOutCubic(p);
      return {o:Math.min(1,p*3), tx:-62*(1-e), sk:-8*(1-e), color:'#262930'}; }},
  h2:{charDur:640, stag:32, col:'#191B21',
    at(p){ const e=easeOutCubic(p);
      return {o:Math.min(1,p*4), clip:1-e, color:'#191B21'}; }},
  item:{charDur:580, stag:13, col:'#20232A',
    at(p,i){ const e=easeOutCubic(p);
      return {o:Math.min(1,p*2.6), ty:8*(1-e), s:i<2?1+.06*(1-e):1,
              color:i<2?'#8A5410':'#20232A'}; }},
  body:{charDur:520, stag:10, col:'#1D2027',
    at(p){ const e=easeOutCubic(p);
      return {o:Math.min(1,p*2.4), ty:6*(1-e), color:'#1D2027'}; }},
  sign:{charDur:240, stag:86, col:'#111319',
    at(p){ return {o:1, clip:1-p, color:'#111319'}; }},
  date:{charDur:700, stag:20, col:'#2A2D34',
    at(p){ const e=easeOutCubic(p);
      return {o:Math.min(1,p*3), ty:5*(1-e), s:.93+.07*e, color:'#2A2D34'}; }},
  note:{charDur:520, stag:8, col:'#5E626C',
    at(p){ return {o:p, ty:4*(1-p), color:'#5E626C'}; }},
  page:{charDur:1, stag:0, col:'#5A5E67',
    at(){ return {o:1, color:'#5A5E67'}; }}
};

/* P1 用户可选 FX 变体：只改"入场动作"，不改 col（最终字色属于文档内容，不能被特效改掉）。
   binding 时用 {...FX_VARIANTS[key], col: 原始FX.col} 合成，保证写完的字还是原来的颜色。 */
const FX_VARIANTS = {
  none:  {label:'无',      charDur:120, stag:0,  at(){ return {o:1}; }},
  rise:  {label:'上浮',    charDur:560, stag:14, at(p){ const e=easeOutCubic(p);
            return {o:Math.min(1,p*3), ty:10*(1-e)}; }},
  spot:  {label:'聚光',    charDur:720, stag:20, at(p){ const e=easeOutQuint(p);
            return {o:Math.min(1,p*3.2), s:.86+.14*e, blur:(1-e)*5.5}; }},
  inkmark:{label:'朱批',   charDur:640, stag:18, at(p){ const e=easeOutCubic(p);
            return {o:Math.min(1,p*2.6), clip:1-e, sk:-5*(1-e)}; }},
  leap:  {label:'跃升',    charDur:500, stag:11, at(p){ const e=easeOutBack(p);
            return {o:Math.min(1,p*3), ty:14*(1-e), s:1+.05*Math.sin(Math.PI*p)}; }}
};
/* 取某块最终生效的 FX：用户选了变体则用变体的动作，但 col 一律沿用原语义。
   绝不让"换特效"把正文写成红字/金字 —— 那是改文档内容，不是改演出。 */
function fxFor(b){
  const base=FX[b.k]||FX.body;
  if(!b.fxKey) return base;
  const v=FX_VARIANTS[b.fxKey];
  if(!v) return base;
  return {...v, col:base.col};
}

/* 编排技能 → 字级动作。
   舞台原先只按"文体"配动作（红头压印 / 标题抬起 / 正文上浮），模型选了什么技能
   纸上完全看不出来 —— 这就是「AI 与展示两张皮」。每个技能在这里都有一条
   能截帧认出来的曲线，落到该幕 target 的那几个字上。 */
const SCENE_FX = {
  reveal:    {charDur:520, at(p){ const e=easeOutCubic(p); return {o:Math.min(1,p*2.6), ty:8*(1-e)}; }},
  slide:     {charDur:480, at(p){ const e=easeOutCubic(p); return {o:Math.min(1,p*2.6), tx:-18*(1-e)}; }},
  rotate3d:  {charDur:560, at(p){ const e=easeOutCubic(p); return {o:Math.min(1,p*2.4), tx:14*Math.sin(Math.PI*p), s:.94+.06*e}; }},
  blink:     {charDur:720, at(p){ const k=Math.abs(Math.sin(p*Math.PI*3.5)); return {o:clamp(.22+.78*k,0,1)}; }},
  glow:      {charDur:900, at(p){ const e=Math.sin(Math.PI*p); return {o:1, color:'#8A3E06', ty:-6*e, s:1+.03*e}; }},
  typewriter:{charDur:170, at(p){ return {o:1, clip:1-p}; }},
  scan:      {charDur:560, at(p){ const e=Math.sin(Math.PI*p); return {o:1, ty:-3*e, color:'#7A4A00'}; }},
  marker:    {charDur:660, at(p){ const e=easeOutCubic(p); return {o:1, clip:1-e, color:'#8A2418'}; }},
  countup:   {charDur:760, at(p){ const e=easeOutBack(p); return {o:1, s:.68+.32*e, color:'#8A3E06'}; }},
  decode:    {charDur:780, at(p){ return {o:clamp(.3+.7*Math.abs(Math.sin(p*Math.PI*3)),0,1)}; }},
  stamp:     {charDur:950, at(p){ const e=easeInCubic(Math.min(1,p/.62)); return {o:Math.min(1,p*4), s:1.2-.2*e, blur:(1-e)*2.6}; }},
  wave:      {charDur:720, at(p){ return {o:1, ty:-7*Math.sin(p*Math.PI*2)}; }},
  glitch:    {charDur:540, at(p){ const e=Math.sin(p*Math.PI*6); return {o:1, tx:e*3, sk:e*3}; }},
  shake:     {charDur:580, at(p){ const e=Math.sin(p*Math.PI*6); return {o:1, tx:e*3.4}; }},
  spotlight: {charDur:800, at(p){ const e=easeOutCubic(p); return {o:.38+.62*e, s:1.06-.06*e, blur:(1-e)*1.8}; }},
  chroma:    {charDur:660, at(p){ const e=Math.sin(Math.PI*p); return {o:1, tx:1.8*e, color:'#8A2C2C'}; }}
};

/* 批注 / 印记类技能：不改"字怎么动"，改"纸上多一笔"。
   字只做一个极轻的沉淀（o→1、2px 内收），真正的戏在叠加层上：
   划线、竖排批注、小「阅」章、压圈、公章、泼墨、检阅光带。
   以前这些痕迹是引擎每页自动铺的（buildMarks），纸上会出现一枚
   哪都选不到的「阅」章 —— 现在它们全部由剧本点名，位置与时机都可改。 */
const DECO = {
  pen:   {dur:1560, kind:'pen'},
  seal4: {dur:760,  kind:'seal4'},
  ring:  {dur:980,  kind:'ring'},
  gong:  {dur:1150, kind:'gong'},
  ink:   {dur:1150, kind:'ink'},
  beam:  {dur:1050, kind:'beam'}
};
/* 印记类的字效曲线：只让这几字"沉"下去，别抢叠加层的戏 */
const DECO_SETTLE = {charDur:420, at(p){ const e=easeOutCubic(p); return {o:Math.min(1,p*2.8), ty:2*(1-e)}; }};
['pen','seal4','ring','gong','ink','beam'].forEach(id=>{ SCENE_FX[id]=DECO_SETTLE; });

/* 角色画像语义：只改"看什么"（高亮权重 / 晕染主题 / 旁白口吻），
   不改事件、数字、专名、对白意图 —— 这是本项目的硬约束。 */
const PERSONAS = {
  decision:{label:'决策', color:'#E5B45C', hl:['num','date'],         ink:'gold',
    voice:{block:'这段写的是{p}，{n}字，落在第{page}页。', scan:'本页关键数据 {count} 处，已逐一点亮。',
      seal:'公章落定，文件生效。', turn:'翻页。', chap:'进入新的一章。', fin:'书页合拢。'}},
  exec:    {label:'执行', color:'#5FD0C0', hl:['item','addr','body'], ink:'gold',
    voice:{block:'{p}共 {n} 字，落在第 {page} 页；这里是要落实的条款。', scan:'扫到 {count} 个数字，都是执行要点。',
      seal:'章已盖，可以开始办了。', turn:'下一页，接着看。', chap:'换到下一部分。', fin:'读完了，书页合拢。'}},
  audit:   {label:'审计', color:'#B2271B', hl:['num','redhead','sign'], ink:'jade',
    voice:{block:'第 {page} 页，{p}；核对 {n} 字。', scan:'检出 {count} 处数值，逐一校验。',
      seal:'用印完成，留痕可查。', turn:'翻页续核。', chap:'进入下一节。', fin:'核验完毕。'}}
};

/* 钢笔 / 公章 图形 */
const PEN_SVG = `<svg viewBox="0 0 30 100" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="pB" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#2A3644"/><stop offset=".34" stop-color="#0A1017"/><stop offset=".62" stop-color="#1B2633"/><stop offset="1" stop-color="#070B10"/></linearGradient>
    <linearGradient id="pG" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#E0C68C"/><stop offset=".5" stop-color="#B08E4A"/><stop offset="1" stop-color="#6E5524"/></linearGradient>
    <linearGradient id="pS" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#F4F7FA"/><stop offset=".45" stop-color="#AAB6C4"/><stop offset="1" stop-color="#6E7A88"/></linearGradient>
  </defs>
  <path d="M9 4 Q15 1 21 4 L20 30 Q15 32 10 30 Z" fill="url(#pB)"/>
  <path d="M17.6 5 Q20 4.4 19.6 8 L18 24 Q17 25 16.2 24 Z" fill="url(#pG)"/>
  <rect x="9" y="29" width="12" height="3" rx="1" fill="url(#pG)"/>
  <path d="M10 32 Q15 34 20 32 L16 63 Q14 66 12 63 Z" fill="url(#pB)"/>
  <path d="M12.2 34 Q13 34.6 12.8 37 L10.6 61 Q10 60 10.4 58 Z" fill="#516073" opacity=".55"/>
  <path d="M12 63 Q14 65 16 63 L14.2 74 Q13 75.2 12.4 73.8 Z" fill="#121820"/>
  <path d="M12.2 66 L15.6 66 M12.3 69 L15.3 69 M12.5 72 L15 72" stroke="#2C3745" stroke-width=".8"/>
  <path d="M12.4 74 Q13 75 13.8 74 L12.6 90 Q10.6 94 10 98 Q10.6 92 11.4 88 Z" fill="url(#pS)"/>
  <path d="M11.3 82 L12.2 82" stroke="#5C6877" stroke-width=".7"/>
  <circle cx="10" cy="98" r="1.05" fill="#101820"/>
</svg>`;

const SEAL_TOOL_SVG = `<svg viewBox="0 0 88 96" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="sW" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#5A1E17"/><stop offset=".3" stop-color="#A54535"/><stop offset=".62" stop-color="#8A3226"/><stop offset="1" stop-color="#481410"/></linearGradient>
    <linearGradient id="sB" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#93732F"/><stop offset=".5" stop-color="#CFAD5E"/><stop offset="1" stop-color="#7B5E22"/></linearGradient>
  </defs>
  <ellipse cx="44" cy="14" rx="15" ry="7" fill="#8A3226"/>
  <path d="M29 14 Q26 22 29 28 L59 28 Q62 22 59 14 Z" fill="url(#sW)"/>
  <ellipse cx="44" cy="14" rx="15" ry="7" fill="none" stroke="#3E110D" stroke-width=".8"/>
  <path d="M26 28 Q44 33 62 28 L64 64 Q44 70 24 64 Z" fill="url(#sW)"/>
  <path d="M30 30 Q31 31 31 46 L30 62" stroke="#C96A55" stroke-width="1.2" opacity=".42" fill="none"/>
  <ellipse cx="44" cy="64" rx="20" ry="5.5" fill="url(#sB)"/>
  <rect x="24" y="64" width="40" height="6" fill="url(#sB)"/>
  <path d="M25 70 Q44 76 63 70 L60 84 Q44 89 28 84 Z" fill="#6E231B"/>
  <ellipse cx="44" cy="84" rx="16" ry="4.6" fill="#B23A2C"/>
  <ellipse cx="44" cy="84" rx="14" ry="3.6" fill="none" stroke="#8E2B20" stroke-width="1"/>
</svg>`;

/* 小「阅」章：一方朱红私章，方框 + 楷体"阅"。
   跟公章形状差得越远越好 —— 方、小、歪，缺一个就变成公章了。 */
const SEAL_YUE_SVG = '<svg viewBox="0 0 40 40"><rect x="2.6" y="2.6" width="34.8" height="34.8" rx="3.2" fill="none" stroke="#B2271B" stroke-width="2.5" opacity=".93"/><text x="20" y="22" text-anchor="middle" dominant-baseline="middle" font-size="21" font-family="Kaiti SC,KaiTi,STKaiti,serif" font-weight="700" fill="#B2271B">阅</text></svg>';

function starPts(cx, cy, R, r){
  const p=[];
  for(let i=0;i<10;i++){
    const rad = i%2===0?R:r, a=-Math.PI/2+i*Math.PI/5;
    p.push((cx+rad*Math.cos(a)).toFixed(2)+','+(cy+rad*Math.sin(a)).toFixed(2));
  }
  return p.join(' ');
}
function sealSvg(name){
  name = String(name||'人民政府').replace(/\s/g,'');
  /* 真公章就是"一圈 + 弧形单位名 + 中间五角星"：不加内圈、不加小字，留出字的位置 */
  const R=52, RB=37.8, fs=11.8, ls=0.5;
  const arcLen=Math.PI*RB, textLen=[...name].length*(fs+ls);
  const start=Math.max(1.2, Math.min(44, ((arcLen-textLen)/2)/arcLen*100));
  return `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <path id="sArc" d="M${(60-RB).toFixed(2)},60 A${RB},${RB} 0 0 1 ${(60+RB).toFixed(2)},60" fill="none"/>
      <!-- 印泥渗透：极轻的位移把边缘咬毛，才不像矢量图章 -->
      <filter id="sInk" x="-10%" y="-10%" width="120%" height="120%">
        <feTurbulence type="fractalNoise" baseFrequency="1.15" numOctaves="2" seed="17" result="nz"/>
        <feDisplacementMap in="SourceGraphic" in2="nz" scale="1.5"
          xChannelSelector="R" yChannelSelector="G"/>
      </filter>
    </defs>
    <g filter="url(#sInk)">
      <circle cx="60" cy="60" r="${R}" fill="none" stroke="#AF2318" stroke-width="3" opacity=".94"/>
      <text font-size="${fs}" fill="#AF2318" letter-spacing="${ls}" font-family="Songti SC,SimSun,serif" font-weight="700">
        <textPath href="#sArc" startOffset="${start.toFixed(2)}%">${esc(name)}</textPath>
      </text>
      <polygon points="${starPts(60,60,14.2,5.6)}" fill="#AF2318" opacity=".94"/>
    </g>
  </svg>`;
}

/* =========================================================================
   2. 状态
   ========================================================================= */
const S = {
  doc:null, K:1, W:0, H:0, R:1500,
  pages:[], blocks:[], beats:[], cams:[], shks:[],
  total:0, T:0, playing:false, speed:1, last:0,
  actPage:0, beatKey:'', mouse:{x:0,y:0}, mx:0, my:0,
  /* 当前聚焦的段落（文档段落号）与它落在第几页。null = 没有钉住的段落。
     阅读器与首页纸面共用这一份状态 —— 各自记一份必然会在切换时不一致。
     focusNavT 是"刚跳过去"的时间戳：平滑滚动过程中聚焦页会短暂不在视野里，
     没有这段保护期，滚动动画演到一半就会被判成"人已经翻走了"而清掉聚焦。 */
  focusP:null, focusPage:null, focusNavT:0
};

/* =========================================================================
   3. 字体
   ========================================================================= */
const FONT_FACES = [
  ['XYFS','fonts/font_10_10.ttf'], ['XYXBS','fonts/font_17_17.ttf'],
  ['XYHT','fonts/font_109_109.ttf'], ['XYKT','fonts/font_125_125.ttf']
];
function injectFonts(){
  const css = FONT_FACES.map(([f,src]) =>
    `@font-face{font-family:'${f}';src:url('${asset(src)}') format('truetype');font-display:block}`).join('');
  const st=document.createElement('style'); st.textContent=css; document.head.appendChild(st);
}
function familyFor(fid){
  const k = String(fid);
  if(k === 'sys-fs')  return "'FangSong','STFangsong','仿宋','Songti SC','SimSun','Noto Serif CJK SC',serif";
  if(k === 'sys-xbs') return "'Songti SC','STSong','SimSun','Noto Serif CJK SC',serif";
  if(k === 'sys-ht')  return "'SimHei','黑体','Heiti SC','Noto Sans CJK SC',sans-serif";
  switch(k){
    case '10': return "'XYFS','FangSong','仿宋','STFangsong',serif";
    case '17': case '100': return "'Songti SC','SimSun','STSong','XYXBS',serif";
    case '49': case '109': case '63': return "'XYHT','SimHei','黑体',sans-serif";
    case '125': return "'XYKT','KaiTi','楷体',serif";
    case '8': case '72': return "'Times New Roman',serif";
    default: return "'XYFS','FangSong',serif";
  }
}
function spacingFor(s, sx){
  if(String(s.fontId)==='8'||String(s.fontId)==='72') return '0';
  if(!s.adv) return '0';
  const want = s.adv/(sx||1) - s.fs;
  /* 字距必须与字号同一单位：字号已乘 S.K 变成 px，这里再用 mm（1mm≈3.78px）
     会把负字距放大约 1.5 倍，数字段直接叠成鬼影。统一乘 S.K 换成 px。 */
  return Math.abs(want)>0.02 ? (want*S.K).toFixed(2)+'px' : '0';
}

/* =========================================================================
   4. 渲染（真 OFD 坐标，mm → px）
   ========================================================================= */
function fitStage(){
  /* 右栏展开时舞台要让位：纸按剩下的宽度重排，否则会被压在面板底下。
     1200 以下面板是浮层（见 panel.css），舞台仍按整宽算。 */
  const panel = document.body.classList.contains('panel-open') ? 392 : 0;
  const availH = innerHeight - 176;
  const availW = innerWidth - (innerWidth >= 1100 ? 350 : 272) - panel;
  S.K = Math.max(.6, Math.min(availW/210.02, availH/297.01));
  S.W = 210.02*S.K; S.H = 297.01*S.K;
  S.R = Math.round(S.W*2.7);
}

function renderPages(){
  const deck = $('#deck');
  deck.innerHTML='';
  S.pages = [];

  S.doc.pages.forEach((pg, pi)=>{
    const el = document.createElement('section');
    el.className='pg';
    el.style.width = S.W+'px'; el.style.height = S.H+'px';
    el.style.left = (-S.W/2)+'px'; el.style.top = (-S.H/2)+'px';

    const sheet = document.createElement('div');
    sheet.className='sheet';
    el.appendChild(sheet);

    const back = document.createElement('div');
    back.className='back';
    el.appendChild(back);

    const fiber = document.createElement('div'); fiber.className='fiber'; sheet.appendChild(fiber);
    const dust = document.createElement('div'); dust.className='dust'; sheet.appendChild(dust);

    (pg.images||[]).forEach(im=>{
      if(!im.res) return;
      /* 整页扫描底图不画：文字层已经重建，再叠一张整页位图会"双影"（且该资源常缺，白白 404） */
      if(im.w >= 205 || im.h >= 292) return;
      const img=document.createElement('img');
      img.src=asset('image_'+im.res+'.png');
      img.style.cssText='position:absolute;pointer-events:none;mix-blend-mode:multiply;opacity:.95;'+
        `left:${im.x*S.K}px;top:${im.y*S.K}px;width:${im.w*S.K}px;height:${im.h*S.K}px;`;
      img.onerror=()=>img.remove();
      sheet.appendChild(img);
    });

    const charMap = new Map();
    const rec = {el, sheet, chars:[], blocks:[], index:pi, charMap,
                 dim:null, glare:null, focus:null, scan:null, seal:null, pen:null, ring:null,
                 caret:null, markSvg:null, markPath:null, markText:null, markBlock:null};

    pg.segs.forEach(s=>{
      const seg=document.createElement('span');
      seg.className='seg';
      seg.dataset.id=s.id;
      seg.style.left=(s.x*S.K)+'px';
      seg.style.fontSize=(s.fs*S.K)+'px';
      seg.style.fontFamily=familyFor(s.fontId);
      seg.style.top=((s.baseline - s.fs*CVS)*S.K)+'px';
      if(s.color) seg.style.color=s.color;

      const sxRaw = (s.sx && Math.abs(s.sx-1)>0.03)? s.sx : 1;
      const squash = sxRaw<0.85;
      const fsz = squash? s.fs*sxRaw : s.fs;
      if(squash){
        seg.style.top=((s.baseline - fsz*CVS)*S.K)+'px';
        seg.style.fontSize=(fsz*S.K)+'px';
        seg.style.letterSpacing=(Math.max(0, s.adv-fsz)*S.K).toFixed(2)+'px';
      } else {
        seg.style.letterSpacing = spacingFor(s, sxRaw);
        if(sxRaw!==1) seg.style.transform=`scaleX(${sxRaw})`;
      }

      const text=String(s.text);
      const list=[];
      const numRe=/\d[\d.,:：]*%?/g; let m;
      const numIdx=new Set();
      while((m=numRe.exec(text))){ for(let i=0;i<m[0].length;i++) numIdx.add(m.index+i); }

      for(let i=0;i<text.length;i++){
        const ch=document.createElement('span');
        ch.className='ch'; ch.textContent=text[i];
        if(numIdx.has(i)) ch.classList.add('num');
        seg.appendChild(ch);
      }
      sheet.appendChild(seg);
      charMap.set(pi+'|'+s.id, [...seg.querySelectorAll('.ch')]);
    });

    /* 装饰层 */
    const mk=(cls)=>{ const d=document.createElement('div'); d.className=cls; sheet.appendChild(d); return d; };
    rec.focus = mk('focus');
    rec.dim   = mk('dim');
    rec.glare = mk('glare');
    rec.scan  = mk('scan');
    rec.sheen = mk('sheen');
    rec.ring  = mk('ring');
    rec.spark = mk('spark');
    rec.caret = mk('caret');
    rec.corner = mk('corner');
    rec.wet    = mk('wet');

    /* P0-3 晕染爆发层：每页一个，盖章/数据点亮时定位到目标重启动画。
       9 层结构 = 云 + 扫光 + 6 微滴 + 金框，详见 CSS .ifx。 */
    const ifx = mk('ifx');
    ifx.innerHTML='<div class="cloud"></div><div class="sweep"></div>'+
      '<div class="drop"></div><div class="drop"></div><div class="drop"></div>'+
      '<div class="drop"></div><div class="drop"></div><div class="drop"></div>'+
      '<div class="frame"></div>';
    rec.ifx = ifx;

    deck.appendChild(el);
    S.pages.push(rec);
  });
  return S.pages;
}

/* 量取每个字的纸内坐标（此时必须没有 3D 变换，否则 rect 会被透视污染） */
function measure(){
  const world=$('#world');
  world.style.transform='none';
  S.pages.forEach(p=>p.el.style.transform='none');
  void document.body.offsetHeight;

  S.pages.forEach(p=>{
    const pr=p.sheet.getBoundingClientRect();
    p.chars.forEach(c=>{
      const r=c.el.getBoundingClientRect();
      c.x=r.left-pr.left; c.y=r.top-pr.top; c.w=r.width; c.h=r.height;
    });
    p._z=null;                 // 强制下一帧把圆周变换写回去（不然会停在 transform:none）
  });
}

/* =========================================================================
   5. 语义分块
   ========================================================================= */
function buildBlocks(){
  const bodyMM=5.63;
  const right=Math.max(...S.doc.pages.flatMap(p=>p.lines.map(l=>l.x1)));
  const out=[];

  S.doc.pages.forEach((pg, pageIdx)=>{
  /* 0) 段落的真实类型：typeset 已经把 parseDoc 的结果写进每个 seg.k。
        不再靠"字号大就是标题"猜 —— 那个猜法会把标题也判成红头，标题被写成红字。 */
  const kindBySeg=new Map();
  (S.doc.blocks||[]).forEach(b=>{ (b.segIds||[]).forEach(id=>kindBySeg.set(id,b.k)); });

  let cur=null;
  pg.lines.forEach(ln=>{
    const t=ln.text.trim(); if(!t) return;
    const mm=ln.mm;
    let k='body';
    if(/^[—–\-\s]*\d+[—–\-\s]*$/.test(t)) k='page';          // 页码横线行
    else if(/〔\d{4}〕\d+号/.test(t) || /^[\u4e00-\u9fa5]{0,8}〔.+〕.+号$/.test(t)) k='docno';
    else if(/^\d{4}年\d{1,2}月\d{1,2}日$/.test(t)) k='date';
    else if(mm>=bodyMM*1.22) k=(pageIdx===0 && ln.baseline<110)?'redhead':'title';
    else if(/[：:]$/.test(t) && t.length<60) k='addr';
    else if(t.length<=14 && ln.x1>right*0.72 && pageIdx>=S.doc.pages.length-2) k='sign';
    else if(/^（.*）$/.test(t) && t.length<20) k='note';
    else if(/^[一二三四五六七八九十]+[、．.]/.test(t)) k='h2';
    else if(/^[（(][一二三四五六七八九十\d]+[）)]/.test(t)) k='item';
    const srcK=kindBySeg.get(ln.segs && ln.segs[0]);
    if(srcK && srcK!=='page') k=srcK;

      const full = ln.x1 >= right - ln.mm*1.8;
      const mergeable = (k==='body'||k==='item'||k==='h2');
      const centered = Math.abs((ln.x0+ln.x1)/2 - S.doc.pageW/2) < ln.mm*2.2;
      const same = cur && cur.page===pageIdx && (
        (mergeable && cur.k===k && cur._lastFull) ||
        ((k==='title'||k==='redhead') && cur.k===k && centered) ||
        (k==='addr' && cur.k==='addr' && /[，、,]$/.test(cur.t)));

      if(same){
        cur.t += t; cur.lines.push(ln);
      } else {
        cur={k, t, page:pageIdx, lines:[ln]};
        out.push(cur);
      }
      cur._lastFull=full;
      if(!mergeable && k!=='title' && k!=='redhead' && k!=='addr') cur=null;
    });
  });
  out.forEach(p=>delete p._lastFull);

  /* 2) 主送机关经常折行：第一行没有冒号会被判成正文，第二行才以"："收尾 —— 并回主送 */
  for(let i=2;i<out.length;i++){
    const b=out[i], prev=out[i-1], before=out[i-2];
    if(b.k==='addr' && prev.k==='body' && prev.page===b.page && before &&
       (before.k==='title'||before.k==='redhead'||before.k==='docno') &&
       prev.lines.length===1 && b.lines.length===1 && b.t.length<40 &&
       !/[。；;]$/.test(prev.t)){
      prev.k='addr';
      prev.t = prev.t + b.t;
      prev.lines = prev.lines.concat(b.lines);
      out.splice(i,1); i--;
    }
  }

  /* 3) 主送机关只可能出现在"正文第一段之前"；正文途中的冒号行（…现提出如下实施意见：）一律算正文 */
  out.forEach((b,i)=>{
    if(b.k!=='addr') return;
    const earlier = out.slice(0,i).some(x=>x.page===b.page && (x.k==='body'||x.k==='item'));
    if(earlier) b.k='body';
  });

  /* 4) 同类别、行距连续、且下一块的首行紧贴左边距（不是缩进起段）—— 说明是同一段被拆开了，拼回去。
        公文每段首行缩进两个字，所以"首行是否贴边距"就是"是否另起一段"的判据。 */
  const bodyX = Math.min(...out.filter(b=>b.k==='body')
    .flatMap(b=>b.lines.map(l=>l.x0)).filter(v=>v>0));
  for(let i=1;i<out.length;i++){
    const b=out[i], prev=out[i-1];
    if(b.page!==prev.page || b.k!==prev.k) continue;
    if(!(b.k==='body'||b.k==='item'||b.k==='addr')) continue;
    const last=prev.lines[prev.lines.length-1], first=b.lines[0];
    if(!last || !first) continue;
    const contiguous = (first.baseline-last.baseline) <= last.mm*1.9;
    const atMargin = (first.x0 - bodyX) < 1.0;
    if(contiguous && atMargin){
      prev.t += b.t;
      prev.lines = prev.lines.concat(b.lines);
      out.splice(i,1); i--;
    }
  }

  /* 首页的落款/日期在正文末，单独认出来 */
  const p1=out.filter(p=>p.page===0);
  const nameLine=p1.find(p=>/^[\u4e00-\u9fa5]{2,12}(政府|局|办公室|委员会|公司)$/.test(p.t) && p.k==='body');
  if(nameLine){
    nameLine.k='sign';
    const i=out.indexOf(nameLine);
    if(out[i+1] && out[i+1].k==='body' && /^\d{4}年\d{1,2}月\d{1,2}日$/.test(out[i+1].t)) out[i+1].k='date';
  }
  /* 末页"印发"行：当作 note */
  out.forEach(b=>{ if(/印发$/.test(b.t) && b.k==='body') b.k='note'; });

  /* 挂字 */
  out.forEach(b=>{
    const seen=new Set();
    b.chars=[];
    b.lines.forEach(ln=>{
      (ln.segs||[]).forEach(id=>{
        const key=b.page+'|'+id;
        if(seen.has(key)) return; seen.add(key);
        const arr=S.pages[b.page].charMap.get(key);
        if(arr) b.chars.push(...arr.map(el=>({el})));
      });
    });
    b.chars=b.chars.map(o=>o.el);
    b.chars.forEach((el,i)=>{ el.__b=b; el.__i=i; });

    const cs=b.chars.map(el=>chRec(b.page, el)).filter(Boolean);
    b.box = cs.length ? {
      x0: Math.min(...cs.map(c=>c.x)), x1: Math.max(...cs.map(c=>c.x+c.w)),
      y0: Math.min(...cs.map(c=>c.y)), y1: Math.max(...cs.map(c=>c.y+c.h))
    } : {x0:0,x1:0,y0:0,y1:0};
    b.cw = cs;
  });

  /* 过滤空块 */
  S.blocks = out.filter(b=>b.cw.length);
  S.blocks.forEach(b=>{ b.cw.forEach((c,i)=>{ c.i=i; c.n=b.cw.length; c.block=b; c.kind=b.k; c.fx=fxFor(b); }); });
  S.pages.forEach(p=>p.blocks=[]);
  S.blocks.forEach(b=>S.pages[b.page].blocks.push(b));

  /* 没被任何语义块收走的散字（多为页码/边角字样）：自成一块，随纸出现 */
  S.pages.forEach((p,pi)=>{
    const stray=p.chars.filter(c=>!c.block);
    if(!stray.length) return;
    const box={ x0:Math.min(...stray.map(c=>c.x)), x1:Math.max(...stray.map(c=>c.x+c.w)),
                y0:Math.min(...stray.map(c=>c.y)), y1:Math.max(...stray.map(c=>c.y+c.h)) };
    const b={k:'page', t:'', page:pi, lines:[], cw:stray, box, t0:0, dur:260};
    stray.forEach((c,i)=>{ c.i=i; c.n=stray.length; c.block=b; c.kind='page'; c.fx=FX.page; });
    p.blocks.push(b);
  });
}
let _charIndex=new Map();
function chRec(pi, el){ return _charIndex.get(el); }

/* =========================================================================
   5.5 朱批：红笔划线 + 页边竖排批注
   全片都是"机器在演"：光、纸、字。只有当一支红笔落下来划过一句、旁边写两个
   字的时候，这叠纸才像"有人看过"。所以这一层必须留白多、动作少、颜色克制。
   ========================================================================= */
const MARK_KW=[
  [/落实|责任|问责|压责|考核/, '压责'],
  [/严禁|一律|不得|禁止|红线|查处/, '红线'],
  [/目标|任务|指标|到\s*\d{4}\s*年|完成/, '对标'],
  [/机制|体系|制度|长效|常态/, '建制'],
  [/保障|资金|投入|要素/, '保障']
];

function buildMarks(){
  S.marks=[];
  const NS='http://www.w3.org/2000/svg';
  const last=S.pages.length-1;

  S.pages.forEach((p,pi)=>{
    /* 人为痕迹不再"每页自动铺"。
       以前这里会给每页挑一段划红线、批两个字、盖一枚「阅」章 —— 用户看到
       一枚章却在整个技能库里找不到它，问"这玩意儿哪来的"。
       现在划线/批注/章都是剧本里的幕（pen / seal4 / ring / gong / ink / beam），
       位置与时机都在右栏可改。 */
    if(!S.ambientMarks) return;
    if(pi===last) return;                       /* 末页留给钤印与收场 */
    const cands=S.blocks.filter(b=>b.page===pi && b.k==='body' && b.cw.length>=18);
    if(!cands.length) return;

    /* 优先挑"有可批之处"的段（命中关键词），没有就挑本页最长的一段 */
    let pick=null, label='重点';
    for(const kw of MARK_KW){
      const hit=cands.filter(b=>kw[0].test(b.t)).sort((a,b)=>b.cw.length-a.cw.length)[0];
      if(hit){ pick=hit; label=kw[1]; break; }
    }
    if(!pick){ pick=cands.slice().sort((a,b)=>b.cw.length-a.cw.length)[0]; }
    if(pick._mark) return;
    pick._mark=true;

    /* 只划"首行"的脚下。整段画框就成了文本框，一行手划才像批阅。 */
    const firstY=Math.min(...pick.cw.map(c=>c.y));
    const ch0=pick.cw[0];
    const line=pick.cw.filter(c=>c.y < firstY+ch0.h*0.55);
    if(!line.length) return;
    const x0=Math.min(...line.map(c=>c.x))-2;
    const x1=Math.max(...line.map(c=>c.x+c.w))+2;
    const yl=firstY+ch0.h*1.02;
    const len=Math.max(40,x1-x0);

    /* 手划的线不会是一条直尺线：中段压一点、收笔挑起来 */
    const d=`M${x0.toFixed(1)},${yl.toFixed(1)}`+
      ` C${(x0+len*0.28).toFixed(1)},${(yl+2.6).toFixed(1)}`+
      ` ${(x0+len*0.58).toFixed(1)},${(yl-1.9).toFixed(1)}`+
      ` ${(x0+len*0.84).toFixed(1)},${(yl+0.9).toFixed(1)}`+
      ` S${x1.toFixed(1)},${(yl-0.6).toFixed(1)} ${(x1+7).toFixed(1)},${(yl-4.6).toFixed(1)}`;

    const svg=document.createElementNS(NS,'svg');
    svg.setAttribute('class','mark');
    svg.setAttribute('width',S.W); svg.setAttribute('height',S.H);
    svg.setAttribute('viewBox',`0 0 ${S.W} ${S.H}`);
    const path=document.createElementNS(NS,'path');
    path.setAttribute('d',d);
    path.setAttribute('pathLength','1');
    path.style.strokeDasharray='1';
    path.style.strokeDashoffset='1';
    svg.appendChild(path);
    p.sheet.appendChild(svg);
    p.markSvg=svg; p.markPath=path;

    /* 页边竖排朱批：比正文大一号才像"批"上去的，跟正文一样大就成了正文 */
    const fs=clamp(ch0.h*1.34, 13, 30);
    const mc=document.createElement('div');
    mc.className='mc';
    mc.textContent=label;
    mc.style.fontSize=fs.toFixed(1)+'px';
    mc.style.left=(S.W - fs*1.42 - 13).toFixed(1)+'px';
    mc.style.top=(firstY - fs*0.1).toFixed(1)+'px';
    p.sheet.appendChild(mc);
    p.markText=mc;

    /* 批完之后补一枚小私章「阅」：朱批是"看过"，小章是"认了"。
       方章、小、略歪 —— 三个条件缺一个就变成公章。 */
    const msz=Math.round(clamp(ch0.h*1.75, 22, 40));
    const ms=document.createElement('div');
    ms.className='mseal';
    ms.style.width=msz+'px'; ms.style.height=msz+'px';
    ms.style.left=(S.W - msz*0.5 - 26).toFixed(1)+'px';
    /* 落在批注的"下方"，不能和批注的两个字叠在一起 —— 章压字是最露怯的一处 */
    ms.style.top=Math.min(S.H - msz*0.5 - 12, firstY + fs*2.1 + msz*0.5 + 2).toFixed(1)+'px';
    ms.innerHTML='<svg viewBox="0 0 40 40"><rect x="2.6" y="2.6" width="34.8" height="34.8" rx="3.2" fill="none" stroke="#B2271B" stroke-width="2.5" opacity=".93"/><text x="20" y="22" text-anchor="middle" dominant-baseline="middle" font-size="21" font-family="Kaiti SC,KaiTi,STKaiti,serif" font-weight="700" fill="#B2271B">阅</text></svg>';
    p.sheet.appendChild(ms); p.mseal=ms;

    p.markBlock=pick;
    p.markLabel=label;
    S.marks.push({page:pi, block:pick, label});
  });


}

/* 建立 char 记录（在量取之后） */
function buildCharRecords(){
  _charIndex=new Map();
  S.pages.forEach((p,pi)=>{
    p.chars=[];
    p.sheet.querySelectorAll('.seg').forEach(seg=>{
      const id=seg.dataset.id;
      const arr=[...seg.querySelectorAll('.ch')];
      arr.forEach(ch=>{
        const rec={el:ch, page:pi, seg, x:0,y:0,w:0,h:0, t0:0,dur:1, done:false, hidden:false, lit:false};
        _charIndex.set(ch, rec);
        p.chars.push(rec);
      });
    });
    /* 初始全隐：等演出把它们"生"出来 */
    p.chars.forEach(c=>{ c.el.style.opacity=GHOST; });
  });
}

/* =========================================================================
   6. 时间轴
   ========================================================================= */
/* P1 单段时长倍率：只乘语义块时长，不动 turn/seal/scan 这些结构性节拍，
   也不动相机关键帧 —— 节奏主轴不能被用户拧歪。 */
function blockDur(b){
  const n=b.cw.length;
  const mul=S.durMul||1;
  let base;
  switch(b.k){
    case 'redhead': base=1000; break;
    case 'docno':   base=720; break;
    case 'title':   base=clamp(n*44, 1100, 1800); break;
    case 'addr':    base=800; break;
    case 'h2':      base=850; break;
    case 'sign':    base=clamp(n*90, 800, 1400)+200; break;
    case 'date':    base=760; break;
    case 'note':    base=620; break;
    case 'item':    base=clamp(n*15, 700, 1250); break;
    case 'page':    base=220; break;
    default:        base=clamp(n*13, 620, 1150);
  }
  return base*mul;
}

function buildTimeline(){
  const beats=[];
  S.cams=[]; S.shks=[];
  S.signBeat=null;                    /* 时间轴重建后旧的 block 引用就失效了 */
  let t=0;

  beats.push({type:'intro', t0:0, dur:1200, page:0});
  t=880;

  S.pages.forEach((pg,pi)=>{
    if(pi>0){
      beats.push({type:'turn', t0:t, dur:1320, from:pi-1, to:pi, page:pi});
      /* 只推进 1040ms：新页转到位前 0.3s 就开始落字，"边翻边写"才有生气。
         全等 1320 会让每一翻都先出现 1.3 秒空白纸，像卡了一拍。 */
      t+=1040;
    }
    pg.blocks.forEach(b=>{
      const dur=blockDur(b);
      b.t0=t; b.dur=dur;
      beats.push({type:'block', t0:t, dur, block:b, page:pi});
      /* 章节：除了纸上写字，再给一条出界的金线（见 paintChap） */
      if(b.k==='h2' && b.t.trim().length<=24){
        const m=(b.t||'').trim().match(/^[一二三四五六七八九十]+/);
        b.no = m? m[0] : '';
        beats.push({type:'chap', t0:t, dur:Math.round(dur*2.3), block:b, page:pi});
      }

      const n=b.cw.length;
      const fx=fxFor(b);
      const stag=Math.min(fx.stag, (dur*0.62)/Math.max(1,n));
      b.cw.forEach((c,i)=>{
        c.t0 = t + i*stag;
        c.dur = Math.max(fx.charDur, 120);
        c.fx = fx;
        c.scene = null;
        c.intensity = 1;
      });
      /* 红头/印章落定的震动 */
      if(b.k==='redhead') S.shks.push({t:t+dur*0.72, amp:3.4});

      t += dur + ((b.k==='body'||b.k==='item')?100:160);

      /* 落款写完 → 日期落下 → 才盖章。顺序错了会"盖在还没写的日期上"。 */
      if(b.k==='date' && pg.blocks.some(x=>x.k==='sign')){
        beats.push({type:'seal', t0:t, dur:1150, block:b, page:pi});
        t += 1150+200;
      }
    });

    /* 这一页读完了 → 红笔落下来，划一句、批两个字。
       朱批永远在"读完之后"，因为批注是读过才有的东西，顺序反了就成了预告。 */
    if(pg.markBlock){
      const dur=860;
      beats.push({type:'mark', t0:t, dur, block:pg.markBlock, page:pi, label:pg.markLabel});
      t += dur+170;
    }

    const nums=pg.chars.filter(c=>c.el.classList.contains('num'));
    if(nums.length>=3){
      beats.push({type:'scan', t0:t, dur:950, page:pi, count:nums.length});
      t += 950+200;
    }
    t += 220;
  });

  beats.push({type:'finale', t0:t, dur:1100, page:S.pages.length-1});
  S.beats=beats;
  S.total=t+1100;

  applyScenes();
  buildCams();
}

/* 把装置页编排出的剧本落到字上。
   只认"落点精确"的幕：target 在这段正文里找不到就整幕跳过 ——
   宁可少演一幕，也不按模糊匹配演错一句（v2 文档 G5 的硬规矩）。
   找到之后：命中字的动作换成该幕的技能曲线，时间落在这一块开演后不久，
   该幕起一条 scene 字幕，幕表点进来时也能看到同一段。 */
function applyScenes(){
  if(typeof __scenes==='undefined' || !__scenes || !__scenes.length){ clearDecos(); return; }
  let nApp=0;
  __scenes.forEach((sc,si)=>{
    const b=blockOfScene(sc);
    if(!b) return;
    const rg=sceneRange(sc,b);
    if(!rg) return;
    const chars=b.cw.slice(rg.start, rg.start+rg.n);
    if(!chars.length) return;
    const dur=clamp(+sc.dur||1200, 500, 3000);
    const t0=Math.max(0, b.t0 + Math.min(220, b.dur*0.2));
    const fx=SCENE_FX[sc.skill]||SCENE_FX.reveal;
    const stag=Math.min(26, (dur*0.42)/chars.length);
    const intensity=clamp(+sc.intensity||1, .5, 2);
    const glyphs=new Map();
    chars.forEach((c,i)=>{
      const cue={fx, t0:t0+i*stag, dur:Math.max(240, dur*.52), intensity};
      glyphs.set(c, cue);
      Object.assign(c, cue);
      c.scene=si;
    });
    S.beats.push({type:'scene', t0, dur:dur+260, block:b, page:b.page, scene:sc, no:si+1, glyphs});
    nApp++;
  });
  if(nApp) S.beats.sort((a,b)=>a.t0-b.t0);
  buildSceneDecos();
}

/* 一幕作用于哪些字：由 scene.target 在这一段里的位置决定。
   改作用文字（纸上点选）之后，字效与批注都会重新按这个范围落位。 */
function sceneRange(sc,b){
  const target=String(sc.target||'').trim();
  if(!target) return {start:0, n:b.cw.length};
  const at=String(b.t||'').indexOf(target);
  if(at<0) return null;
  return {start:at, n:target.length};
}

const NS_SVG='http://www.w3.org/2000/svg';
function svgEl(tag, attrs){
  const el=document.createElementNS(NS_SVG,tag);
  for(const k in attrs) el.setAttribute(k, attrs[k]);
  return el;
}
function bboxOf(chars){
  return {
    x0:Math.min(...chars.map(c=>c.x)), x1:Math.max(...chars.map(c=>c.x+c.w)),
    y0:Math.min(...chars.map(c=>c.y)), y1:Math.max(...chars.map(c=>c.y+c.h))
  };
}
/* 按行分组：一幕可能跨好几行，划线要一行一条，不能一条斜线糊过去 */
function rowsOf(chars){
  const rows=[];
  chars.slice().sort((a,b)=> (a.y-b.y) || (a.x-b.x)).forEach(c=>{
    const r=rows.find(r=> Math.abs(r.y-c.y) < c.h*0.6);
    if(r) r.cs.push(c); else rows.push({y:c.y, cs:[c]});
  });
  return rows.map(r=>{
    const cs=r.cs.slice().sort((a,b)=>a.x-b.x);
    return {
      x0:Math.min(...cs.map(c=>c.x)), x1:Math.max(...cs.map(c=>c.x+c.w)),
      y:Math.max(...cs.map(c=>c.y+c.h))
    };
  }).sort((a,b)=>a.y-b.y);
}
function decoLabel(sc, chars){
  const t = chars.map(c=> c.el.textContent || '').join('') || String(sc.target||'');
  for(const kw of MARK_KW){ if(kw[0].test(t)) return kw[1]; }
  const tag = String(sc.tag||'');
  return /^[\u4e00-\u9fa5]{2}$/.test(tag) ? tag : '重点';
}
function issuer(){
  const s=(S.blocks||[]).find(b=>b.k==='sign');
  const t=(s && s.t || '').replace(/\s/g,'');
  return t && t.length<=14 ? t : '人民政府';
}

/* 批注 / 印记：把"纸上的那一笔"挂到这一幕的选区上。
   容器铺满整页（坐标系就是纸张坐标），子元素按选区位置摆放，
   这样划线、批注、章、圈都能用同一套页面坐标算，不必各自换算。 */
function clearDecos(){
  (S.decos||[]).forEach(d=>{ if(d.el && d.el.parentNode) d.el.parentNode.removeChild(d.el); });
  S.decos=[];
}
function buildSceneDecos(){
  clearDecos();
  if(!__scenes.length) return;
  __scenes.forEach((sc,si)=>{
    const spec=DECO[sc.skill];
    if(!spec) return;
    const b=blockOfScene(sc);
    if(!b) return;
    const rg=sceneRange(sc,b);
    if(!rg) return;
    const chars=b.cw.slice(rg.start, rg.start+rg.n);
    const page=S.pages[b.page];
    if(!chars.length || !page || !page.sheet) return;
    const beat=(S.beats||[]).find(x=>x.type==='scene' && x.no===si+1);
    if(!beat) return;
    const rec=makeDeco(spec, chars, sc, b);
    if(!rec) return;
    rec.t0=beat.t0; rec.dur=spec.dur; rec.page=b.page; rec.scene=si;
    page.sheet.appendChild(rec.el);
    S.decos.push(rec);
  });
}

function makeDeco(spec, chars, sc, b){
  const box=bboxOf(chars);
  const W=Math.max(4, box.x1-box.x0), H=Math.max(4, box.y1-box.y0);
  const rows=rowsOf(chars);
  const el=document.createElement('div');
  el.className='sdeco sdeco-'+spec.kind;
  el.style.width=S.W+'px'; el.style.height=S.H+'px';
  el.style.opacity='0';
  const rec={el, kind:spec.kind, box};

  if(spec.kind==='pen'){
    const svg=svgEl('svg',{viewBox:`0 0 ${S.W} ${S.H}`, width:S.W, height:S.H});
    rec.paths=rows.map(r=>{
      const x0=r.x0-2, x1=r.x1+3, y=r.y+2, len=Math.max(30, x1-x0);
      const d=`M${x0.toFixed(1)},${y.toFixed(1)}`+
        ` C${(x0+len*0.3).toFixed(1)},${(y+2.4).toFixed(1)}`+
        ` ${(x0+len*0.62).toFixed(1)},${(y-1.7).toFixed(1)}`+
        ` ${x1.toFixed(1)},${(y+0.8).toFixed(1)}`;
      const p=svgEl('path',{d, pathLength:'1'});
      p.style.strokeDasharray='1'; p.style.strokeDashoffset='1';
      svg.appendChild(p);
      return p;
    });
    el.appendChild(svg);
    const fs=clamp(chars[0].h*1.34, 12, 28);
    const mc=document.createElement('div');
    mc.className='sd-mc'; mc.textContent=decoLabel(sc, chars);
    mc.style.fontSize=fs.toFixed(1)+'px';
    mc.style.left=(S.W - fs*1.42 - 13).toFixed(1)+'px';
    mc.style.top=(rows[0].y - fs*1.35).toFixed(1)+'px';
    el.appendChild(mc); rec.mc=mc;

    const msz=Math.round(clamp(chars[0].h*1.75, 22, 40));
    const ms=document.createElement('div');
    ms.className='sd-seal4';
    ms.style.width=msz+'px'; ms.style.height=msz+'px';
    ms.style.left=(S.W - msz*0.5 - 26).toFixed(1)+'px';
    ms.style.top=Math.min(S.H - msz - 12, rows[0].y + fs*1.1).toFixed(1)+'px';
    ms.innerHTML=SEAL_YUE_SVG;
    el.appendChild(ms); rec.seal=ms;
  }

  if(spec.kind==='ring'){
    const svg=svgEl('svg',{viewBox:`0 0 ${S.W} ${S.H}`, width:S.W, height:S.H});
    const cx=(box.x0+box.x1)/2, cy=(box.y0+box.y1)/2;
    const rx=W/2+9, ry=H/2+7;
    /* 手画的圈不会闭合、也不会正 —— 起笔多绕一点、末笔挑出去 */
    const p=svgEl('path',{d:
      `M${(cx-rx*0.92).toFixed(1)},${(cy+ry*0.3).toFixed(1)}`+
      ` C${(cx-rx).toFixed(1)},${(cy-ry*0.9).toFixed(1)} ${(cx+rx*0.75).toFixed(1)},${(cy-ry*1.15).toFixed(1)} ${(cx+rx*0.96).toFixed(1)},${(cy-ry*0.1).toFixed(1)}`+
      ` S${(cx+rx*0.5).toFixed(1)},${(cy+ry*1.12).toFixed(1)} ${(cx-rx*0.7).toFixed(1)},${(cy+ry*0.72).toFixed(1)}`,
      pathLength:'1'});
    p.style.strokeDasharray='1'; p.style.strokeDashoffset='1';
    svg.appendChild(p); el.appendChild(svg); rec.paths=[p];
  }

  if(spec.kind==='seal4' || spec.kind==='gong'){
    const big = spec.kind==='gong';
    /* 公章按页宽定尺寸（约 18%，接近真章在 A4 上的比例），
       不跟着选区大小走 —— 选区一大就盖出一枚脸盆大的章，纸当场不能读了。 */
    const size = big ? Math.round(clamp(S.W*0.185, 84, 132))
                     : Math.round(clamp(chars[0].h*1.8, 24, 42));
    const d=document.createElement('div');
    d.className = big ? 'sd-gong' : 'sd-seal4';
    d.style.width=size+'px'; d.style.height=size+'px';
    if(big){
      d.innerHTML=sealSvg(issuer());
      d.style.left=(box.x1 - size*0.62).toFixed(1)+'px';
      d.style.top=(box.y1 - size*0.62).toFixed(1)+'px';
    }else{
      d.innerHTML=SEAL_YUE_SVG;
      d.style.left=(box.x1 + 6).toFixed(1)+'px';
      d.style.top=(box.y1 - size*0.55).toFixed(1)+'px';
    }
    el.appendChild(d); rec.stamp=d;
  }

  if(spec.kind==='ink'){
    const svg=svgEl('svg',{viewBox:`0 0 ${S.W} ${S.H}`, width:S.W, height:S.H});
    const cx=(box.x0+box.x1)/2, cy=(box.y0+box.y1)/2;
    /* 墨团按页宽封顶：跟着选区走的话，一整句的墨点会把半张纸糊死 */
    const R=Math.min(Math.max(W,H)*0.62, S.W*0.2);
    /* 不用 SVG 渐变：动态插进来的 <radialGradient> 在某些渲染路径下会解析成空填充，
       表现就是"节点在、画不出来"。改成几层实心椭圆叠淡 + CSS blur 化边，稳且更像墨。 */
    [[1.06,0.88,0.30],[0.78,0.62,0.26],[0.50,0.40,0.22]].forEach(([sx,ry,op])=>{
      svg.appendChild(svgEl('ellipse',{
        cx:cx.toFixed(1), cy:cy.toFixed(1),
        rx:(R*sx).toFixed(1), ry:(R*ry).toFixed(1),
        fill:'#1A1F2A', opacity:String(op)
      }));
    });
    /* 溅点：墨不会只落一团，边上要有几滴 */
    for(let i=0;i<7;i++){
      const a=(i/7)*Math.PI*2 + 0.4;
      const r=R*(1.0+0.22*Math.sin(i*2.1));
      svg.appendChild(svgEl('circle',{
        cx:(cx+Math.cos(a)*r*1.05).toFixed(1),
        cy:(cy+Math.sin(a)*r*0.72).toFixed(1),
        r:(1.4+((i*3)%4)*0.9).toFixed(1),
        fill:'#1B202B', opacity:'0.5'
      }));
    }
    el.appendChild(svg); rec.ink=svg;
  }

  if(spec.kind==='beam'){
    const band=document.createElement('div');
    band.className='sd-beam';
    band.style.left=(box.x0-16).toFixed(1)+'px';
    band.style.width=(W+32).toFixed(1)+'px';
    band.style.top=box.y0.toFixed(1)+'px';
    el.appendChild(band); rec.beam=band;
  }

  return rec;
}

/* 批注层的时间轴：与字效同一套 T，暂停/试演/翻页都跟着走 */
function paintDecos(T){
  if(!S.decos || !S.decos.length) return;
  const act=S.actPage;
  for(const d of S.decos){
    const show=d.page===act;
    if(d.el._hid!==!show){ d.el.style.display = show? '' : 'none'; d.el._hid=!show; }
    if(!show) continue;
    const q=clamp((T-d.t0)/d.dur,0,1);
    const on = q>0;
    const op = on ? '1' : '0';
    if(d.el._op!==op){ d.el.style.opacity=op; d.el._op=op; }
    if(!on) continue;

    if(d.kind==='pen'){
      const draw=easeOutCubic(clamp(q/0.58,0,1));
      const off=(1-draw).toFixed(3);
      if(d._o!==off){ d.paths.forEach(p=>{ p.style.strokeDashoffset=off; }); d._o=off; }
      const qt=clamp((q-0.5)/0.5,0,1);
      const mo=(qt<=0?0:0.95*Math.min(1,qt*1.7)).toFixed(2);
      if(d._mo!==mo){
        d._mo=mo; d.mc.style.opacity=mo;
        d.mc.style.transform=`translateY(${((1-qt)*9).toFixed(1)}px)`;
      }
      const qm=clamp((q-0.72)/0.28,0,1);
      const e=easeOutBack(qm);
      const so=(0.92*clamp(qm*2.4,0,1)).toFixed(2);
      const st=`translate(-8%,-8%) scale(${(1.7-0.7*e).toFixed(3)}) rotate(${(-14+4*e).toFixed(1)}deg)`;
      if(d._so!==so+'|'+st){ d._so=so+'|'+st; d.seal.style.opacity=so; d.seal.style.transform=st; }
    }

    if(d.kind==='ring'){
      const draw=easeOutCubic(clamp(q/0.62,0,1));
      const off=(1-draw).toFixed(3);
      if(d._o!==off){ d.paths[0].style.strokeDashoffset=off; d._o=off; }
    }

    if(d.kind==='seal4' || d.kind==='gong'){
      const e = d.kind==='gong' ? easeInCubic(clamp(q/0.55,0,1)) : easeOutBack(clamp(q/0.5,0,1));
      const s = d.kind==='gong' ? (1.9-0.9*e) : (1.6-0.6*e);
      /* 公章留一点透：真章压字也是"看得见字、认得清章"，全实心会把正文盖死 */
      const o = ((d.kind==='gong'?0.84:0.94)*clamp(q*3,0,1)).toFixed(2);
      const tr=`scale(${s.toFixed(3)}) rotate(${(d.kind==='gong'?-7:-12)+5*e}deg)`;
      const key=o+'|'+tr;
      if(d._st!==key){ d._st=key; d.stamp.style.opacity=o; d.stamp.style.transform=tr; }
    }

    if(d.kind==='ink'){
      const e=easeOutCubic(clamp(q/0.7,0,1));
      const key=`${(0.55+0.45*e).toFixed(3)}|${(0.6+0.4*e).toFixed(3)}`;
      if(d._ik!==key){ d._ik=key; d.ink.style.opacity=clamp(q*2.2,0,1).toFixed(2); d.ink.style.transform=`scale(${(0.72+0.28*e).toFixed(3)})`; }
    }

    if(d.kind==='beam'){
      const e=easeInOutCubic(clamp(q/0.78,0,1));
      const y=(d.box.y1-d.box.y0)*e;
      /* 光带要有一段"停住"的时间：sin 曲线只在中间一瞬亮，切过去就看不见了 */
      const hold=Math.min(clamp(q/0.14,0,1), clamp((1-q)/0.22,0,1));
      const o=(0.9*hold).toFixed(2);
      const key=o+'|'+y.toFixed(1);
      if(d._bm!==key){ d._bm=key; d.beam.style.opacity=o; d.beam.style.transform=`translateY(${y.toFixed(1)}px)`; }
    }
  }
}

function buildCams(){
  const cams=[];
  const readTilt=6.5;
  /* 开场：从纸堆正上方俯冲下来。镜头先高、远、俯，落到阅读位 —— 
     比"从侧面斜推"更像镜头在找焦点，也更像一叠纸被翻开前的最后一眼。 */
  cams.push({t:0,   rot:-10, z:-2600, tilt:58, y:70, spot:0, ease:easeOutQuint});
  cams.push({t:900, rot:0,   z:0,     tilt:readTilt, y:0, spot:1});

  S.beats.filter(b=>b.type==='turn').forEach(tu=>{
    /* 稳态机位不偏航：每页姿态已经用 rotateY((i-act)*STEP) 把"当前页"归到正对镜头（见 paint）。
       相机这里若再按页序转 -act*STEP，就是同一件事做两遍 —— 第二页起当前页被叠加
       -25°/-50°…，以 S.R 为半径甩向左边，越翻越偏，第一页因为页序=0 才看不出来。
       翻页的"穿越感"改由中段几度的瞬时摆动 + 推近 + 俯仰给，稳态机位保持 0。 */
    const a=0, b2=0;
    cams.push({t:tu.t0,               rot:a,     z:0,    tilt:readTilt, y:0,  spot:1, ease:easeInOutCubic});
    /* 穿越：先"钻进"正在读的这一页（相机推到 z 转正、纸面几乎正对镜头），
       再贴着纸面快速偏航扫到下一页，最后退回收正。
       不能在中段把整摞纸转到两页中间 —— 那样镜头会卡在两张纸的缝里，看到的是一堵白墙。 */
    cams.push({t:tu.t0+tu.dur*0.46,   rot:a-2,   z:600,  tilt:2,        y:0,  spot:0, ease:easeInOutCubic});
    /* 贴着纸面停一拍（一直保持居中、占满画面），把"甩出去"压到最后 240ms：
       中途就开始偏航的话，画面会长时间左重右空，读起来像镜头滑了。 */
    cams.push({t:tu.t0+tu.dur*0.64,   rot:a-5,   z:640,  tilt:2,        y:0,  spot:0, ease:easeInOutCubic});
    cams.push({t:tu.t0+tu.dur*0.80,   rot:b2,    z:420,  tilt:3,        y:0,  spot:0, ease:easeInOutCubic});
    cams.push({t:tu.t0+tu.dur,        rot:b2,    z:0,    tilt:readTilt, y:0,  spot:1, ease:easeOutCubic});
  });

  const fin=S.beats.find(b=>b.type==='finale');
  cams.push({t:fin.t0, rot:0, z:0, tilt:readTilt, y:0, spot:1});
  cams.push({t:S.total, rot:0, z:-300, tilt:11, y:0, spot:0, ease:easeInOutCubic});

  cams.sort((a,b)=>a.t-b.t);
  S.cams=cams;
}

function cameraAt(T){
  const c=S.cams;
  let i=0;
  for(let k=0;k<c.length;k++) if(c[k].t<=T) i=k;
  const a=c[i], b=c[Math.min(i+1,c.length-1)];
  const span=Math.max(1,b.t-a.t);
  const p=clamp((T-a.t)/span,0,1);
  const e=(b.ease||easeInOutCubic)(p);
  return {
    rot: lerp(a.rot,b.rot,e), z: lerp(a.z,b.z,e), tilt: lerp(a.tilt,b.tilt,e),
    y: lerp(a.y,b.y,e), spot: lerp(a.spot,b.spot,e)
  };
}

function pageAt(T){
  /* 3D 舞台按页阅读：锁定页码时不再跟时间轴走。
     "停下即读"的全文显示（S._read/_readPage，见 applyChar）依赖 act，
     所以这里一锁定，切页就等于切到那一页的全文可读态。 */
  if(S.pagePin!=null) return clamp(S.pagePin, 0, Math.max(0,(S.pages||[]).length-1));
  let pi=0;
  for(const b of S.beats){
    if(b.t0>T) break;
    if(b.type==='turn'){ pi = (T-b.t0)/b.dur<0.5 ? b.from : b.to; }
    else if(b.type==='finale' && T>=S.total) pi=0;
    else if(b.page!=null) pi=b.page;
  }
  return pi;
}

/* 更新控制条上的页码与按钮可用性（只在数值变化时写 DOM） */
function updateStagePager(){
  const n=S.pages?S.pages.length:0;
  const cur=(S.pagePin!=null?S.pagePin:Math.max(0,S.actPage||0));
  const key=cur+'/'+n;
  if(S._pagerKey===key) return;
  S._pagerKey=key;
  const el=$('#stagePage'); if(el) el.textContent=(cur+1)+' / '+n;
  const pv=$('#btnStagePrev'), nx=$('#btnStageNext');
  if(pv) pv.disabled = cur<=0 || n<2;
  if(nx) nx.disabled = cur>=n-1 || n<2;
}

/* 在 3D 舞台上翻页：不进全屏阅读器、不改时间轴，
   只把当前页切到锁定的页序 —— 演出停住、相机摆正、该页全文可读。 */
function stageGoto(pi){
  if(!S.pages || S.pages.length<2) return;
  const p=clamp(pi, 0, S.pages.length-1);
  const previous=S.actPage;
  if(previous!==p && S.focusP!=null) clearParagraphFocus();
  S.pagePin=p;
  setPlaying(false);
  S.calm=1;                 /* 立即进入"停下即读"，不等 0.9s 缓动 */
  /* 时间轴也挪到这一页的起点：用户翻到第3页后按播放，就从第3页接着演，
     而不是"啪"地回到第1页。beats 按时间排，第一个命中即该页最早锚点。 */
  let start=0;
  for(const b of S.beats){
    if(b.type==='turn' && b.to===p){ start=b.t0+b.dur; break; }
    if(b.page===p){ start=b.t0; break; }
  }
  S.T=start; AU.lastT=S.T; AU.lastHead=null;
  if(AU.ctx) auPaper();     /* 复用阅读器的纸张翻页音 */
  updateStagePager();
  paint();
  animatePageArrival(S.pages[p].el, previous, p);
}

let pageArrival;
function animatePageArrival(element, from, to){
  if(!element || from==null || from<0 || from===to) return;
  pageArrival?.cancel();
  if(matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const offset=to>from ? 28 : -28;
  pageArrival=element.animate([
    { translate: offset+'px 0' },
    { translate: '0 0' },
  ], { duration: 220, easing: 'cubic-bezier(.2,.75,.25,1)' });
}

/* 推镜头：钤印时推到落款上、数据检阅时轻推到纸心。
   返回缩放系数与锚点（锚点是"纸心为原点"的偏移，缩放时锚点保持不动）。 */
function zoomAt(T){
  for(const z of (S.zooms||[])){
    if(T < z.t0 || T > z.t1) continue;
    const inP = clamp((T - z.t0)/z.ramp, 0, 1);
    const outP = clamp((z.t1 - T)/z.ramp, 0, 1);
    const k = Math.min(easeInOutCubic(inP), easeInOutCubic(outP));
    return { s: 1 + (z.s - 1)*k, ax: z.ax*k, ay: z.ay*k };
  }
  return { s:1, ax:0, ay:0 };
}

/* =========================================================================
   7. 绘制循环
   ========================================================================= */
function applyChar(c, T){
  /* 单幕试演：全场静止可读，只有"这一幕绑定的字"才跑特效曲线。
     没有这一条，时间轴跳到本幕起点后，紧随其后的段落也会按各自 t0 起幕——
     用户改第一幕，却看到主送机关那句跟着动。一幕的效果只属于它 target 的那几个字。
     每幕保留自己的字形参数，即使同一个字也属于剧本里的另一幕。 */
  const cue = S.auditionGlyphs?.get(c);
  if(S.auditionGlyphs && !cue){
    if(c._aud!==1){
      const col=(c.fx&&c.fx.col)||'#1D2027';
      c.el.style.opacity='1'; c.el.style.transform=''; c.el.style.clipPath='';
      c.el.style.filter=''; c.el.style.color=col; c.el.style.textShadow='';
      c._op='1'; c._tr=''; c._cp=''; c._fl=''; c._col=col; c._aud=1;
    }
    return;
  }
  if(c._aud===1){ c._aud=0; c._op=null; c._tr=null; c._cp=null; c._fl=null; c._col=null; }
  /* 阅读态：当前页每个字都按"已写完"落定。只写一次（_rd 闸门），
     不给 done 置位 —— 恢复播放时要能被下面的时间轴逻辑重新接管。 */
  if(S._read && c.page===S._readPage){
    if(c._rd!==1){
      const col=(c.fx&&c.fx.col)||'#1D2027';
      c.el.style.opacity='1'; c.el.style.transform=''; c.el.style.clipPath='';
      c.el.style.filter=''; c.el.style.color=col; c.el.style.textShadow='';
      c._op='1'; c._tr=''; c._cp=''; c._fl=''; c._col=col; c._rd=1;
    }
    return;
  }
  if(c._rd===1){ c._rd=0; c.done=false; c.hidden=false; c._op=null; }
  const { t0, dur, fx, intensity = 1 } = cue ?? c;
  if(T < t0){
    /* 未演到的字：留一点"印上去的底字"，纸才不是空白板。
       翻页时新页的底字会临时提亮（见 paint），否则一张纯白纸贴到镜头前就是"卡了"。 */
    const g=S.pages[c.page].ghost||GHOST;
    if(!c.hidden || c._g!==g){ c.el.style.opacity=g; c.hidden=true; c._g=g; }
    return;
  }
  if(T >= t0 + dur){
    if(!c.done){
      const col=fx?.col||'#1D2027';
      c.el.style.opacity='1'; c.el.style.transform=''; c.el.style.clipPath='';
      c.el.style.filter=''; c.el.style.color=col;
      c._op='1'; c._tr=''; c._cp=''; c._fl=''; c._col=col;
      c.done=true; c.hidden=false;
    }
    return;
  }
  c.done=false; c.hidden=false;
  const p=(T-t0)/dur;
  const st=fx.at(p, c.i, c.n);
  const el=c.el;
  /* 只写"变了"的属性：一套写字动画每秒要写几千次，
     无脑全量赋值会把整页的样式重算拖垮（实测 60fps → 6fps）。 */
  const op = Math.max(OP_FLOOR, st.o!=null ? Math.min(1,st.o) : 1).toFixed(2);
  if(op!==c._op){ el.style.opacity=op; c._op=op; }
  let tr='';
  if(st.tx||st.ty) tr+=`translate3d(${((st.tx||0)*intensity).toFixed(1)}px,${((st.ty||0)*intensity).toFixed(1)}px,0)`;
  if(st.s!=null && Math.abs(st.s-1)>0.002) tr+=` scale(${Math.max(.05,lerp(1,st.s,intensity)).toFixed(3)})`;
  if(st.sy!=null && Math.abs(st.sy-1)>0.002) tr+=` scaleY(${Math.max(.05,lerp(1,st.sy,intensity)).toFixed(3)})`;
  if(st.sk) tr+=` skewX(${(st.sk*intensity).toFixed(1)}deg)`;
  if(tr!==c._tr){ el.style.transform=tr; c._tr=tr; }
  const cp = st.clip!=null ? `inset(0 ${(st.clip*100).toFixed(1)}% 0 0)` : '';
  if(cp!==c._cp){ el.style.clipPath=cp; c._cp=cp; }
  const fl = st.blur>0.02 ? `blur(${(st.blur*intensity).toFixed(1)}px)` : '';
  if(fl!==c._fl){ el.style.filter=fl; c._fl=fl; }
  if(st.color && st.color!==c._col){ el.style.color=st.color; c._col=st.color; }
}

function shakeAt(T){
  let x=0,y=0;
  for(const s of S.shks){
    const d=T-s.t; if(d<0||d>460) continue;
    const k=Math.exp(-d/120);
    x+=Math.sin(d/19)*s.amp*k; y+=Math.cos(d/15)*s.amp*0.75*k;
  }
  return [x,y];
}

function frame(now){
  const dt = S.last? Math.min(64, now-S.last) : 16;
  S.last=now;
  /* 阅读器是独立覆盖层：开着就别再算舞台（省 GPU，也免得后台还在跑时间轴） */
  if(S.readerOpen){ requestAnimationFrame(frame); return; }
  /* 帧率采样：排查卡顿用（按 P 显示） */
  S.fpsN=(S.fpsN||0)+1;
  if(!S.fpsT) S.fpsT=now;
  if(now-S.fpsT>600){ S.fps=Math.round(S.fpsN*1000/(now-S.fpsT)); S.fpsN=0; S.fpsT=now;
    if($('#fps').style.display==='block') $('#fps').textContent=S.fps+' fps · T='+Math.round(S.T)+'ms';
  }
  if(S.playing){
    S.T += dt*S.speed;
    /* 单幕试演：到这一幕的尾帧就停住，让人看清这一条的效果，不往下演。 */
    if(S.auditionEnd && S.T>=S.auditionEnd){
      S.T=S.auditionEnd; S.auditionEnd=0; S.audition=0; setPlaying(false);
      /* 试演结束保留锁页与"只有本幕动过"的落定态，供用户接着读/翻页；
         但 auditionScene 标记要清：下一帧起全场按 T 重画，不能再冻结别的字。 */
      S.auditionScene=null;                  /* 保留锁页：纸停在本幕供继续读，后面由 calm 阅读位接管 */
    }
    else if(S.T>=S.total){ S.T=S.total; setPlaying(false); }
  }
  paint();
  auTick();
  requestAnimationFrame(frame);
}

function paint(){
  const T=S.T;
  const act=pageAt(T);
  if(S.playing && !S.readerOpen && !S.audition){
    animatePageArrival(S.pages[act]?.el, S.actPage, act);
  }
  S.actPage=act;
  publishReadingSheet();
  updateStagePager();

  /* 相机（含鼠标微视差） */
  const cam=cameraAt(T);
  const finB=S.beats.find(b=>b.type==='finale');

  /* ---- 停下即"可读" ----------------------------------------------------
     演出是给人看的，停下来是给人读的，这两件事的姿态不该一样：
     一停，相机就在 ~0.9s 内摆正到当前页的正面（rot = -页序*STEP、tilt 0、不推不摇），
     鼠标视差、呼吸运镜、震屏、速度线一起退场。这样"暂停帧"本身就是一张能读的纸，
     不必为了看清一句话先按 F 进阅读器（F 依然在，用来滚动读全部页）。

     单幕试演（S.audition）也在阅读位：点剧本某行只是看这一条的字怎么动，
     不是让整摞纸从阅读位弹回演出态、再撞上翻页穿越段 —— 那会把纸甩得满屏乱飞。 */
  const canCalm = (!S.playing || S.audition) && !S.readerOpen && !(finB && T>=finB.t0-260);
  S.calm = clamp((S.calm||0) + (canCalm? 0.12 : -0.09), 0, 1);
  /* 调试用：抓"演出态"截图时要把暂停自动收干净的逻辑按住，否则抓到的永远是阅读位 */
  if(S.hold===0 || S.hold===1) S.calm = S.hold;
  const cl = S.calm;
  /* 停下来的机位不再"完全正对"：留 2.6° 俯仰、2.4° 偏航。
     正对镜头的一张纸永远是平的 —— 一点点角度才有"这是一叠纸、不是一张图"的实感；
     角度压在 3° 以内，正文的透视变形肉眼看不出来，不影响读。 */
  /* 停下来读时相机摆正。
     偏航（rotateY）不要留：它会把整摞纸横向甩出去上百像素，
     纸就不在可用区的中间了。立体感靠俯仰给 —— 俯仰只压扁一点，
     不挪位置。 */
  const cRot  = lerp(cam.rot,  0, cl);
  const cTilt = lerp(cam.tilt, 3.2, cl);
  const cY    = lerp(cam.y,    0, cl);
  const cZ    = lerp(cam.z,    0, cl);
  const cSpot = cam.spot*(1-cl);

  S.mx = lerp(S.mx, S.mouse.x*(0.34 + 0.66*(1-cl)), .06);
  S.my = lerp(S.my, S.mouse.y*(0.34 + 0.66*(1-cl)), .06);
  const px = (cSpot*3.2 + 0.9)*S.mx, py = (cSpot*2.2 + 0.7)*S.my;
  const [skx, sky] = shakeAt(T);
  const sx=skx*(1-cl), sy=sky*(1-cl);
  const world=$('#world');
  /* 相机：先把整摞纸沿视线推到 z=0（-R），再绕相机原点俯仰/偏航，最后才是推拉。
     顺序写反会让"绕世界原点旋转"把远处的纸甩出画面 —— 这是刚性几何，不是感觉问题。
     推镜头 = 以纸内某个锚点为中心做 scale3d（只缩 x/y，不能缩 z，否则透视会翻）。 */
  const zi = zoomAt(T);
  /* 呼吸运镜：阅读态相机不能"钉死"，否则三十秒不动的画面会睡着。
     极慢的推拉（±1.2%）+ 横向漂移（±7px）+ 偏航（±0.5°），肉眼几乎说不出，但画面是活的。
     暂停后这些全部归零 —— 静止的画面要稳，不能一边读一边漂。 */
  const br  = 1 + 0.012*Math.sin(T/2600)*(1-cl);
  const drX = Math.sin(T/3900)*7*(1-cl);
  const drR = Math.sin(T/5200)*0.5*(1-cl);
  const zs  = lerp(zi.s, 1, cl), zax = lerp(zi.ax, 0, cl), zay = lerp(zi.ay, 0, cl);
  /* 变换顺序（从右往左应用）：整摞纸绕轴转 → 沿视线退到 z=0 → 相机俯仰 →
     以锚点为中心推近 → 相机平移。顺序错一步就是"纸被甩出画面"。 */
  world.style.transform =
    `translate3d(${(px+sx+drX).toFixed(2)}px,${(cY+py+sy).toFixed(2)}px,${cZ.toFixed(1)}px) `+
    `scale3d(${(zs*br).toFixed(4)},${(zs*br).toFixed(4)},1) `+
    `translate3d(${(-zax).toFixed(1)}px,${(-zay).toFixed(1)}px,0) `+
    `rotateX(${(cTilt - cSpot*S.my*1.1).toFixed(3)}deg) `+
    `translateZ(${(-S.R).toFixed(1)}px) `+
    `rotateY(${(cRot + cSpot*S.mx*2.2 + drR).toFixed(3)}deg)`;

  /* 每页姿态 */
  const wide = !!finB && T>=finB.t0;
  /* 收场合拢：六页从圆周上收回成一摞。g=1 时全部 rotateY(0) 并按序前后叠起来。
     这是"演出 → 归档"的唯一一次形体变化，所以只在最后用一次。 */
  let g=0;
  if(wide) g=easeInOutCubic(clamp((T-finB.t0)/finB.dur,0,1));
  /* 折角只属于"正在被翻走的那一页"，每帧找一次就够 */
  const turnB=S.beats.find(b=>b.type==='turn' && T>=b.t0 && T<b.t0+b.dur);
  /* 阅读位 = 纸叠位：当前页正对镜头，前后两页各错开一点压在下面。
     原来的规矩是"停读时只留一张"，屏幕上是干净了，可也就彻底不像一叠纸了；
     现在留相邻两页露一道边，厚度与纵深在静止时也成立。 */
  const stack = cl>0.55 && !wide;
  S._read = cl>0.5 && !S.audition;
  S._readPage = act;
  S.pages.forEach((p,i)=>{
    /* 穿越的那一段只让"被翻走"的那一页留在画面上：新页这时还是空白纸，
       贴到镜头前会变成一整块白墙 —— 观众读到的是"卡了"，不是"快"。 */
    const tq = turnB? (T-turnB.t0)/turnB.dur : -1;
    const inSurge = tq>=0 && act===turnB.from;
    /* 停下来读的时候留当前页 + 前后各一页 */
    const near = stack ? (Math.abs(i-act)<=1)
               : (inSurge ? (i===turnB.from)
               : ((i===act) || (Math.abs(i-act)<=1 && zs<1.15) || wide));
    p.el.style.visibility = near ? 'visible':'hidden';
    const lift = (i===act && cSpot>.3) ? 26*(1-cl) : 0;
    const z = S.R + lift;
    if(g>0.0008){
      /* 最后一页在最前（off=0），其余往后垫 6.5px 并错开一点 —— 侧看才真的像"一摞"，
         垫 1.9px 时在这个机位下完全看不出厚度，六页摊成一张。 */
      const off=S.pages.length-1-i;
      p.el.style.transform =
        `translate3d(${(off*-2.2*g).toFixed(2)}px,${(off*-1.6*g).toFixed(2)}px,${(off*6.5*g).toFixed(2)}px) `+
        `rotateY(${((i-act)*STEP*(1-g)).toFixed(2)}deg) translateZ(${z}px)`;
      p._z=null; p._pose=null;
    } else {
      /* 圆周位（演出中）→ 纸叠位（停下来读）之间按 cl 连续插值，
         不切成两套姿态 —— 硬切会在"暂停"那一帧看到纸突然跳一下。 */
      const d = i-act;
      const rot = d*STEP*(1-cl) + (d ? -2.4*d*cl : 0);
      const ox = d ? d*12*cl : 0;
      const oy = d ? Math.abs(d)*9*cl : 0;
      const oz = i===act ? 0 : -34*cl;
      if(p._rot!==rot || p._z!==z+oz || p._ox!==ox){
        p._rot=rot; p._z=z+oz; p._ox=ox;
        p.el.style.transform =
          `translate3d(${ox.toFixed(1)}px,${oy.toFixed(1)}px,0) `+
          `rotateY(${rot.toFixed(2)}deg) translateZ(${(z+oz).toFixed(1)}px)`;
      }
    }
    if(!near) return;
    /* 收场时六页都是"主角"，不该按阅读态的规矩把非当前页压到 0.6；
       纸叠里的邻页只压到 0.3 —— 压到 0.6 就成了一块黑板，看不出是纸。 */
    const dimBase = (i===(wide && g>.8 ? 0 : act))? 0 : (wide? 0.26 : (stack? 0.26 : 0.30));
    p.dim.style.opacity = dimBase.toFixed(3);
    /* 纸边厚度层也跟着压暗（见 .pg::before），只在变化时才写 */
    if(p._dm===undefined || Math.abs(p._dm-dimBase)>0.004){
      p._dm=dimBase; p.el.style.setProperty('--dim', dimBase.toFixed(3));
    }
    const dof = (i!==act) && cSpot>0.55 && !wide;   // 翻页时不加模糊：边转边模糊，既费又假
    if(p._dof!==dof){ p._dof=dof; p.el.classList.toggle('dof', dof); }
    /* 掠光只在翻页时、只给相邻页（暂停时撤掉，纸面上不留一道莫名的光） */
    if(p.glare){
      const gl = (1-cSpot) * (i===act?0.46:0.34) * (1-cl);
      p.glare.style.opacity = gl.toFixed(3);
      if(gl>0.02 && (S.last%2<17)) p.glare.style.backgroundPosition = `${(120 - ((T/6)%220)).toFixed(0)}% 0`;
    }
    /* 折角：翻页时右下角掀起一角 —— 纸的厚度只在这 300ms 里露一次 */
    if(p.corner){
      let cq=0;
      /* 用 ^0.55 让折角"一翻就起来"，不是慢慢长出来 —— 折角是动作的起手，不是动画装饰 */
      if(turnB && turnB.from===i) cq=Math.sin(Math.PI*Math.pow(clamp(((T-turnB.t0)/turnB.dur-0.02)/0.9,0,1),0.55));
      cq*=(1-cl);
      const cp=Math.round(118*cq);
      if(p._cn!==cp){
        p._cn=cp;
        if(cp>0){
          p.corner.style.width=cp+'px'; p.corner.style.height=cp+'px';
          p.corner.style.opacity=(0.95*Math.min(1,cq*1.7)).toFixed(2);
        } else p.corner.style.opacity='0';
      }
    }
    /* 墨滴开场：首页从墨里浮出来（只在前 0.9s，且只虚这一张纸）。
       但静止读的时候必须把模糊撤掉 ——
       一张停在 T=0 的纸正好落在模糊最重的那一帧（5.5px），
       纸被糊成一片、看着像根本没画出来。
       模糊随"停下来读"（cl→1）淡出，停下就是一张清楚的纸。 */
    if(i===0 && T<920){
      const bl=(1-clamp(T/920,0,1))*5.5*clamp(1-cl/0.55,0,1);
      p.sheet.style.filter = bl>0.05 ? `blur(${bl.toFixed(1)}px)` : '';
      p._bl=true;
    } else if(p._bl){ p._bl=false; p.sheet.style.filter=''; }

    /* 字：新页翻进来时把底字提到 0.24 —— 空白纸贴到镜头前，观众只会觉得"卡了" */
    p.ghost = (turnB && turnB.to===i)? 0.34 : (i===act ? GHOST : GHOST_OFF);
    let head=null;
    for(const c of p.chars){
      applyChar(c,T);
      /* 正在起笔的那个字：落笔头的光斑跟着它（只算当前页，别的页不用管） */
      if(i===act && T>=c.t0 && T<c.t0+c.dur && (!head || c.t0>head.t0)) head=c;
    }
    if(i===act) p.head=head;
  });

  /* 阅读态：主页面整页落定。不加这一条，暂停在"写了一半"的时刻，后半张纸只剩
     一层底字，用户想读就读不了 —— 预览可以逐字写，读的时候必须是一张完整的纸。

     但单幕试演是例外：它也在阅读位（calm=1，纸不翻不晃），可用户点这一行就是
     要看这条字效本身。若这里照 cl>0.5 把字全落定，applyChar 会直接 return，
     字效曲线一帧都不跑 —— 表现就是"切换了效果，左侧却没反应"。
     所以试演期间用 S.audition 顶住 _read：纸仍钉在阅读位，字照常按时间轴演。 */

  /* 装饰 & 特殊桥段 */
  paintBlocks(T, act);
  paintSheen(T, act);
  paintSpecials(T, act);
  paintInkFX(T, act);       /* 依赖 paintSpecials 写出的 RO.hit */
  paintMarks(T);
  paintDecos(T);            /* 剧本点名的划线/批注/章/圈/墨/光带 */
  paintFX(T);
  ambient(cl);
  paintChrome(T, act);
}

/* 舞台灯随"读"退场：暗角、顶光、地面光池、颗粒 —— 这几样是给"演"用的照明，
   停下来读的时候它们只会压暗纸面。只写变化的值，属性能省则省。
   注意：退场不是熄灭 —— 静止的纸也要沐浴在柔光里，否则空舞台就是一片死黑。
   所以各层都留一个"氛围下限"，calm=1 时仍保有剧场的体积感。 */
function ambient(v){
  const set=(el,val)=>{ if(el._ao!==val){ el._ao=val; el.style.opacity=val; } };
  if(!S._amb){
    S._amb={vig:$('#vignette'), gr:$('#grain'), beam:$('#beam'), pool:$('#pool')};
  }
  const a=S._amb;
  set(a.vig,  (1-0.72*v).toFixed(3));       // 暗角稍收但不撤：暗角是"舞台"的轮廓
  set(a.gr,   (0.05*(1-0.5*v)).toFixed(4)); // 颗粒也留一点
  set(a.beam, (0.5-0.22*v).toFixed(3));     // 光束下限 0.28：静止也有一束光
  set(a.pool, (0.85-0.45*v).toFixed(3));    // 地面光池下限 0.40：纸下始终有光池托着
}

function paintBlocks(T, act){
  for(const b of S.blocks){
    if(b.page!==act) continue;
    const p = clamp((T-b.t0)/b.dur, 0, 1);

    /* 标题金线 */
    if(b.rule){
      const on = p>0.55;
      b.rule.style.opacity = on? '1':'0';
      if(on){
        const q=(p-0.55)/0.45;
        b.rule.style.width = (b.box.x1-b.box.x0)*easeOutCubic(q)+'px';
      }
    }
    /* 章节竖标 */
    if(b.vbar){
      const on = p>0.18;
      b.vbar.style.opacity = on? '1':'0';
      if(on){
        const q=(p-0.18)/0.82;
        b.vbar.style.height = (b.box.y1-b.box.y0+6)*easeOutCubic(q)+'px';
      }
    }
    /* 标题立体：字写完之后用多层实心投影把它"挤"出纸面。
       不用 rotateX —— 印刷体的标题一歪就成了海报字，纸的规矩不能破。 */
    if(b.k==='title'){
      const on = p>0.42;
      if(b._x3!==on){
        b._x3=on;
        b.cw.forEach(c=>c.seg.classList.toggle('x3', on));
      }
    }
    /* 章节标题：把首行的屏幕投影量一次（此时相机已停在阅读位，之后不会变），
       供出界金线定位。字符有自己的逐字位移，所以量的是行容器 seg，不是字。 */
    if(b.k==='h2' && !b._scr && p>0.02 && b.cw[0]){
      const r=b.cw[0].seg.getBoundingClientRect();
      if(r.width>1) b._scr={x:r.left+r.width, y:r.top+r.height*0.52};
    }
    /* 阅读焦点：几何只在进入本段时写一次，之后不再动（每帧改尺寸 = 每帧重做一次 blur） */
    if(p>0 && p<1.02 && b._focus !== true){
      b._focus = true;
      const page=S.pages[b.page];
      page.focus.style.opacity = (b.k==='body'||b.k==='item') ? '.5' : '.8';
      page.focus.style.left=(b.box.x0-70)+'px';
      page.focus.style.top=(b.box.y0-40)+'px';
      page.focus.style.width=(b.box.x1-b.box.x0+150)+'px';
      page.focus.style.height=(b.box.y1-b.box.y0+90)+'px';
    }
  }
}

/* 掠光：每个段落起手 820ms 内划过一次。必须"按页取唯一当前段"，
   否则同页其它段落会把光带的透明度反复清零（这个坑踩过）。 */
function paintSheen(T, act){
  const page=S.pages[act];
  if(!page || !page.sheen) return;
  /* 暂停即撤：一道正在扫的暗影停在纸中央，看起来像污渍 */
  if((S.calm||0)>0.45){
    if(page._sheenOp!=='0'){ page.sheen.style.opacity='0'; page._sheenOp='0'; }
    return;
  }
  const b=page.blocks.find(x=>T>=x.t0 && T<x.t0+820);
  if(b){
    const q=(T-b.t0)/820, e=easeOutCubic(q);
    page.sheen.style.opacity=(Math.sin(Math.PI*q)*0.95).toFixed(3);
    page.sheen.style.transform=`translateX(${(-118+236*e).toFixed(1)}%) skewX(-8deg)`;
    page._sheenOp='x';
  } else if(page._sheenOp!=='0'){
    page.sheen.style.opacity='0'; page._sheenOp='0';
  }
}

/* P0-3 晕染爆发：盖章（朱）/数据点亮（金/玉）时，一团墨在目标位置炸开又收拢。
   借鉴对方 fit-content 收拢的做法：宽块自动按内容宽度居中，不沿整行漫延。
   硬约束：S.calm>0.5 时不生成、立即清除 —— 停下可读不能被爆发挡住。 */
function paintInkFX(T, act){
  const calm=(S.calm||0)>0.5;
  S.pages.forEach((p,i)=>{
    if(!p.ifx) return;
    if(calm){ if(p._ifx){ p.ifx.classList.remove('on'); p._ifx=null; } return; }
    let beat=null, theme='', x=0, y=0, w=0;
    /* 盖章：朱色，章的位置 */
    const sl=S.beats.find(b=>b.type==='seal' && b.page===i && T>=b.t0+b.dur*0.46 && T<b.t0+b.dur*0.46+260);
    if(sl){
      beat=sl; theme='red'; w=S.W*0.26;
      const e=p.seal;
      x = e? (parseFloat(e.style.left)||S.W*0.72) : S.W*0.72;
      y = e? (parseFloat(e.style.top)||S.H*0.72) : S.H*0.72;
    }
    /* 数据点亮：金色，最近被点亮的数字 */
    if(!beat){
      const sc=S.beats.find(b=>b.type==='scan' && b.page===i && T>=b.t0 && T<b.t0+b.dur*0.5);
      if(sc && RO.hit){
        const c=RO.hit;
        /* 每个数字只炸一次：用 char 上的标记，seek/resetAll 会清 */
        if(!c._ifxDone){
          c._ifxDone=true;
          beat=sc;
          /* 审计画像下检测通过用玉色，其余金色 */
          theme=(S.persona==='audit' && c.el.classList.contains('num'))? 'jade':'gold';
          w=S.W*0.16;
          x=c.x+c.w*0.5; y=c.y+c.h*0.5;
        }
      }
    }
    if(!beat) return;
    const key=beat.t0+'/'+theme+'/'+Math.round(x);
    if(p._ifx===key) return;         /* 同一拍只起一次 */
    p._ifx=key;
    const el=p.ifx;
    el.className='ifx '+theme;
    el.style.setProperty('--w', Math.round(w)+'px');
    el.style.left=x+'px'; el.style.top=y+'px';
    /* 6 微滴各朝一个方向飞：固定角度（不用 Math.random），seek 回同一帧画面一致 */
    const ang=[-150,-95,-40,20,75,130];
    el.querySelectorAll('.drop').forEach((d,k)=>{
      const a=ang[k]*Math.PI/180, r=w*(0.9+0.35*(k%3));
      d.style.setProperty('--dx', Math.round(Math.cos(a)*r)+'px');
      d.style.setProperty('--dy', Math.round(Math.sin(a)*r*0.6)+'px');
      d.style.animationDelay=(k%3)*40+'ms';
    });
    void el.offsetWidth;             /* 重启动画 */
    el.classList.add('on');
  });
}

function paintSpecials(T, act){
  /* 暂停即"收工"：扫描线、光标、墨晕、钢笔全部退场 —— 它们只在"演"的时候有意义。
     留下来的只有已经写下的字、划下的朱批、盖上的章（那些是文档内容，不是特效）。 */
  const calm=(S.calm||0)>0.5;

  /* 扫描检阅 */
  const sc= calm? null : S.beats.find(b=>b.type==='scan' && T>=b.t0 && T<b.t0+b.dur);
  S.pages.forEach((p,i)=>{
    if(!p.scan) return;
    if(sc && sc.page===i){
      const q=(T-sc.t0)/sc.dur;
      p.scan.style.opacity='1';
      p.scan.style.top=(q*S.H)+'px';
      const yLimit=q*S.H;
      /* 顺手记下"扫描线正在压着的那个数字"，给读数浮出用 */
      let hit=null, hd=1e9;
      for(const c of p.chars){
        if(!c.el.classList.contains('num') || c.y+2 > yLimit) continue;
        if(!c.lit){ c.lit=true; c.el.classList.add('hl'); }
        const d=Math.abs(c.y+2-yLimit);
        if(d<hd){ hd=d; hit=c; }
      }
      if(hit && hd < S.H*0.10) RO.hit=hit;
    } else {
      p.scan.style.opacity= calm? '0' : (sc? '0.25':'0');
    }
  });
  /* 读数比扫描线多留 520ms 的余量，扫完才淡出 */
  paintReadout(T, calm? null : S.beats.find(b=>b.type==='scan' && T>=b.t0 && T<b.t0+b.dur+520));

  /* 印章 */
  const sl=S.beats.find(b=>b.type==='seal');
  if(sl && S.pages[sl.page].seal){
    const p=(T-sl.t0)/sl.dur;
    const seal=S.pages[sl.page].seal, ring=S.pages[sl.page].ring;
    if(calm && T>=sl.t0-30){
      /* 停在落章那一瞬：直接把章按到位，别让它悬在半空 */
      seal.style.opacity='1';
      seal.style.transform='translate(-50%,-50%) rotate(-9deg)';
      if(ring) ring.style.opacity='0';
    } else if(T>=sl.t0-30){
      const drop=clamp(p/0.56,0,1);
      const e=easeInCubic(drop);
      const y=lerp(-S.H*0.10, 0, e);
      const s=lerp(1.6, 1, e);
      const rot=lerp(-24,-9,drop);
      const op=clamp(p*9,0,1);
      seal.style.opacity=op.toFixed(3);
      seal.style.transform=`translate(-50%,-50%) translateY(${y.toFixed(1)}px) scale(${s.toFixed(3)}) rotate(${rot.toFixed(2)}deg)`;
      if(p>=0.5 && p<1){
        const r=(p-0.5)/0.5;
        ring.style.opacity=((1-r)*0.55).toFixed(3);
        ring.style.transform=`translate(-50%,-50%) scale(${(0.5+r*1.5).toFixed(3)})`;
      } else if(p>=1){ ring.style.opacity='0'; }
    }
  }

  /* 钢笔 */
  const sg=S.beats.find(b=>b.type==='block' && b.block && b.block.k==='sign');
  if(sg && S.pages[sg.page].pen){
    const pen=S.pages[sg.page].pen;
    const b=sg.block;
    const p=clamp((T-sg.t0)/sg.dur,0,1);
    if(!calm && T>=sg.t0-60 && p<1){
      const idx=clamp(Math.floor(p*b.cw.length), 0, b.cw.length-1);
      const c=b.cw[idx], nx=b.cw[Math.min(idx+1,b.cw.length-1)];
      const local=(p*b.cw.length)%1;
      const x=lerp(c.x+c.w*0.25, c.x+c.w*0.95, local);
      const y=lerp(c.y+c.h*0.78, nx.y+nx.h*0.78, local)*1;
      pen.style.opacity='1';
      pen.style.transform=`translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${(Math.sin(p*38)*1.6).toFixed(2)}deg)`;
    } else if(calm || T>=sg.t0+sg.dur){
      pen.style.opacity='0';
    }
  }

  /* 落笔头的墨晕：跟上"正在起笔的那个字"。
     标题类不给墨晕 —— 标题用的是"光"，不是"墨"；两个都上，字尾会糊成一团脏点。 */
  const ap=S.pages[act];
  if(ap && ap.spark){
    const h=ap.head;
    const typ = h && (h.kind==='title'||h.kind==='docno'||h.kind==='redhead'||h.kind==='h2');
    if(h && !typ && !calm){
      const jx=Math.sin(T/37)*1.7, jy=Math.cos(T/43)*1.7;
      ap.spark.style.opacity='1';
      ap.spark.style.transform=
        `translate3d(${(h.x+h.w*0.62+jx).toFixed(1)}px,${(h.y+h.h*0.5+jy).toFixed(1)}px,0) `+
        `scale(${(0.82+0.3*Math.sin(T/85)).toFixed(3)})`;
      ap._sp='1';
    } else if(ap._sp!=='0'){ ap._sp='0'; ap.spark.style.opacity='0'; }
  }

  /* 打字机光标：只给标题/文号/红头用。正文配光标会让整片像在打字机里看文件 */
  if(ap && ap.caret){
    const h=ap.head;
    const on = h && (h.kind==='title'||h.kind==='docno'||h.kind==='redhead') && !calm;
    if(on){
      const blink = Math.sin(T/135)>-0.32 ? 1 : 0.14;
      ap.caret.style.opacity=(0.92*blink).toFixed(2);
      ap.caret.style.left=(h.x+h.w*1.02).toFixed(1)+'px';
      ap.caret.style.top=(h.y-h.h*0.05).toFixed(1)+'px';
      ap.caret.style.height=(h.h*1.12).toFixed(1)+'px';
      ap._ct='1';
    } else if(ap._ct!=='0'){ ap._ct='0'; ap.caret.style.opacity='0'; }
  }

  /* 湿墨反光：不再往纸上打一道白光 —— 白光照在白纸上是看不见的。
     真正看得见的"反光"是墨自己的反光：落款刚写完，一道湿痕自左向右扫过，
     字被扫到的地方墨色亮一下暖金再回落。只给落款，正文不给：全文都反光就成了滤镜。 */
  if(sg && sg.block){
    /* 必须等这一行写完（t0+dur）再扫：不然高光会追在笔尖前面，跑到还没写出来的字上 */
    const b=sg.block, gp=(T-(sg.t0+sg.dur+70))/900;
    if(gp>0 && gp<1){
      const x0=b.box.x0-46, x1=b.box.x1+46;
      const front=x0+(x1-x0)*easeInOutCubic(gp);
      for(const c of b.cw){
        const k=Math.exp(-Math.pow((c.x+c.w*0.5-front)/34,2));
        if(k<0.02) continue;
        const m=Math.min(0.62,k*1.05);        /* 封顶 0.62：越过就成"换色"，不是反光 */
        c.el.style.color=`rgb(${Math.round(17+(206-17)*m)},${Math.round(19+(166-19)*m)},${Math.round(25+(92-25)*m)})`;
        c.el.style.textShadow=`0 0 ${(5*m).toFixed(1)}px rgba(214,176,104,${(0.5*m).toFixed(2)})`;
        c._gl=true;
      }
      b._gl=true;
    } else if(b._gl){
      b._gl=false;
      b.cw.forEach(c=>{ if(c._gl){ c._gl=false; c.el.style.color=c._col||''; c.el.style.textShadow=''; } });
    }
  }
}

/* =========================================================================
   7.4 读数浮出：扫描线压到哪个数字，画面右缘就把这个数放大浮出一次
   数字属于"被读到的证据"，放大它比给整段加高亮更像"在读文件"。
   ========================================================================= */
const RO={el:null, txt:'', t:-1, hit:null};
function numToken(c){
  let a=c.el, b=c.el;
  const isNum=n=>n && n.classList && n.classList.contains('num');
  while(isNum(a.previousSibling)) a=a.previousSibling;
  while(isNum(b.nextSibling)) b=b.nextSibling;
  let t='', n=a, guard=0;
  while(n && guard++<24){ t+=n.textContent; if(n===b) break; n=n.nextSibling; }
  return t;
}
function paintReadout(T, sc){
  if(!RO.el) RO.el=$('#digit');
  const ro=RO.hit;
  if(sc && ro && T >= sc.t0 && T < sc.t0+sc.dur+520){
    const txt=numToken(ro);
    /* 扫描线走得比眼睛快（950ms 扫一页，一个数只停留十几毫秒）。
       所以读数最多 300ms 换一次，否则一串数字闪成噪点，"读数"就没有意义了。 */
    const canSwap = (RO.txt==='' || (T-RO.t)>=300);
    if(canSwap && txt.length>=2 && txt!==RO.txt){
      RO.txt=txt; RO.t=T;
      RO.el.textContent=txt;
      const r=ro.el.getBoundingClientRect();
      /* 读数要落在"纸外的暗处"，压在纸上会和正文、印章打架。
         所以取"数字右缘"和"纸右缘"里更靠外的那个位置。 */
      const pgEl=S.pages[S.actPage] && S.pages[S.actPage].el;
      const pr=pgEl? pgEl.getBoundingClientRect() : {right:r.right};
      RO.el.style.left=Math.min(innerWidth-170, Math.max(r.right+34, pr.right+26)).toFixed(1)+'px';
      RO.el.style.top=Math.max(96, Math.min(innerHeight-190, r.top-20)).toFixed(1)+'px';
    }
    const life = T < sc.t0+sc.dur ? 1 : clamp((sc.t0+sc.dur+520-T)/520,0,1);
    const k=clamp((T-(RO.t<0?T:RO.t))/240,0,1);
    RO.el.style.opacity=(0.95*life*(0.3+0.7*easeOutCubic(k))).toFixed(2);
    RO.el.style.transform=`scale(${(1.40-0.40*easeOutCubic(k)).toFixed(3)})`;
    /* 年份是唯一值得"落到尺上"的数字：其余数字浮出来就够，落到刻度上要有个理由 */
    const yr=/^(19|20)\d{2}$/.exec(RO.txt);
    paintGauge(!!yr, yr? +yr[0] : 0, parseFloat(RO.el.style.top)||0);
    const pg=S.pages[S.actPage];
    paintKw(true, pg && pg.markLabel);
  } else {
    if(RO.txt!==''){ RO.txt=''; RO.t=-1; RO.el.style.opacity='0'; RO.el.textContent=''; }
    paintGauge(false);
    paintKw(false);
  }
}

/* =========================================================================
   7.45 朱批：划线是一次性"写"出来的，批注在划完那一刻落笔
   ========================================================================= */
function paintMarks(T){
  for(const p of S.pages){
    if(!p.markBlock || !p.markPath) continue;
    const m=S.beats.find(b=>b.type==='mark' && b.page===p.index);
    if(!m) continue;
    const q=clamp((T-m.t0)/m.dur,0,1);
    const draw=easeOutCubic(clamp(q/0.6,0,1));
    const off=(1-draw).toFixed(3);
    if(p._mko!==off){ p.markPath.style.strokeDashoffset=off; p._mko=off; }
    const qt=clamp((q-0.52)/0.48,0,1);
    const op=(qt<=0? 0 : 0.95*Math.min(1,qt*1.7)).toFixed(2);
    if(p._mct!==op){
      p._mct=op;
      p.markText.style.opacity=op;
      p.markText.style.transform=`translateY(${((1-qt)*9).toFixed(1)}px)`;
    }

    /* 小私章：等批注落定才盖 —— 顺序是"划线 → 批字 → 盖章"，颠倒了就成了预告 */
    if(p.mseal){
      const qm=clamp((q-0.74)/0.26,0,1);
      if(qm>0){
        const e=easeOutBack(qm);
        p.mseal.style.opacity=(0.92*clamp(qm*2.4,0,1)).toFixed(2);
        p.mseal.style.transform=`translate(-50%,-50%) scale(${(1.6-0.6*e).toFixed(3)}) rotate(${(-14+4*e).toFixed(1)}deg)`;
        p._ms='1';
      } else if(p._ms!=='0'){ p._ms='0'; p.mseal.style.opacity='0'; }
    }
  }
}

/* =========================================================================
   7.5 全屏冲击层
   镜头级别的动静才配用这一层：开场亮起、翻页加速、重物落定、收场提亮。
   段落级的小动作一律不许惊动它，否则整片会变成"一直在闪"。
   ========================================================================= */
const FXEL={};
function setFX(el, prop, val){
  const k='_fx_'+prop;
  if(el[k]!==val){ el[k]=val; el.style[prop]=val; }
}
function paintFX(T){
  if(!FXEL.rush){ FXEL.rush=$('#rush'); FXEL.flash=$('#flash'); FXEL.shock=$('#shock'); }
  let rushO=0, flashO=0;

  /* 开场：黑场里先亮一记暖光，纸才像"被光照见"而不是"被推出来" */
  flashO = 0.55*clamp(1 - T/560, 0, 1);

  /* 翻页：速度线拉起来 + 中点一记轻白闪（只到 0.2，闪白了就廉价） */
  const tu=S.beats.find(b=>b.type==='turn' && T>=b.t0 && T<b.t0+b.dur);
  if(tu){
    const q=(T-tu.t0)/tu.dur;
    const bell=Math.sin(Math.PI*clamp((q-0.16)/0.66,0,1));
    rushO=0.62*bell;
    flashO=Math.max(flashO, 0.30*Math.pow(bell,2.4));
    /* 条纹整体外扩，才像"往外冲"，不是原地闪 */
    FXEL.rush.style.transform=`scale(${(0.88+q*0.55).toFixed(3)})`;
  }

  /* 收场：缓慢提亮，像灯被调上去 */
  const fin=S.beats.find(b=>b.type==='finale');
  if(fin && T>=fin.t0){
    const q=clamp((T-fin.t0)/fin.dur,0,1);
    flashO=Math.max(flashO, 0.15*Math.sin(Math.PI*Math.min(1,q*1.15)));
  }

  /* 冲击环：红头压印、钤印落定的"那一下" */
  let ringO=0, ringS=0;
  for(const s of S.shks){
    const d=T-s.t;
    if(d<0 || d>760) continue;
    const q=d/760;
    ringO=Math.max(ringO, (1-q)*(1-q)*0.85);
    ringS=Math.max(ringS, 0.86+q*2.9);
  }

  /* 暂停后镜头级的动作一律收掉：半条速度线、半个冲击环留在静止画面上最难看 */
  const cl=S.calm||0;
  rushO*=(1-cl); flashO*=(1-cl); ringO*=(1-cl);

  setFX(FXEL.rush,'opacity',rushO.toFixed(3));
  setFX(FXEL.flash,'opacity',flashO.toFixed(3));
  if(ringO>0.003){
    setFX(FXEL.shock,'opacity',ringO.toFixed(3));
    FXEL.shock.style.transform=`scale(${ringS.toFixed(3)})`;
  } else {
    setFX(FXEL.shock,'opacity','0');
  }

  paintChap(T);
}

/* 章节金线：从标题右端射到画面右缘，同时右侧浮出一个空心章序 */
function paintChap(T){
  if(!FXEL.chap){ FXEL.chap=$('#chap'); FXEL.chapLn=$('#chapLine'); FXEL.chapNo=$('#chapNo'); }
  const c=S.beats.find(b=>b.type==='chap' && T>=b.t0 && T<b.t0+b.dur);
  /* 停下来读的时候它必须走：这条线是从标题右端射到画面右缘的，压在纸上时
     看不见（金线落在米白纸上），但落在纸外的暗场里就是一缕莫名悬着的金光。 */
  if(!c || !c.block._scr || (S.calm||0)>0.5){
    if(FXEL.chap._on){ FXEL.chap._on=false; FXEL.chap.style.opacity='0'; }
    return;
  }
  const s=c.block._scr;
  const q=(T-c.t0)/c.dur;
  const grow=easeOutCubic(clamp(q/0.3,0,1));
  const fade=1-clamp((q-0.76)/0.24,0,1);
  if(!FXEL.chap._on){ FXEL.chap._on=true; FXEL.chap.style.opacity='1'; }
  FXEL.chap.style.opacity=fade.toFixed(3);
  FXEL.chapLn.style.left=s.x+'px';
  FXEL.chapLn.style.top=s.y+'px';
  FXEL.chapLn.style.width=(Math.max(0, innerWidth-s.x-20)*grow).toFixed(1)+'px';
  FXEL.chapNo.style.top=s.y+'px';
  FXEL.chapNo.style.opacity=(clamp((q-0.16)/0.24,0,1)*fade).toFixed(3);
  const no=c.block.no;
  if(FXEL.chapNo.textContent!==no) FXEL.chapNo.textContent=no;
}

/* =========================================================================
   7.6 声音：全部用 WebAudio 现场合成，不加载任何音频素材
   浏览器禁止无交互出声，所以默认静音，点右上"声音"才建 AudioContext。
   声音都很轻（master 0.22），它只负责把"动作"钉在时间轴上，不是配乐。
   ========================================================================= */
const AU={ctx:null,on:false,master:null,noise:null,paper:null,lastTick:0,lastT:0,lastHead:null};

function auBoot(){
  if(AU.ctx) return true;
  const C=window.AudioContext||window.webkitAudioContext;
  if(!C) return false;
  const c=new C();
  AU.ctx=c;
  AU.master=c.createGain(); AU.master.gain.value=0.22; AU.master.connect(c.destination);
  const sr=c.sampleRate, buf=c.createBuffer(1, Math.max(1,Math.floor(sr*1.2)), sr), d=buf.getChannelData(0);
  for(let i=0;i<d.length;i++) d[i]=Math.random()*2-1;
  AU.noise=buf;
  /* P0-1 纸张专用 buffer：一阶低通过的噪声，比纯白噪更像纸纤维摩擦（对方做法） */
  const pn=Math.max(1,Math.floor(sr*0.32));
  const pb=c.createBuffer(1,pn,sr), pd=pb.getChannelData(0);
  let last=0;
  for(let i=0;i<pn;i++){ const w=Math.random()*2-1; last=(last+.02*w)/1.02; pd[i]=last*3.2; }
  AU.paper=pb;
  return true;
}
/* 噪声段：带通扫频 —— 纸、风、沙、闷响都靠它 */
function auN(when,dur,f0,f1,q,gain){
  const c=AU.ctx; if(!c) return null;
  const s=c.createBufferSource(); s.buffer=AU.noise; s.loop=true;
  const f=c.createBiquadFilter(); f.type='bandpass'; f.Q.value=q;
  f.frequency.setValueAtTime(f0,when);
  if(f1!==f0) f.frequency.exponentialRampToValueAtTime(Math.max(40,f1), when+dur);
  const g=c.createGain();
  g.gain.setValueAtTime(0.0004,when);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0005,gain),when+0.008);
  g.gain.exponentialRampToValueAtTime(0.0004,when+dur);
  s.connect(f); f.connect(g); g.connect(AU.master);
  s.start(when); s.stop(when+dur+0.03);
  return s;
}
/* P0-1 纸张翻页音：1400→480Hz 带通扫频，配一阶低通噪声 buffer。
   比原来的"风声"更像真的纸在摩擦，且不抢戏。 */
function auPaper(){
  if(!AU.on||!AU.ctx||!AU.paper) return;
  const c=AU.ctx, t=c.currentTime+0.001;
  const s=c.createBufferSource(); s.buffer=AU.paper;
  const f=c.createBiquadFilter(); f.type='bandpass'; f.Q.value=2;
  f.frequency.setValueAtTime(1400,t);
  f.frequency.exponentialRampToValueAtTime(480,t+.32);
  const g=c.createGain();
  g.gain.setValueAtTime(.0004,t);
  g.gain.exponentialRampToValueAtTime(.16,t+.05);
  g.gain.exponentialRampToValueAtTime(.0004,t+.32);
  s.connect(f); f.connect(g); g.connect(AU.master);
  s.start(t); s.stop(t+.35);
}
/* 单音：低频给"分量"，高频给"提示" */
function auT(when,dur,f0,f1,gain,type){
  const c=AU.ctx; if(!c) return null;
  const o=c.createOscillator(); o.type=type||'sine';
  o.frequency.setValueAtTime(f0,when);
  if(f1!==f0) o.frequency.exponentialRampToValueAtTime(Math.max(20,f1),when+dur);
  const g=c.createGain();
  g.gain.setValueAtTime(0.0004,when);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0005,gain),when+0.012);
  g.gain.exponentialRampToValueAtTime(0.0004,when+dur);
  o.connect(g); g.connect(AU.master);
  o.start(when); o.stop(when+dur+0.03);
  return o;
}
function auCue(kind){
  if(!AU.on||!AU.ctx) return;
  const t=AU.ctx.currentTime+0.001;
  if(kind==='turn'){            /* 翻页：纸张摩擦（P0-1）+ 一阵风 + 极低的位移感 */
    auPaper(); auN(t,0.46,340,2000,1.3,0.14); auT(t,0.30,170,88,0.045,'sine');
  } else if(kind==='seal'){     /* 盖章：闷响 + 一记短促的纸压声 */
    auT(t,0.26,118,40,0.42,'sine'); auN(t,0.13,860,240,1.1,0.24);
  } else if(kind==='scan'){     /* 检阅：细而高的扫过 */
    auN(t,0.60,2300,760,6,0.07);
  } else if(kind==='chap'){     /* 章节：一声很轻的金属 */
    auT(t,0.50,900,1310,0.05,'triangle');
  } else if(kind==='redhead'){  /* 红头压印 */
    auN(t,0.30,200,58,0.9,0.22); auT(t,0.14,92,52,0.16,'sine');
  } else if(kind==='tick'){     /* 落字 */
    auN(t,0.03,3600,2800,2.4,0.05);
  } else if(kind==='pen'){      /* 红笔划线：一阵很短、很干的摩擦，不能是"音乐" */
    auN(t,0.26,1700,820,3.4,0.055); auT(t,0.09,760,430,0.028,'triangle');
  }
}
/* 每帧检查"这一刻跨过了哪些节拍"，只在连续播放时触发，seek 之后不补音 */
function auTick(){
  if(!AU.on||!AU.ctx) return;
  const cur=S.T, prev=AU.lastT;
  AU.lastT=cur;
  if(!S.playing || cur<=prev || cur-prev>260) return;
  for(const b of S.beats){
    if(b.t0>prev && b.t0<=cur){
      if(b.type==='turn') auCue('turn');
      else if(b.type==='seal') auCue('seal');
      else if(b.type==='scan') auCue('scan');
      else if(b.type==='chap') auCue('chap');
      else if(b.type==='mark') auCue('pen');
      else if(b.type==='block' && b.block && b.block.k==='redhead') auCue('redhead');
    }
  }
  const head=S.pages[S.actPage] && S.pages[S.actPage].head;
  const now=performance.now();
  if(head && head!==AU.lastHead && now-AU.lastTick>62){
    AU.lastTick=now; AU.lastHead=head; auCue('tick');
  }
}

/* =========================================================================
   8. 界面
   ========================================================================= */
let capEl=null, capKind=null, capFx=null, capWhy=null, capBar=null, capMeta=null;
function capRefs(){
  if(capEl) return;
  capEl=$('#caption'); capKind=$('#capKind'); capFx=$('#capFx');
  capWhy=$('#capWhy'); capBar=$('#capBar'); capMeta=$('#capMeta');
}

function paintChrome(T, act){
  capRefs();
  /* 页码 */
  $('#hudNo').textContent=String(act+1).padStart(2,'0');
  if(S._hud!==act){
    S._hud=act;
    [...$('#hudDots').children].forEach((d,i)=>d.classList.toggle('on', i===act));
    [...$('#ticks').children].forEach((d,i)=>d.classList.toggle('on', i===act));
  }

  /* 字幕 */
  let key='', kind='', fx='', why='', meta='';
  const turn=S.beats.find(b=>b.type==='turn' && T>=b.t0 && T<b.t0+b.dur);
  const blk=S.beats.find(b=>b.type==='block' && T>=b.t0 && T<b.t0+b.dur);
  const scn=S.beats.find(b=>b.type==='scan' && T>=b.t0 && T<b.t0+b.dur);
  const sel=S.beats.find(b=>b.type==='seal' && T>=b.t0 && T<b.t0+b.dur);
  const mkb=S.beats.find(b=>b.type==='mark' && T>=b.t0 && T<b.t0+b.dur);
  const evt=S.beats.find(b=>b.type==='scene' && T>=b.t0 && T<b.t0+b.dur);
  const fin=S.beats.find(b=>b.type==='finale' && T>=b.t0);

  if(fin){ key='fin'; kind='收场'; fx='书页合拢'; why='纸页合回一本书'; }
  else if(sel){ key='seal'; kind='钤印'; fx='公章落纸'; why='公章从高处砸下，纸面震一下，红印留在落款上'; }
  else if(mkb){ key='mk'+mkb.t0; kind='朱批'; fx='红笔划线'; why='一页读完之后红笔落下来，在关键句下划一道，页边批两个字'; meta=`批注「${mkb.label||'重点'}」`; }
  else if(scn){ key='scan'; kind='数据检阅'; fx='扫描线过纸'; why='一道扫描线自上而下，把关键数字逐一点亮'; meta=`本页关键数据 ${scn.count} 处`; }
  else if(turn){ key='turn'; kind='翻页'; fx='三页透视'; why='相机后撤并偏转，相邻两页在纵深里现身，再推入下一页'; }
  else if(evt){
    /* 这一幕来自 AI 剧本：字幕写模型给的判断，而不是文体模板 */
    const sc=evt.scene||{};
    key='s'+evt.t0; kind='AI 编排'; fx=String(sc.tag||sc.skill||'强调');
    why=String(sc.why||'');
    meta=`第 ${evt.no} 幕 · ${sc.skill||''} · ${(evt.dur/1000).toFixed(1)}s`;
    capBar.style.background='#B2271B';
    capKind.style.color='#B2271B';
  }
  else if(blk){
    const K=KIND[blk.block.k]||KIND.body;
    key='b'+blk.t0; kind=K.label; fx=K.fx; why=K.why;
    meta=`第 ${blk.page+1} 页 · ${blk.block.cw.length} 字 · ${(blk.dur/1000).toFixed(1)}s`;
    capBar.style.background=KIND[blk.block.k]?kindColor(blk.block.k):'#E5B45C';
    capKind.style.color=kindColor(blk.block.k);
  } else {
    key='idle'; kind='舞台'; fx='待演'; why='';
  }
  /* P2 画像重版：旁白按画像口吻改写。占位符只填"怎么说"的参数（语义/字数/页码/数量），
     绝不改事件、数字、专名、对白意图 —— 事件层由 key 决定，旁白层只是它的叙述视角。 */
  const P=PERSONAS[S.persona]||PERSONAS.decision;
  if(P.voice){
    if(key==='fin') why=P.voice.fin;
    else if(key==='seal') why=P.voice.seal;
    else if(key.startsWith('mk')) why=P.voice.block.replace('{p}','朱批').replace('{n}','2').replace('{page}',mkb.page+1);
    else if(key==='scan') why=P.voice.scan.replace('{count}',scn.count);
    else if(key==='turn') why=P.voice.turn;
    else if(key==='chap') why=P.voice.chap;
    else if(blk) why=P.voice.block.replace('{p}',KIND[blk.block.k]?.label||'正文')
                                 .replace('{n}',blk.block.cw.length)
                                 .replace('{page}',blk.page+1);
  }
  if(key!==S.beatKey){
    S.beatKey=key;
    if(!kind){ capEl.classList.remove('on'); }
    else{
      capFx.textContent=fx;
      capKind.textContent=kind;
      capWhy.textContent=why;
      capMeta.textContent=meta||'';
      capKind.style.color=P.color;
      capBar.style.background=P.color;
      capEl.classList.add('on');
    }
    /* 分镜表高亮 */
    [...document.querySelectorAll('#cueList .it')].forEach(it=>{
      it.classList.toggle('on', it.dataset.key===key);
    });
  }

  /* 进度：每帧改 textContent 会让整个头部/底栏重排，节流到 8 次/秒足够 */
  const q=clamp(T/S.total,0,1);
  $('#railFill').style.width=(q*100).toFixed(2)+'%';
  if(!S._clockT || S.last-S._clockT>120){
    S._clockT=S.last;
    const c=fmt(T)+' / '+fmt(S.total);
    if(c!==S._clock){ S._clock=c; $('#clock').textContent=c; }
  }
  /* 首尾遮罩：黑只在最后 1/7 才压下来 —— 前面要留足时间让观众看清"封条压上去" */
  const fade=$('#fade');
  /* 开场黑幕只在"正在演"时才有。
     原来是 clamp(1 - T/420, 0, 1)：只要时间停在 0（没编排、或暂停在开头），
     黑幕就永远是 1 —— 整块 #05060A 盖住全屏，纸在下面画得再好也看不见。
     幕布是"演出开始时拉开"的，不该在没开演的时候挂在那儿。 */
  const introFade = (S.playing && T < 420) ? clamp(1 - T/420, 0, 1) : 0;
  fade.style.opacity = introFade.toFixed(3);

  /* 停下来读的时候：字幕、分镜高亮这些"演出说明"全部退场，只留一句操作提示。
     演出要解释，阅读不要解释。 */
  const hcl=(S.calm||0)>0.5;
  if(hcl!==S._calmCls){
    S._calmCls=hcl;
    document.body.classList.toggle('calm-stage', hcl);
  }
  if(hcl) capEl.classList.remove('on');
  const hint=$('#hint');
  if(hcl!==S._hint){
    S._hint=hcl;
    hint.classList.toggle('calm', hcl);
    hint.textContent = hcl
      ? '已暂停 · 现在可以直接读 · F 全屏滚动阅读 · 空格继续'
      : '空格 播放/暂停 · ← → 上一幕/下一幕 · F 阅读';
  }
  hint.style.opacity = hcl? '1' : (T>6000 ? '0':'1');
  paintTOC(T);
}

/* ---- 章节目录：只在"演到有章"之后出现，收场与暂停时退场 ------------------ */
function buildTOC(){
  const el=$('#toc'); el.innerHTML='<div class="h">目 录</div>';
  S.toc=[];
  S.blocks.filter(b=>b.k==='h2').forEach(b=>{
    const t=(b.t||'').replace(/^[一二三四五六七八九十]+[、.．]?\s*/,'').slice(0,10);
    const it=document.createElement('div'); it.className='i';
    it.innerHTML=`<span class="ln"></span>`+
      (b.no? `<b>${esc(b.no)}</b>`:'')+
      `<span>${esc(t)}</span>`;
    el.appendChild(it);
    S.toc.push({b, it});
  });
  S._tocCur=-2;
}
function paintTOC(T){
  if(!S.toc || !S.toc.length) return;
  const el=$('#toc');
  const fin=S.beats.find(b=>b.type==='finale');
  const on = T>=S.toc[0].b.t0-240 && !(fin && T>=fin.t0)
             && (S.calm||0)<=0.5 && !S.readerOpen;
  el.classList.toggle('on', !!on);
  if(!on) return;
  let cur=-1;
  for(let i=0;i<S.toc.length;i++) if(T>=S.toc[i].b.t0-120) cur=i;
  if(cur!==S._tocCur){
    S._tocCur=cur;
    S.toc.forEach((t,i)=>t.it.classList.toggle('on', i===cur));
  }
}

/* ---- 金色刻度尺：把"到 2025 年"从一句话变成纸外的一根尺 ------------------ */
function buildGauge(){
  const g=$('#gauge'), tr=g.querySelector('.track');
  tr.innerHTML='';
  for(let y=2018;y<=2026;y++){
    const tk=document.createElement('i');
    tk.className='tk'+(y%2===0?' maj':'');
    tk.style.left=((y-2018)/8*100)+'%';
    tr.appendChild(tk);
    if(y%2===0){
      const lb=document.createElement('span');
      lb.className='lb'; lb.textContent=y; lb.style.left=((y-2018)/8*100)+'%';
      tr.appendChild(lb);
    }
  }
  const pt=document.createElement('div'); pt.className='pt'; pt.innerHTML='<b></b>';
  tr.appendChild(pt);
  S.gauge={el:g, pt, val:null};
}
function paintGauge(on, year, anchorY){
  if(!S.gauge) return;
  const {el, pt}=S.gauge;
  el.style.opacity = on? '1':'0';
  if(!on) return;
  /* 贴在纸张左侧的暗处：宽度跟着"纸到屏幕左边缘"的空间走，永远不压纸 */
  const pg=S.pages[S.actPage];
  if(pg){
    const r=pg.el.getBoundingClientRect();
    const w=clamp(r.left-118, 200, 380);
    el.style.width=w.toFixed(0)+'px';
    el.style.left=Math.max(18, (r.left-w)/2).toFixed(0)+'px';
    el.style.top=clamp((anchorY||innerHeight*0.55)-18, 110, innerHeight-150).toFixed(0)+'px';
  }
  const y=clamp(year,2018,2026);
  pt.style.left=((y-2018)/8*100).toFixed(2)+'%';
  const b=pt.firstChild;
  if(b.textContent!==String(year)) b.textContent=year;
}

/* ---- 关键词浮标：数字证明"读过"，词说明"读到什么" ------------------------ */
function paintKw(on, word){
  if(!S.kwEl) S.kwEl=$('#kw');
  const el=S.kwEl;
  if(!on || !word){ if(el.style.opacity!=='0') el.style.opacity='0'; return; }
  if(el.dataset.w!==word){
    el.dataset.w=word;
    el.innerHTML=`<span class="dot"></span><span>${esc(word)}</span><span class="ln"></span>`;
  }
  const pg=S.pages[S.actPage];
  if(!pg) return;
  const r=pg.el.getBoundingClientRect();
  el.style.opacity='1';
  el.style.left=Math.max(14, r.left-96)+'px';
  el.style.top=(r.top+r.height*0.17)+'px';
}
/* 语义类配色分两套宿主。
   舞台（字幕条 #caption）是暗场：金 #E5B45C、青 #5FD0C0 在深底上才站得住。
   分镜表与演出编辑是宣纸亮面（见 stage.css 的 header/#cue/#fxPanel 令牌层），
   同一套色放上去，「正文」#C9C4B8 与底 #f3efe5 几乎同色，「文件标题」的金也糊了。 */
const KIND_COLOR = {
  stage: {redhead:'#C0392B',docno:'#8A8F99',title:'#E5B45C',addr:'#7FB3C8',h2:'#E5B45C',
          item:'#5FD0C0',body:'#C9C4B8',sign:'#C0392B',date:'#CE8A5A',note:'#7E8896',page:'#6C727C'},
  panel: {redhead:'#ae352c',docno:'#6e727a',title:'#9c6c1a',addr:'#3f6fa8',h2:'#9c6c1a',
          item:'#237f72',body:'#54585f',sign:'#ae352c',date:'#a2622c',note:'#6e727a',page:'#8e929a'},
};
function kindColor(k, host){
  const m = KIND_COLOR[host] || KIND_COLOR.stage;
  return m[k] || m.title;
}
function fmt(ms){
  const s=Math.max(0,Math.round(ms/1000));
  return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');
}

/* 分镜表 */
function buildCue(){
  const list=$('#cueList');
  list.innerHTML='';
  const ticks=$('#ticks'); ticks.innerHTML='';
  S.pages.forEach((p,i)=>{
    const d=document.createElement('i');
    d.style.left=((S.beats.find(b=>b.type==='turn'&&b.to===i)?.t0 || 0)/S.total*100)+'%';
    ticks.appendChild(d);
  });

  S.pages.forEach((p,i)=>{
    const h=document.createElement('div'); h.className='pg-title';
    h.textContent=`第 ${i+1} 页`;
    list.appendChild(h);
    p.blocks.forEach(b=>{
      const K=KIND[b.k]||KIND.body;
      const it=document.createElement('div');
      it.className='it'; it.dataset.key='b'+b.t0;
      it.innerHTML=`<span class="k" style="color:${kindColor(b.k,'panel')}">${K.label}</span>
        <span class="t">${esc(b.t.slice(0,26))}</span>
        <span class="f">${K.fx}</span>`;
      it.onclick=()=>{ seek(b.t0); setPlaying(true); };
      list.appendChild(it);
    });
    /* 朱批：不属于任何"段"，是这一页读完之后的一次动作，单独列一行 */
    const mk=S.beats.find(b=>b.type==='mark' && b.page===i);
    if(mk){
      const it=document.createElement('div');
      it.className='it'; it.dataset.key='mk'+mk.t0;
      it.innerHTML=`<span class="k" style="color:#C0392B">朱批</span>
        <span class="t">${esc((mk.block.t||'').slice(0,26))}</span>
        <span class="f">红笔划线 · ${esc(mk.label||'重点')}</span>`;
      it.onclick=()=>{ seek(mk.t0); setPlaying(true); };
      list.appendChild(it);
    }
  });
}

/* =========================================================================
   8.4 P1/P2 演出编辑：FX 变体 / 时长倍率 / 角色画像 / 跨文档锚点
   硬约束：只改"怎么演"与"怎么看"，不改事件、数字、专名、对白意图。
   ========================================================================= */
function buildFxPanel(){
  const kinds=$('#fxKinds'); if(!kinds) return;
  kinds.innerHTML='';
  /* 按语义类去重，列出所有 block 用过的 kind */
  const used=[...new Set(S.blocks.map(b=>b.k))];
  used.forEach(k=>{
    const K=KIND[k]||KIND.body;
    const row=document.createElement('div'); row.className='row';
    const btns=Object.keys(FX_VARIANTS).map(vk=>{
      const sel=((S.fxMap||{})[k]||'')===vk || (!S.fxMap?.[k] && vk==='orig');
      return `<button data-k="${k}" data-v="${vk}" class="${sel?'on':''}">${FX_VARIANTS[vk].label}</button>`;
    }).join('');
    row.innerHTML=`<span class="nm" style="color:${kindColor(k,'panel')}">${K.label}</span>
      <div class="fxs"><button data-k="${k}" data-v="orig" class="${!S.fxMap?.[k]?'on':''}">原</button>${btns}</div>`;
    kinds.appendChild(row);
  });
  /* FX 切换：写 fxMap（按语义类），再重绑 c.fx —— 不重建 DOM */
  kinds.onclick=e=>{
    const btn=e.target.closest('button[data-v]'); if(!btn) return;
    const k=btn.dataset.k, v=btn.dataset.v;
    S.fxMap=S.fxMap||{};
    if(v==='orig') delete S.fxMap[k]; else S.fxMap[k]=v;
    applyFxMap();
    buildFxPanel();                    /* 刷新选中态 */
    rebuildPerformance();              /* 重建时间轴，让新的 charDur/stag 生效 */
  };
  /* 时长倍率 */
  const dr=$('#fxDur'), dv=$('#fxDurVal');
  if(dr && !dr._bound){
    dr._bound=true;
    dr.oninput=()=>{ dv.textContent=(dr.value/100).toFixed(2)+'×'; };
    dr.onchange=()=>{ S.durMul=dr.value/100; rebuildPerformance(); };
  }
  /* 跨文档锚点：把每个 scan 命中数字、每枚章列成可跳的锚 */
  const anch=$('#fxAnchors');
  if(anch){
    anch.innerHTML='';
    S.beats.filter(b=>b.type==='scan'||b.type==='seal').forEach(b=>{
      const a=document.createElement('div'); a.className='it';
      a.dataset.key=(b.type==='seal'?'seal':'scan')+b.t0;
      a.innerHTML=`<span class="k" style="color:${b.type==='seal'?'#B2271B':'#E5B45C'}">${b.type==='seal'?'印':'数'}</span>
        <span class="t">第 ${b.page+1} 页 · ${b.type==='seal'?'公章落定':(b.count+' 处关键数据')}</span>`;
      a.onclick=()=>{ seek(b.t0-40); setPlaying(true); };
      anch.appendChild(a);
    });
  }
}
/* 把 fxMap 写回 block 与 char */
function applyFxMap(){
  S.blocks.forEach(b=>{
    b.fxKey=(S.fxMap||{})[b.k]||null;
    b.cw.forEach(c=>{
      /* 剧本幕绑定的字：以该幕 skill 为准，顶部特效面板的语义变体不能覆盖。
         否则用户刚在剧本里选了「立体旋转」，一切语义类特效就被打回通用上浮，
         表现为"我切换了效果，左侧却不是我选的那个"。 */
      const sc = c.scene!=null ? (__scenes||[])[c.scene] : null;
      c.fx = sc ? (SCENE_FX[sc.skill]||SCENE_FX.reveal) : fxFor(b);
      c._op=null; c._tr=null; c._cp=null; c._fl=null; c._col=null;
    });
  });
}
/* 重建演出：时间轴 + 相机 + 分镜 + 锚点，保持当前进度与播放状态 */
function rebuildPerformance(){
  const T=S.T, wasPlaying=S.playing;
  buildTimeline();
  decorate();
  /* decorate 重绑 c.fx=fxFor(b)，会把剧本某幕 skill 的字效抹回通用入场动作。
     按当前剧本再绑一次，保证顶部特效面板切换后剧本效果仍在。 */
  S.blocks.forEach(b=>b.cw.forEach(c=>{
    const sc=c.scene!=null ? (__scenes||[])[c.scene] : null;
    if(sc) c.fx=SCENE_FX[sc.skill]||SCENE_FX.reveal;
  }));
  buildCue();
  buildFxPanel();
  S.rpages=null; if(S.readerOpen) buildReader();
  S.beatKey=''; S._hud=-1; S._clock=null; S._tocCur=-2;
  S.T=clamp(T,0,S.total);
  resetAll(); AU.lastT=S.T; AU.lastHead=null; paint();
  setPlaying(wasPlaying);
}
/* 画像切换：只改旁白口吻、高亮权重、晕染主题，不动文档内容 */
function setPersona(key){
  if(!PERSONAS[key]) return;
  S.persona=key;
  const P=PERSONAS[key];
  const btn=$('#btnPersona');
  if(btn){ btn.textContent='◈ '+P.label; btn.style.color=P.color; }
  /* 高亮权重不在这里"立即点亮所有字" —— 那会让开场就是满纸高亮。
     权重在 paintSpecials 的扫描判定与 paintInkFX 的主题处按需读取。 */
  S.beatKey='';                       /* 强制字幕按新口吻重绘 */
  paint();
}

/* =========================================================================
   8.5 阅读器：把"演出"换成"文档"
   舞台上那六页纸是斜的、暗的、带特效的 —— 那是"演"。这里把同一份纸复制成
   平面的页：正常字号、正常滚动、可选双页对开，不参与时间轴、不参与相机。
   演出可以不解释，文档必须读得清。
   ========================================================================= */
/* 收掉整段聚光与顶栏语义提示：翻页 / 关阅读器 / 滚动时统一调用。
   有钉住的段落时只收 hover 的语义提示，聚光要还给用户钉的那一段。 */
function hideRSema(){
  const s=$('#rsema');
  if(S.focusP!=null){
    restoreParagraphFocus();
    if(s){ s.textContent=focusLabel(); s.classList.add('on'); }
    return;
  }
  if(s){ s.classList.remove('on'); s.textContent='悬停文段看语义'; }
  if(S.rpages) S.rpages.forEach(r=>{ if(r.spot) r.spot.classList.remove('on','pin'); });
}

/* =========================================================================
   8.4 段落聚焦：把「当前读到哪一段」变成一个能钉住的状态

   以前文段只有 hover 的瞬时聚光：鼠标一移开就没了，读长公文时眼睛一
   走神就找不到刚才那句在哪。现在点一下就钉住 —— 当前段保持原色并压一块
   聚光，同页其他段退到背景，Esc 退出。

   为什么只在同一页内压暗其他段：跨页压暗会让"翻过去的页也是暗的"，
   而纸叠里每页本来就该是完整的纸；聚焦是"这一页我读到哪"的读法，
   不是"其余内容作废"。
   ========================================================================= */
/** 顶栏里显示的段名：去掉序号、切在第一个标点，避免把「2026年6月20日」截成半截数字 */
function focusTitle(ref){
  let t=String(ref?.t||'').trim();
  t=t.replace(/^[（(]?[一二三四五六七八九十百]+[）)、.．]\s*/,'');
  t=t.replace(/^[（(]\d+[）)]\s*/,'');
  t=t.split(/[：:，,。；;]/)[0];
  return t.slice(0,10);
}
function focusLabel(){
  if(S.focusP==null) return '悬停文段看语义';
  const list=S.doc?.blocks||[];
  const i=list.findIndex(b=>b.p===S.focusP);
  const t=i>=0 ? focusTitle(list[i]) : '';
  return (t? '「'+t+'」' : '第 '+(i>=0? i+1 : '?')+' 段')+' · 已聚焦 · Esc 退出';
}
function publishFocus(){
  let range=null;
  if(S.focusP!=null){
    const ref=(S.doc?.blocks||[]).find(b=>b.p===S.focusP);
    range=ref? focusGroupOf(ref).map(b=>b.p) : [S.focusP];
  }
  window.dispatchEvent(new CustomEvent('xiyue:reading-focus', {
    detail: S.focusP==null ? null : { p:S.focusP, page:S.focusPage, range }
  }));
}
/**
 * 聚焦的范围。点一个标题（一、/（一））时，要亮的是它这一整节，
 * 不是只剩标题那一行 —— 只亮标题等于把正文全压暗，比不聚焦还难读。
 * 节的范围到下一个同级或更高级标题为止。
 */
function focusGroupOf(ref){
  const list=S.doc?.blocks||[];
  const i=list.findIndex(b=>b.p===ref.p);
  if(i<0) return [ref];
  const k=String(ref.k||'');
  if(k!=='h1' && k!=='h2') return [ref];
  const out=[ref];
  for(let j=i+1;j<list.length;j++){
    const b=list[j];
    const bk=String(b.k||'');
    if(bk==='h1') break;
    if(k==='h2' && bk==='h2') break;
    out.push(b);
  }
  return out;
}
/* 给这一组段落的所有行挂 .cur，并给整张纸打 .para-focus（CSS 据此压暗其他段） */
function markParagraphFocus(sheet, refs){
  if(!sheet || !refs || !refs.length) return [];
  const ids=new Set(refs.flatMap(ref => ref.segIds||[]));
  sheet.classList.add('para-focus');
  const cur=[];
  sheet.querySelectorAll('.seg[data-id]').forEach(sg=>{
    const on=ids.has(sg.dataset.id);
    sg.classList.toggle('cur', on);
    if(on) cur.push(sg);
  });
  return cur;
}
/** 聚光块要盖住整节：一个节可能跨多个页内块，逐个取 data-b 求并集 */
function lightFocused(wrap, cur, pin){
  const bis=[...new Set(cur.map(sg=>sg.dataset.b).filter(v=>v!=null))];
  if(bis.length) lightBlock(wrap, bis, pin);
}
/* hover 别的段之后离开：把聚光移回钉住的那一节，而不是让它留在别处 */
function restoreParagraphFocus(){
  if(S.focusP==null) return;
  const ref=(S.doc?.blocks||[]).find(b=>b.p===S.focusP);
  if(!ref) return;
  const rp=S.rpages?.[ref.page];
  const sheet=rp?.pg.querySelector('.sheet');
  if(!sheet) return;
  const cur=[...sheet.querySelectorAll('.seg.cur')];
  if(cur.length) lightFocused(rp.wrap, cur, false);
}
export function clearParagraphFocus(opts={}){
  if(S.focusP==null) return;
  S.focusP=null; S.focusPage=null;
  document.querySelectorAll('.sheet.para-focus').forEach(sh=>{
    sh.classList.remove('para-focus');
    sh.querySelectorAll('.seg.cur').forEach(sg=>sg.classList.remove('cur'));
  });
  if(S.rpages) S.rpages.forEach(r=>{ if(r.spot) r.spot.classList.remove('on','pin'); });
  const s=$('#rsema');
  if(s){ s.classList.remove('on'); s.textContent='悬停文段看语义'; }
  if(!opts.silent) publishFocus();
}
/**
 * 钉住某一段（标题则钉住整节）。scroll=false 用于「调用方已经自己滚过了」的场景（目录定位）。
 * 返回是否真的钉住 —— 段落不存在或还没排版时返回 false，调用方别以为成功了。
 */
export function focusParagraph(p, opts={}){
  const ref=(S.doc?.blocks||[]).find(b=>b.p===p);
  if(!ref || !S.pages?.length) return false;
  clearParagraphFocus({silent:true});
  const refs=focusGroupOf(ref);
  S.focusP=p; S.focusPage=ref.page; S.focusNavT=performance.now();

  let cur=[];
  if(S.readerOpen){
    const rp=S.rpages?.[ref.page];
    const sheet=rp?.pg.querySelector('.sheet');
    cur=markParagraphFocus(sheet, refs);
    if(rp && cur.length) lightFocused(rp.wrap, cur, true);
    if(opts.scroll!==false && cur.length){
      /* 不要用 scrollIntoView：纸页带 scale 变换，block:'center' 在这种嵌套变换里
         会把行送到视口下缘甚至切掉半个字。自己算：让这一节的上缘落在视口顶部
         往下 130px 处，既看得到上文一行，也留得住下文的空。 */
      const sc=$('#rscroll');
      const sr=sc.getBoundingClientRect();
      const cr=cur[0].getBoundingClientRect();
      const smooth=!opts.instant && !matchMedia('(prefers-reduced-motion: reduce)').matches;
      const target=sc.scrollTop + (cr.top - sr.top) - 130;
      sc.scrollTo({ top:Math.max(0, target), behavior: smooth? 'smooth':'auto' });
    }
    if(S.rpages?.length){
      S.rCur=ref.page;
      $('#rpage').textContent=(ref.page+1)+' / '+S.rpages.length;
      publishReadingSheet();
    }
  }else{
    /* 演出中不压暗：正在演的时候页面上每句话的明暗归时间轴管，
       再叠一层聚焦会让"已经演过 / 还没演到"看不出区别。 */
    if(S.playing) setPlaying(false);
    cur=markParagraphFocus(S.pages[ref.page]?.sheet, refs);
  }

  const s=$('#rsema');
  if(s){ s.textContent=focusLabel(); s.classList.add('on'); }
  publishFocus();
  return true;
}
/* 一整段（跨行也只算一块）共用一次聚光：hover 和右侧批注跳转都走这里。
   bi 支持数组 —— 聚焦一个「节」时，聚光要盖住这一节的所有页内块。 */
function lightBlock(wrap, bi, pin){
  const rp=(S.rpages||[]).find(r=>r.wrap===wrap);
  if(!rp || !rp.spot) return;
  const list=Array.isArray(bi)? bi : [bi];
  const segs=list.flatMap(b=>[...wrap.querySelectorAll('.rseg[data-b="'+b+'"]')]);
  if(!segs.length) return;
  let l=1e9,t=1e9,rr=0,bb=0;
  segs.forEach(x=>{
    l=Math.min(l, x.offsetLeft); t=Math.min(t, x.offsetTop);
    rr=Math.max(rr, x.offsetLeft+x.offsetWidth); bb=Math.max(bb, x.offsetTop+x.offsetHeight);
  });
  const sp=rp.spot;
  sp.style.left=(l-8)+'px'; sp.style.top=(t-5)+'px';
  sp.style.width=(rr-l+16)+'px'; sp.style.height=(bb-t+10)+'px';
  sp.classList.add('on');
  if(pin){
    sp.classList.add('pin');
    clearTimeout(rp._pinT);
    rp._pinT=setTimeout(()=>sp.classList.remove('pin'), 1700);
  }
}
function buildReader(){
  const stack=$('#rstack');
  /* 重建阅读器 = 换了一批 DOM，旧聚焦节点已经不在文档里，状态跟着清掉 */
  clearParagraphFocus({silent:true});
  stack.innerHTML='';
  S.rpages=[];
  S.pages.forEach((p,pi)=>{
    const wrap=document.createElement('div'); wrap.className='rwrap';
    const pg=document.createElement('div'); pg.className='rpage';
    pg.style.width=S.W+'px'; pg.style.height=S.H+'px';

    const sh=p.sheet.cloneNode(true);
    /* 只留"文档本身"：字、红头、公章、标题金线、章节竖标。
       朱批（红划线 / 竖排批注 / 小「阅」章）是演出层的人为痕迹：在舞台上是"有人看过"，
       在阅读器里就是压在正文上的遮挡物 —— 全清掉，保证每个字都能正常读。
       演出层与逐字动画的内联样式同样清掉 —— 读的时候不该有半透明的字。 */
    sh.querySelectorAll('.dim,.glare,.sheen,.scan,.spark,.caret,.ring,.pen,.focus,.corner,.wet,.band,.ifx,.mark,.mc,.mseal')
      .forEach(n=>n.remove());
    sh.querySelectorAll('.ch').forEach(c=>{ c.removeAttribute('style'); c.classList.remove('hl', 'reading-annotated', 'reading-term', 'has-badge', 'reading-focus', 'anno-end', 'anno-hot'); c.removeAttribute('data-lv'); c.removeAttribute('data-term'); c.removeAttribute('data-anno'); c.removeAttribute('data-anno-kind'); });
    /* 景深模糊与透明度是"镜头"，不是文档属性。
       演出中为了让焦点落在当前段，会给整页 .sheet 加 filter:blur()；
       这个内联样式若被一起克隆进来，阅读器里那一页会整页发虚（第一页最明显）。
       纸页尺寸由 renderPages 的内联 style 给出，这里只清镜头相关的三项。 */
    sh.style.filter='none'; sh.style.opacity='1'; sh.style.transform='none';
    /* 只清"镜头"的透明度，不要写死成 1：段落聚焦靠 .sheet.para-focus 压暗
       其他段，一个内联 opacity:1 会把那条规则整个盖掉（读起来像没生效）。 */
    sh.querySelectorAll('.seg').forEach(sg=>{ sg.style.filter='none'; sg.style.opacity=''; });
    const sl=sh.querySelector('.seal'); if(sl){ sl.style.opacity='1'; sl.style.transform='translate(-50%,-50%) rotate(-9deg)'; }

    /* 整段共用一块聚光层：放在 .seg(z=3) 下方，绝不逐行画边框。 */
    const spot=document.createElement('div'); spot.className='rspot'; sh.appendChild(spot);

    /* 文段 hover：建立 seg.id → 该页 block 的映射，给每个 seg 挂 .rseg + data-b。
       hover 时用 data-b 找出同一文段的所有 seg，只移动这一个聚光块。 */
    const seg2b=new Map();
    p.blocks.forEach((b,bi)=>{
      (b.lines||[]).forEach(ln=>(ln.segs||[]).forEach(id=>{ if(!seg2b.has(id)) seg2b.set(id, bi); }));
    });
    sh.querySelectorAll('.seg').forEach(sg=>{
      sg.classList.add('rseg');
      const bi=seg2b.get(sg.dataset.id);
      if(bi!=null){
        const b=p.blocks[bi];
        sg.dataset.b=bi;
        /* 顶栏语义提示只读文档已有的类型与原文，不注入任何新内容 */
        sg.dataset.k=(KIND[b.k]||KIND.body).label;
        sg.dataset.tx=String(b.t||'').slice(0,42);
      }
    });

    pg.appendChild(sh);
    wrap.appendChild(pg);
    const no=document.createElement('div'); no.className='rno';
    no.textContent=`第 ${pi+1} 页 / 共 ${S.pages.length} 页`;
    wrap.appendChild(no);
    stack.appendChild(wrap);
    S.rpages.push({wrap, pg, no, spot});
  });
  layoutReader();
}
function layoutReader(){
  if(!S.rpages || !S.rpages.length) return;
  const two=!!S.twoUp && innerWidth>1080;
  $('#rstack').classList.toggle('two', two);
  const width=$('#rscroll').clientWidth;
  const pad=two? 44 : Math.min(64, width*.08);
  const avail=two? (width-pad*2-20)/2 : Math.min(width-pad*2, 900);
  const s=clamp(avail/S.W, .34, 2.6);
  S.rs=s;
  S.rpages.forEach(r=>{
    r.wrap.style.width=(S.W*s)+'px';
    r.wrap.style.height=(S.H*s)+'px';
    r.pg.style.transform=`scale(${s})`;
  });
}
function rScrollTo(i, smooth){
  const sc=$('#rscroll'), r=S.rpages[i];
  if(!r) return;
  const d=r.wrap.getBoundingClientRect().top - sc.getBoundingClientRect().top - 24;
  sc.scrollTo({top: sc.scrollTop + d, behavior: smooth? 'smooth':'auto'});
}
function updateRPage(){
  if(!S.rpages) return;
  const sc=$('#rscroll');
  const top=sc.getBoundingClientRect().top + 90;
  let cur=0;
  S.rpages.forEach((r,i)=>{ if(r.wrap.getBoundingClientRect().top <= top) cur=i; });
  /* 聚焦时页码跟着聚焦段走。scrollIntoView 把一段送到视野中央，段落要是偏下，
     下一页的上缘也会过线 —— 按"上缘过线"算就翻到了下一页，右栏随之变成下一页的
     批注，还会说"当前段不在本页"。聚焦页还在视野里就以它为准；滚走了才放开。 */
  if(S.focusPage!=null && S.rpages[S.focusPage]){
    const fr=S.rpages[S.focusPage].wrap.getBoundingClientRect();
    const settled=performance.now() - (S.focusNavT||0) > 700;
    if(fr.bottom > sc.getBoundingClientRect().top + 40) cur=S.focusPage;
    else if(settled) clearParagraphFocus();
  }
  S.rCur=cur;
  $('#rpage').textContent=`${cur+1} / ${S.rpages.length}`;
  publishReadingSheet();
}
function rGoto(dir){
  if(!S.rpages) return;
  const i=clamp((S.rCur==null?0:S.rCur)+dir, 0, S.rpages.length-1);
  if(i===S.rCur) return;
  /* 翻页就把聚焦放掉：钉住的是"这一页的这一段"，翻走之后它已经不在这张纸上了 */
  clearParagraphFocus();
  hideRSema();
  const previous=S.rCur ?? 0;
  rScrollTo(i, false);
  S.rCur=i;
  document.querySelector('#rpage').textContent=(i+1)+' / '+S.rpages.length;
  publishReadingSheet();
  animatePageArrival(S.rpages[i].pg, previous, i);
  auPaper();
}
function openReader(){
  if(!S.rpages || !S.rpages.length) buildReader();
  if(S.readerOpen) return;
  S.readerOpen=true;
  if(S.playing){ S.wasPlaying=true; setPlaying(false); }
  $('#reader').classList.add('on');
  $('#btnRead').classList.add('on');
  /* 阅读器是全屏层：编排台让开，别压在正文右边 */
  document.body.classList.add('reading');
  layoutReader();
  rScrollTo(clamp(S.actPage,0,S.pages.length-1), false);
  updateRPage();
  /* 右栏产物面板挂在阅读器打开时才拉起解析：不进阅读器就不花这份算力 */
  window.dispatchEvent(new Event('xiyue:reader-open'));
}
function closeReader(){
  if(!S.readerOpen) return;
  S.readerOpen=false;
  clearParagraphFocus();
  hideRSema();
  $('#reader').classList.remove('on');
  $('#btnRead').classList.remove('on');
  document.body.classList.remove('reading');
  if(S.wasPlaying){ S.wasPlaying=false; setPlaying(true); }
  S.last=0;
  paint();
}

/* =========================================================================
   9. 播放控制
   ========================================================================= */
function resetAll(){
  S.auditionGlyphs=null;
  S.pages.forEach(p=>{
    p.chars.forEach(c=>{
      c.el.style.opacity=GHOST; c.el.style.transform=''; c.el.style.clipPath='';
      c.el.style.filter=''; c.el.style.color='';
      c.el.classList.remove('hl', 'scene-located');
      c.done=false; c.hidden=false; c.lit=false; c._ifxDone=false;
      c._rd=0; c._aud=0;
      c._op=c._tr=c._cp=c._fl=c._col=null;
    });
    if(p.seal){ p.seal.style.opacity='0'; }
    if(p.pen){ p.pen.style.opacity='0'; }
    if(p.ring){ p.ring.style.opacity='0'; }
    if(p.scan){ p.scan.style.opacity='0'; p.scan.style.top='0px'; }
    if(p.focus){ p.focus.style.opacity='0'; }
    if(p.sheen){ p.sheen.style.opacity='0'; p.sheen.style.transform='translateX(-118%) skewX(-8deg)'; }
    if(p.spark){ p.spark.style.opacity='0'; p._sp='0'; }
    if(p.caret){ p.caret.style.opacity='0'; p._ct=null; }
    if(p.corner){ p.corner.style.opacity='0'; p._cn=null; }
    if(p.wet){ p.wet.style.opacity='0'; p._wet='0'; }
    if(p.mseal){ p.mseal.style.opacity='0'; p._ms='0'; }
    if(p.ifx){ p.ifx.classList.remove('on','gold','red','jade'); p._ifx=null; }
    if(p._bl){ p._bl=false; p.sheet.style.filter=''; }
    if(p.markPath){ p.markPath.style.strokeDashoffset='1'; p._mko=null; }
    if(p.markText){ p.markText.style.opacity='0'; p.markText.style.transform='translateY(9px)'; p._mct=null; }
    p._z=null;
    p.head=null;
    p.dim.style.opacity='0';
    p.glare.style.opacity='0';
  });
  S.blocks.forEach(b=>{
    if(b.rule){ b.rule.style.width='0'; b.rule.style.opacity='0'; }
    if(b.vbar){ b.vbar.style.height='0'; b.vbar.style.opacity='0'; }
  });
  if(RO.el){ RO.el.style.opacity='0'; RO.el.textContent=''; }
  RO.txt=''; RO.t=-1; RO.hit=null;
  paintGauge(false); paintKw(false);
  S.beatKey=''; S._hud=-1; S._tocCur=-2;
  S.pagePin=null;   /* seek/换文档都交还时间轴，只有 stageGoto 才重新锁页 */
}
function seek(t){
  S.T=clamp(t,0,S.total);
  resetAll();
  AU.lastT=S.T; AU.lastHead=null;      /* 跳转后不要把中间的音一次性补出来 */
  /* 强制重算一遍，把 t 之前的动作一次性落到终态 */
  paint();
}
function setPlaying(v){
  S.auditionGlyphs=null;
  if(!v) S.audition=0;
  if(v) S.pages?.forEach(p => p.chars.forEach(c => c.el.classList.remove('scene-located')));
  /* 开演就放开聚焦：演出的明暗归时间轴，纸上留一层"只有这段亮"会打架 */
  if(v && S.focusP!=null) clearParagraphFocus();
  S.playing=v;
  /* 继续播放就交还时间轴：不再锁在某一页，也不再受单幕试演终点约束。
     auditionScene 会在 setPlaying(true) 之后重新设终点，所以只有它自己的试演留得住。 */
  if(v){ S.pagePin=null; S.audition=0; S.auditionEnd=0; S.auditionScene=null; }
  /* 播放键带字：纸面上已经没有"点一下就开演"的隐式入口了，
     唯一能开演的控件必须自己说清楚它是「播放」还是「暂停」。 */
  const b=$('#btnPlay');
  if(b){
    b.classList.toggle('on', v);
    const ico=b.querySelector('.ico'), lbl=b.querySelector('.lbl');
    if(ico) ico.textContent = v? '❚❚' : '▶';
    else b.textContent = v? '❚❚' : '▶';
    if(lbl) lbl.textContent = v? '暂停' : '播放';
    b.setAttribute('aria-label', v? '暂停' : '播放');
    b.setAttribute('aria-pressed', v? 'true' : 'false');
  }
}
function togglePlay(){
  if(S.T>=S.total-40){ seek(0); }
  setPlaying(!S.playing);
}

/* 预设的"重播" */
function restart(){ seek(0); setPlaying(true); }

/* 键盘 */
addEventListener('keydown', e=>{
  /* 焦点在控件上时全部让路：编排台的输入框里打一句中文，
     f 会弹阅读器、空格会开演、方向键会切幕 —— 打字变成了操作演出，用户以为输入框坏了。 */
  if(shortcutBlocked(e.target)) return;
  if(e.code==='KeyF'){ e.preventDefault(); S.readerOpen? closeReader() : openReader(); return; }
  /* Esc 先退聚焦，再退阅读器：一次按键只做一件事，别让"想放开这段"顺手把阅读器也关了 */
  if(e.code==='Escape'){
    if(S.focusP!=null){ clearParagraphFocus(); return; }
    if(S.readerOpen){ closeReader(); return; }
  }
  /* 阅读器内翻页：↑/↓ 与 PageUp/PageDown 翻页，不干扰演出态的箭头切幕 */
  if(S.readerOpen && (e.code==='ArrowDown'||e.code==='PageDown')){ e.preventDefault(); rGoto(1); return; }
  if(S.readerOpen && (e.code==='ArrowUp'||e.code==='PageUp')){ e.preventDefault(); rGoto(-1); return; }
  /* 3D 舞台直接翻页：全屏阅读器里 PageUp/PageDown 归阅读器，舞台里归舞台 */
  if(!S.readerOpen && e.code==='PageDown'){ e.preventDefault(); stageGoto((S.pagePin!=null?S.pagePin:Math.max(0,S.actPage||0))+1); return; }
  if(!S.readerOpen && e.code==='PageUp'){ e.preventDefault(); stageGoto((S.pagePin!=null?S.pagePin:Math.max(0,S.actPage||0))-1); return; }
  if(e.code==='Space'){ e.preventDefault(); togglePlay(); }
  else if(e.code==='KeyR'){ restart(); }
  else if(e.code==='KeyC'){ $('#cue').classList.toggle('on'); }
  else if(e.code==='KeyP'){ const f=$('#fps'); f.style.display = f.style.display==='block'?'none':'block'; }
  else if(e.code==='ArrowRight'){ nextBeat(1); }
  else if(e.code==='ArrowLeft'){ nextBeat(-1); }
});
function nextBeat(dir){
  const T=S.T+ (dir>0? 60 : -60);
  const list=S.beats.filter(b=>b.type==='block'||b.type==='scan'||b.type==='turn'||b.type==='seal'||b.type==='mark');
  if(dir>0){ const n=list.find(b=>b.t0>T); if(n) seek(n.t0); }
  else { const p=list.filter(b=>b.t0<T-120).pop(); if(p) seek(p.t0); }
  setPlaying(true);
}

/* =========================================================================
   10. 交互绑定
   ========================================================================= */
function bind(){
  $('#btnPlay').onclick=togglePlay;
  /* 重播 / 分镜表 / 声音 三个按钮已从顶栏移除（用户：这些不需要）。
     下面仍保留键盘入口（R / C），所以绑定改成可选 —— 节点不存在时不能抛错，
     否则 bind() 中段中断，后面所有按钮都不响应。 */
  const bRestart=$('#btnRestart'); if(bRestart) bRestart.onclick=restart;
  const bCue=$('#btnCue'); if(bCue) bCue.onclick=()=>$('#cue').classList.toggle('on');
  /* ---- P1/P2 特效面板与画像 ---- */
  $('#btnFx').onclick=()=>{ $('#fxPanel').classList.toggle('on'); $('#cue').classList.remove('on'); };
  $('#btnPersona').onclick=()=>{
    const ks=Object.keys(PERSONAS), i=ks.indexOf(S.persona);
    setPersona(ks[(i+1)%ks.length]);
  };
  $('#fxReset').onclick=()=>{
    S.fxMap={}; S.durMul=1;
    const dr=$('#fxDur'); if(dr) dr.value=100;
    const dv=$('#fxDurVal'); if(dv) dv.textContent='1.00×';
    applyFxMap(); rebuildPerformance();
  };
  $('#fxRebuild').onclick=()=>rebuildPerformance();
  /* ---- 阅读器 ---- */
  $('#btnRead').onclick=()=> S.readerOpen? closeReader() : openReader();
  $('#btnBack').onclick=closeReader;
  $('#btnTwo').onclick=()=>{
    S.twoUp=!S.twoUp;
    $('#btnTwo').classList.toggle('on', S.twoUp);
    layoutReader();
    const cur=S.rCur||0;
    requestAnimationFrame(()=>rScrollTo(cur,false));
  };
  $('#btnPrev').onclick=()=>rGoto(-1);
  $('#btnNext').onclick=()=>rGoto(1);
  const sp=$('#btnStagePrev'), sn=$('#btnStageNext');
  if(sp) sp.onclick=()=>stageGoto((S.pagePin!=null?S.pagePin:Math.max(0,S.actPage||0))-1);
  if(sn) sn.onclick=()=>stageGoto((S.pagePin!=null?S.pagePin:Math.max(0,S.actPage||0))+1);
  $('#rscroll').onscroll=()=>{
    hideRSema();
    if(S._rq) return;
    S._rq=setTimeout(()=>{ S._rq=null; updateRPage(); }, 90);
  };
  /* 文段 hover：一个文段（跨行也只算一块）只移动一块聚光，语义走顶栏。
     不再给每行 .rseg 加背景/边框 —— 那会变成一排不知所云的左边框。 */
  const rstack=$('#rstack');
  rstack.addEventListener('mouseover', e=>{
    const sg=e.target.closest('.rseg'); if(!sg || sg.dataset.b==null) return;
    const wrap=sg.closest('.rwrap');
    lightBlock(wrap, sg.dataset.b, false);
    const sema=$('#rsema');
    if(sema){ sema.textContent=(sg.dataset.k||'正文')+' · '+(sg.dataset.tx||''); sema.classList.add('on'); }
  });
  rstack.addEventListener('mouseout', e=>{
    const sg=e.target.closest('.rseg'); if(!sg) return;
    const rt=e.relatedTarget;
    if(rt && rt.closest){
      const other=rt.closest('.rseg');
      /* 同一 seg 的字符间移动、或同段跨行移动，都不算离开 */
      if(other && (other===sg || other.dataset.b===sg.dataset.b)) return;
    }
    hideRSema();
  });
  /* 点一段就钉住它。拖选文字也会在 mouseup 后补一个 click，
     用"选区非空"把它们分开：正在选字的人不该被压暗半页。 */
  rstack.addEventListener('click', e=>{
    const sg=e.target.closest('.rseg');
    if(!sg || sg.dataset.id==null) return;
    const sel=getSelection();
    if(sel && !sel.isCollapsed && String(sel).trim()) return;
    const ref=(S.doc?.blocks||[]).find(b=>(b.segIds||[]).includes(sg.dataset.id));
    if(ref) focusParagraph(ref.p, { scroll:false });
  });
  /* 声音开关：顶栏按钮已移除，这里同样做空值守卫。
     声音仍在（点「播放」时 AU 会按需启动），只是不再给一个常驻按钮。 */
  const bSound=$('#btnSound');
  if(bSound) bSound.onclick=()=>{
    if(!AU.on){ if(!auBoot()) return; if(AU.ctx.state==='suspended') AU.ctx.resume(); AU.on=true; AU.lastT=S.T; }
    else { AU.on=false; }
    bSound.classList.toggle('on', AU.on);
    bSound.textContent = AU.on? '◉ 声音' : '◍ 声音';
  };
  $('#rail').onclick=e=>{
    const r=e.currentTarget.getBoundingClientRect();
    seek((e.clientX-r.left)/r.width*S.total);
  };
  $('#speedBox').onclick=e=>{
    const b=e.target.closest('button'); if(!b) return;
    S.speed=+b.dataset.speed;
    [...$('#speedBox').children].forEach(x=>x.classList.toggle('on', x===b));
  };
  addEventListener('mousemove', e=>{
    S.mouse.x=(e.clientX/innerWidth-.5)*2;
    S.mouse.y=(e.clientY/innerHeight-.5)*2;
  });
  /* 纸面上的文字是可选的：摘句、复制、核对原文都要用它。
     以前这里给整个舞台绑了「点空白 = 暂停/继续」，而用鼠标拖选文字时
     浏览器在 mouseup 之后照样补一个 click —— 于是"选一段话"被当成"点了一下纸"，
     演出自己开演，选区当场被打断。现在播放只由播放条上的按钮（和空格键）控制，
     舞台画面本身不再承担任何播放动作，选字就只是选字。
     反过来，在字上按住并拖出 5px 就先暂停（不回卷时间轴）：字是逐字出现的，
     行宽一直在变，等选区成形再停已经晚了 —— 选区会跟着跳，根本选不稳。
     单击不动不暂停（那只是落个光标），所以判据是「起点在字上 + 有拖动」。 */
  const stageEl=$('#stage');
  if(stageEl){
    let downAt=null;
    stageEl.addEventListener('mousedown', e=>{
      if(e.button!==0) return;
      const seg=e.target && e.target.closest ? e.target.closest('.seg') : null;
      downAt = seg ? { x:e.clientX, y:e.clientY } : null;
    });
    stageEl.addEventListener('mousemove', e=>{
      if(!downAt || !S.playing) return;
      if(Math.hypot(e.clientX-downAt.x, e.clientY-downAt.y) < 5) return;
      downAt=null;                 /* 只暂停一次 */
      setPlaying(false);
    });
    addEventListener('mouseup', ()=>{ downAt=null; });
    /* 兜底：Shift+方向键、双击选词这类没有拖动过程的选择 */
    document.addEventListener('selectionchange', ()=>{
      if(!S.playing) return;
      const sel=getSelection();
      if(!sel || sel.isCollapsed || !sel.toString().trim()) return;
      const n=sel.anchorNode;
      if(n && stageEl.contains(n)) setPlaying(false);
    });
  }
}

/* 尘埃 */
function dust(){
  const cv=$('#dust'), ctx=cv.getContext('2d');
  let W=cv.width=innerWidth, H=cv.height=innerHeight;
  /* 尘埃：多一些、亮一些、大小错开 —— 光束里要有"浮尘在飘"的生命感。
     近景大而亮（alpha 高），远景小而淡，两层叠出纵深；每颗都带一点缓慢的
     水平漂移，像真的被气流托着，而不是匀速直线往上冒。 */
  const ps=[...Array(140)].map(()=>{
    const near = Math.random()<0.30;                 // 30% 近景大颗粒
    return {
      x:Math.random()*W, y:Math.random()*H,
      r:(near?1.2:0.5)+Math.random()*(near?1.6:1.0),
      vy:-(near?0.10:0.05)-Math.random()*(near?0.20:0.10),
      vx:(Math.random()-.5)*(near?0.16:0.08),
      ph:Math.random()*Math.PI*2,                     // 相位：水平漂移用正弦，忽左忽右
      a:(near?0.16:0.06)+Math.random()*(near?0.24:0.14)
    };
  });
  (function loop(){
    ctx.clearRect(0,0,W,H);
    for(const p of ps){
      p.ph += 0.006;
      p.x += p.vx + Math.sin(p.ph)*0.06;   // 叠加轻微正弦，浮尘有"游丝"感
      p.y += p.vy;
      if(p.y<-8){ p.y=H+8; p.x=Math.random()*W; }
      if(p.x<-8) p.x=W+8; if(p.x>W+8) p.x=-8;
      ctx.beginPath();
      ctx.fillStyle=`rgba(248,228,184,${p.a})`;
      ctx.arc(p.x,p.y,p.r,0,7); ctx.fill();
    }
    requestAnimationFrame(loop);
  })();
  addEventListener('resize',()=>{ W=cv.width=innerWidth; H=cv.height=innerHeight; });
}

/* =========================================================================
   11. 启动
   ========================================================================= */
function decorate(){
  S.blocks.forEach(b=>{
    const sheet=S.pages[b.page].sheet;
    if(b.k==='title'){
      const r=document.createElement('div'); r.className='rule';
      r.style.left=(b.box.x0+2)+'px';
      r.style.top=(b.box.y1+7)+'px';
      sheet.appendChild(r); b.rule=r;
    }
    if(b.k==='h2'){
      const v=document.createElement('div'); v.className='rule v';
      v.style.left=(b.box.x0-9)+'px';
      v.style.top=(b.box.y0-1)+'px';
      sheet.appendChild(v); b.vbar=v;
    }
  });

  /* 印章 / 钢笔（有落款的那一页） */
  const sign=S.blocks.find(b=>b.k==='sign');
  const date=S.blocks.find(b=>b.k==='date');
  if(sign){
    const page=S.pages[sign.page];
    const pen=document.createElement('div');
    pen.className='pen'; pen.innerHTML=PEN_SVG;
    page.sheet.appendChild(pen); page.pen=pen;
  }
  if(date || sign){
    const anchor=date||sign;
    const page=S.pages[anchor.page];
    const size=Math.round(50*S.K);
    const seal=document.createElement('div');
    seal.className='seal';
    seal.style.width=size+'px'; seal.style.height=size+'px';
    /* 公章盖在"落款 + 成文日期"的交界上，右缘略出正文：这才是文件上的真实位置 */
    const cx=((sign?sign.box.x0:anchor.box.x0)+(sign?sign.box.x1:anchor.box.x1))/2 + size*0.35;
    const cy=(sign && date) ? (sign.box.y0+date.box.y1)/2 : (anchor.box.y0+anchor.box.y1)/2;
    seal.style.left=cx+'px';
    seal.style.top=cy+'px';
    seal.style.mixBlendMode='multiply';
    seal.innerHTML=sealSvg('南通市人民政府');
    page.sheet.appendChild(seal); page.seal=seal;
    page.anchor={x:cx-S.W/2, y:cy-S.H/2, size};

    const ring=document.createElement('div');
    ring.className='ring';
    ring.style.width=size+'px'; ring.style.height=size+'px';
    ring.style.left=seal.style.left; ring.style.top=seal.style.top;
    page.sheet.appendChild(ring); page.ring=ring;
  }

  /* 推镜头表 —— 钤印推近看章，检阅轻推看数 */
  const zooms=[];
  S.beats.forEach(b=>{
    if(b.type==='seal'){
      const p=S.pages[b.page];
      if(!p.anchor) return;
      zooms.push({t0:b.t0+140, t1:b.t0+b.dur+760, s:2.0, ax:p.anchor.x, ay:p.anchor.y, ramp:620});
      /* 落章那一下要有"分量"：震屏 + 全屏冲击环（paintFX 消费） */
      S.shks.push({t:b.t0+b.dur*0.5, amp:7.5});
    }
    if(b.type==='scan'){
      zooms.push({t0:b.t0-150, t1:b.t0+b.dur+420, s:1.14, ax:0, ay:0, ramp:440});
    }
  });
  S.zooms=zooms;
}

async function boot(){
  injectFonts();
  /* 文档只认外壳塞进来的那一份（store 里排好版的纸）。
     以前没塞就回落到站点自带的 doc.json —— 那是另一份公文，
     于是"什么都没编排"也能看到一整场演出，像是编排过了。
     现在没有文档就是空场：台、光、尘埃照旧，纸上不演任何内容。 */
  if(!__extDoc){ enterStandby(); return; }
  bootDoc(__extDoc);
}

/* 真正开演：建纸 → 时间轴 → 帧循环。冷启动（空场 → 有文档）也走这里。 */
function bootDoc(doc){
  document.body.classList.remove('stage-idle');
  S.doc=doc;
  fitStage();
  renderPages();
  buildCharRecords();
  measure();
  buildBlocks();
  /* 分块后要重新把 char 与 block 关联（buildBlocks 会重建 cw 引用） */
  S.pages.forEach(p=>p.chars.forEach(c=>{ if(!c.block){ c.fx=FX.body; c.kind='body'; c.i=0; c.n=1; } }));
  buildMarks();
  buildTimeline();
  decorate();
  buildCue();
  buildTOC();
  buildGauge();
  /* P1/P2 状态：默认无 FX 覆盖、时长 1×、决策画像 */
  S.fxMap=S.fxMap||{}; S.durMul=S.durMul||1; S.persona=S.persona||'decision';
  buildFxPanel();
  S.twoUp=true; $('#btnTwo').classList.add('on');
  if(!__bound){ bind(); __bound=true; }
  setPersona(S.persona);
  if(!__dustOn) dust();
  /* 统一手动：有剧本也只摆纸、不自动开演。
     "点按钮才动"是硬规则 —— 冷启动、换文档、切回页面、剧本变更都不例外。 */
  setPlaying(false);
  /* 初始化直接落在阅读位，不跑开场的俯冲推镜：
     静止进场时那段镜头从 z:-2600/tilt:58 慢慢爬回来，和 calm 的反向插值
     拧在一起，看起来就是先卡一下再弹正。开场运镜只在用户主动点播放时才有意义。 */
  S.calm = 1;
  requestAnimationFrame(t=>{ S.last=t; frame(t); });
  document.title=`OFD 阅读器 · ${doc.name}`;
  paintScriptLayer();
}

/* 空场：还没有正文。纸是空的，不建时间轴，也不跑帧循环（paint 依赖 beats/pages）。 */
function enterStandby(){
  __standby = true;
  S.doc = null;
  document.body.classList.add('stage-idle');
  document.body.classList.add('no-scenes');
  fitStage();
  const deck = $('#deck');
  if(deck){
    deck.innerHTML = '';
    const pg = document.createElement('section');
    pg.className = 'pg';
    pg.style.cssText = `width:${S.W}px;height:${S.H}px;left:${-S.W/2}px;top:${-S.H/2}px;visibility:visible`;
    pg.innerHTML = '<div class="sheet"></div><div class="fiber"></div><div class="back"></div>';
    deck.appendChild(pg);
  }
  const w = $('#world');
  if(w) w.style.transform = 'translate3d(0,0,0)';
  setPlaying(false);
  document.title = 'OFD 阅读器';
  if(!__dustOn) dust();
}

/* 画幅变了（窗口缩放 / 编排台开合）：整页重建并保持当前进度。
   毫米→像素的比例变了，坐标必须重算，不能只改 #stage 的宽度。 */
function refitStage(){
  if(!S.doc) return;
  /* 按进度比例保位，不用绝对毫秒：
     面板开合会改变纸宽 → 分页数变 → 总时长变。直接搬 T 会让进度漂，
     甚至一屁股坐到结尾（页数变少时 T 被 clamp 到 total，画面直接暂停）。 */
  const ratio = S.total ? S.T / S.total : 0;
  const playing = S.playing;
  fitStage(); renderPages(); buildCharRecords(); measure(); buildBlocks();
  S.pages.forEach(p=>p.chars.forEach(c=>{ if(!c.block){ c.fx=FX.body; c.kind='body'; c.i=0; c.n=1; } }));
  buildMarks();
  buildTimeline(); decorate(); buildCue(); buildTOC(); buildGauge();
  S.rpages=null;
  if(S.readerOpen){ buildReader(); }
  S.beatKey=''; S._hud=-1; S._clock=null; S._tocCur=-2;
  S.T=clamp(ratio*S.total, 0, S.total); resetAll(); paint();
  setPlaying(playing);
}
let _rsz=null;
addEventListener('resize', ()=>{
  clearTimeout(_rsz);
  _rsz=setTimeout(()=>{
    /* 空场也要跟着画幅重排：纸的大小是算出来的，不是 CSS 撑的 */
    if(!S.doc){ if(__standby) enterStandby(); return; }
    refitStage();
  }, 280);
});

/* 调试：把时间轴暴露出来，便于抓帧校验 */
window.__STAGE__=S;

/* ---------------- 对外接口（Vue 外壳专用） ----------------
   引擎内部仍是全局单例 S；外壳只通过这几个口子控制它，
   不再让外部代码直接摸 document.querySelector。 */
let __started = false;

/* 外部文档：由外壳在启动前塞进来（装置页的同一份正文排成的纸页）。
   没有就用站点自带的 doc.json —— 但那是另一份公文，只作离线兜底。 */
let __extDoc = null;
/* 生命周期标志：bind / dust 都是全局监听或自循环，重复调用会叠一份 */
let __bound = false;
let __dustOn = false;
let __standby = false;

export function setStageDoc(doc){
  if(!doc || !doc.pages || !doc.pages.length) return;
  __extDoc = doc;
  if(!__started) return;                     /* 还没启动：boot 会用它 */
  if(S.doc === doc) return;
  if(!S.doc){ bootDoc(doc); __standby = false; return; }   /* 空场第一次上纸 */
  rebuildWithDoc(doc);
}

/** 换一份文档重建舞台（保持播放状态） */
function rebuildWithDoc(doc){
  S.doc = doc;
  fitStage(); renderPages(); buildCharRecords(); measure(); buildBlocks();
  S.pages.forEach(p=>p.chars.forEach(c=>{ if(!c.block){ c.fx=FX.body; c.kind='body'; c.i=0; c.n=1; } }));
  buildMarks(); buildTimeline(); decorate(); buildCue(); buildTOC(); buildGauge();
  S.rpages = null;
  S.beatKey=''; S._hud=-1; S._clock=null; S._tocCur=-2;
  if(S.readerOpen){ buildReader(); }
  S.T = 0;
  resetAll(); paint();
  /* 换了一部新正文：只上纸，不自动起幕（统一手动） */
  setPlaying(false);
  document.title = 'OFD 阅读器 · ' + doc.name;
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

/** 路由切回时把舞台接回来（外壳用 KeepAlive 保住 DOM，引擎只暂停不销毁） */
export function resumeStage(){
  if(!S.doc) return;                      /* 空场：没什么可恢复的 */
  /* 统一手动：切回页面也不自动演，剧本在就摆着等人点播放 */
  try{ setPlaying(false); }catch{}
  const el = document.getElementById('scLayer'); if(el) el.style.display = '';
}

/** 右侧翻到「剧本」：停住画面但保留当前进度，切回来也不自己续演。
    和 resetStage 的区别是这里不 seek(0)、不清字 —— 用户只是去看幕表，
    回来应当还在刚才那一帧，而不是被拽回开头。 */
export function holdStage(){
  try{ setPlaying(false); }catch{}
}

/** 编排开始：把画面收回第一页并停演。
    这一步不是装饰 —— 点了「开始编排」却还在演上一轮的戏，用户没法判断
    眼前这场是旧结果还是新结果。先清场，新剧本到了再起幕。 */
export function resetStage(){
  if(!S.doc) return;
  S.T = 0;
  resetAll(); paint();
  setPlaying(false);
}

/** 外壳要求「演第 N 幕」：找到该幕的节拍再落定，找不到就从头演。
    比让外壳自己算时间轴可靠 —— 节拍是舞台在 buildTimeline 里排的。 */
export function playScene(n){
  if(!S.doc) return;
  const i = Math.max(0, (n|0));
  const beat = (S.beats||[]).find(x=>x.type==='scene' && x.no === i+1);
  S.T = Math.max(0, (beat ? beat.t0 : 0) + 8);
  S.auditionEnd = 0;                      /* 从头演是连续场，不受上次单幕试演终点影响 */
  resetAll(); paint(); setPlaying(true);
}

/** 定位到剧本对应的纸页，保持停播。 */
export function locateScene(n){
  const beat = (S.beats || []).find(x => x.type === 'scene' && x.no === n + 1);
  if (!beat) return;
  setPlaying(false);
  S.auditionEnd = 0;
  S.audition = 0;
  S.auditionScene = null;
  const pin = clamp(beat.page ?? 0, 0, Math.max(0, (S.pages || []).length - 1));
  S.T = beat.t0 + beat.dur;
  S.calm = 1;
  resetAll();
  /* pagePin 必须在 resetAll 之后再设：它末尾会把 pagePin 清成 null（把翻页权交还时间轴）。
     先设后清等于没锁页 —— 更隐蔽的是下面 S.pages[null] 直接 undefined，
     整段 forEach 静默跳过，剧本点一行只跳时间、纸上一个标记都不出现。 */
  S.pagePin = pin;
  paint();
  beat.glyphs.forEach((_, c) => c.el.classList.add('scene-located'));
}

/** 外壳要求「单幕试演」：只看这一条的效果。
    和 playScene 的区别：这里设了 auditionEnd，演到本幕尾帧就停，
    不会从这一幕一路演到片尾。画面停在该幕结束态，方便接着看下一行。 */
export function auditionScene(n){
  if(!S.doc) return;
  const i = Math.max(0, (n|0));
  const beat = (S.beats||[]).find(x=>x.type==='scene' && x.no === i+1);
  if(!beat) return;
  S.T = Math.max(0, beat.t0 - 40);        /* 从本幕起手前一点点开始，能看到完整落字 */
  resetAll();
  /* 锁页 + 阅读位：只看这一条的字效，纸和相机都不许动。
     pagePin 让 pageAt() 不再跟时间轴翻页；S.audition 让 calm 不回演出态。
     注意 setPlaying(true) 会清 pagePin/audition/终点，所以三个状态全在它之后设。 */
  setPlaying(true);
  S.pagePin = clamp(beat.page ?? 0, 0, Math.max(0,(S.pages||[]).length-1));
  S.audition = 1;
  /* 幕号用于装饰层，字形使用本幕独立的落点参数。 */
  S.auditionScene = i;
  S.auditionGlyphs = beat.glyphs;
  S.calm = 1;
  S.auditionEnd = beat.t0 + beat.dur;
  paint();                                /* 用刚锁定的页码重画一次，不等下一帧 */
}

/** 编排台开合后调用：纸按新画幅重排，不打断播放进度 */
export function refreshStageLayout(){ refitStage(); }

/* =========================================================================
   选字（改"这一幕演哪几个字"）
   以前 target 由 AI / 示例写死，用户只能看不能改。舞台上选比下拉里猜
   "第几段第几个字"直观：点到的字 → 扩到它所在的句子（太长退到逗号）。
   ========================================================================= */
let __pick = null;

function pickSheetPoint(x, y){
  const p = S.pages[S.actPage];
  if(!p || !p.sheet) return null;
  const r = p.sheet.getBoundingClientRect();
  if(!r.width || !r.height) return null;
  return { x:(x-r.left)*(S.W/r.width), y:(y-r.top)*(S.H/r.height) };
}
function pickCharNear(lx, ly){
  const p = S.pages[S.actPage];
  if(!p) return null;
  let best=null, bd=1e9;
  for(const c of p.chars){
    const dx=Math.max(c.x-lx, 0, lx-(c.x+c.w));
    const dy=Math.max(c.y-ly, 0, ly-(c.y+c.h));
    const d=dx*dx+dy*dy;
    if(d<bd){ bd=d; best=c; }
  }
  /* 离字太远算点空了：空白处乱点不该把一幕改到别处 */
  return (best && bd < 22*22) ? best : null;
}
function pickCharAtEvent(e){
  const pt=pickSheetPoint(e.clientX, e.clientY);
  return pt ? pickCharNear(pt.x, pt.y) : null;
}
/* 点到的字 → 它所在的句子。整句太长（>34 字）就退到逗号，只圈一个分句。 */
function pickSpan(t, i){
  const hard = ch => /[。；！？]/.test(ch);
  const soft = ch => /[，、：]/.test(ch);
  const walk = isEnd => {
    let s=i, e=i+1;
    while(s>0 && !isEnd(t[s-1])) s--;
    while(e<=t.length && !isEnd(t[e-1])) e++;
    return [s,e];
  };
  let [s,e]=walk(hard);
  if(e-s>34) [s,e]=walk(ch=>hard(ch)||soft(ch));
  return [s,e];
}
function pickClearHl(){
  document.querySelectorAll('.ch.pk-hl').forEach(el=>el.classList.remove('pk-hl'));
}
function pickHover(c){
  const b=c && c.block;
  if(!b || b.t==null) return;
  const [s,e]=pickSpan(b.t, c.i);
  pickClearHl();
  b.cw.slice(s,e).forEach(x=>x.el.classList.add('pk-hl'));
  if(__pick) __pick.span={b, s, e};
}
function endTargetPick(){
  if(!__pick) return;
  const p=__pick;
  __pick=null;
  window.removeEventListener('mousemove', p.onMove, true);
  window.removeEventListener('click', p.onClick, true);
  window.removeEventListener('keydown', p.onKey, true);
  if(p.hint && p.hint.parentNode) p.hint.parentNode.removeChild(p.hint);
  document.body.classList.remove('stage-picking');
  pickClearHl();
}

export function startTargetPick(si){
  if(!S.doc) return;
  endTargetPick();
  __pick = { scene: si|0, span: null };
  /* 先把纸翻到这一幕所在页并停住：选字必须在能看到目标的那一页上选，
     否则用户点到的永远是"当前页"的字，等于把幕挪到了别处。 */
  const beat=(S.beats||[]).find(b=>b.type==='scene' && b.no===(si|0)+1);
  if(beat){
    S.pagePin = clamp(beat.page ?? 0, 0, Math.max(0,(S.pages||[]).length-1));
    setPlaying(false);
    paint();
  }
  document.body.classList.add('stage-picking');
  const host = document.getElementById('stage') || document.body;
  const hint = document.createElement('div');
  hint.className='pickbar';
  hint.innerHTML = '<b>选字</b>在纸上点一句，第 ' + ((si|0)+1) + ' 幕就演那一句<em>Esc 取消</em>';
  host.appendChild(hint);
  __pick.hint = hint;

  __pick.onMove = e => {
    const c = pickCharAtEvent(e);
    if(!c){ pickClearHl(); if(__pick) __pick.span=null; return; }
    pickHover(c);
  };
  __pick.onClick = e => {
    const c = pickCharAtEvent(e);
    if(!c) return;
    e.preventDefault(); e.stopPropagation();
    const b=c.block, [s,e2]=pickSpan(b.t||'', c.i);
    const text=String(b.t||'').slice(s,e2).trim();
    /* 版块 → 文档段落号：编排台的 scene.p 用的是段落号，不是版块号 */
    const refs=(S.doc && S.doc.blocks) || [];
    const ref=refs.find(r=> (r.segIds||[]).includes(c.seg.dataset.id));
    const sceneNo=__pick ? __pick.scene : 0;
    const p=ref ? ref.p : null;
    endTargetPick();
    if(!text || p==null) return;
    try{ window.dispatchEvent(new CustomEvent('xiyue:target-picked', { detail:{ scene:sceneNo, p, text } })); }catch(err){}
  };
  __pick.onKey = e => { if(e.key==='Escape') endTargetPick(); };

  window.addEventListener('mousemove', __pick.onMove, true);
  window.addEventListener('click', __pick.onClick, true);
  window.addEventListener('keydown', __pick.onKey, true);
}
export function cancelTargetPick(){ endTargetPick(); }

export function openReaderMode(){ const b=document.querySelector('#btnRead'); if(b) b.click(); }
export function closeReaderMode(){ const b=document.querySelector('#btnBack'); if(b) b.click(); }

/* ---------------- 编排层 ----------------
   装置页跑完编排后，剧本存在 store 里。舞台若不知道它，
   就成了「同一份纸、却和编排毫无关系」的另一场演出。
   这里把每一幕落到纸上的具体段落：可看、可读理由、可跳转。
   ------------------------------------------------------------------ */
/* 剧本签名：同一条链路会被调用多次（挂载、激活、刷新恢复），
   同一份剧本不该把正在演的演出打回开头。 */
let __scenesSig = '';

export function setStageScenes(list){
  const next = Array.isArray(list) ? list.slice() : [];
  const sig = JSON.stringify(next.map(s => [s.p, s.skill, s.target, s.dur, s.intensity, s.tag, s.why]));
  const same = sig === __scenesSig;
  __scenes = next;
  if (same && S.doc && S.beats && S.beats.length) return;

  __scenesSig = sig;
  /* 幕表变了就要重建时间轴：applyScenes 改的是"哪些字怎么演"，
     不重建的话新剧本只能出现在浮层列表里，纸上还是上一版。 */
  if(S.doc && S.beats && S.beats.length){
    try {
      buildTimeline();
      /* 新剧本是新的一场：回到第一页第一次落字。
         不归零会停在上一份剧本的翻页中段 —— 纸斜在屏幕边上，像排版坏了。 */
      S.T = 0;
      resetAll();
      /* 剧本换好只是摆纸：直接落在阅读位，不播放开场俯冲，避免进场那一下卡顿 */
      S.calm = 1;
      paint();
      /* 剧本换好了也只更新纸面：起幕由用户点播放决定，不自动演 */
      if(!S.readerOpen) setPlaying(false);
    } catch(e) { /* 舞台还没就绪，boot 会再建一次 */ }
  }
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

let __readingSheet = null;

function publishReadingSheet() {
  const sheet = S.readerOpen ? S.rpages?.[S.rCur ?? 0]?.pg.querySelector('.sheet')
    : S.playing && !S.audition ? null : S.pages?.[S.actPage]?.sheet;
  // 以纸面节点判重。同页动画帧不通知 Vue，重排替换纸面时才重建挂点。
  if ((sheet ?? null) === __readingSheet) return;
  __readingSheet?.querySelectorAll('.reading-annotated').forEach(el => {
    el.classList.remove('reading-annotated', 'anno-end', 'anno-hot');
    el.removeAttribute('data-anno');
    el.removeAttribute('data-anno-kind');
  });
  /* 换纸 = 记号全部作废：悬停卡还开着就会指向一张已经不在的纸 */
  if (__hoverKey) dropTip();
  __readingSheet?.querySelectorAll('.reading-term,.has-badge').forEach(el => {
    el.classList.remove('reading-term', 'has-badge');
    el.removeAttribute('data-lv');
    el.removeAttribute('data-term');
  });
  __readingSheet = sheet ?? null;
  window.dispatchEvent(new Event('xiyue:reading-sheet'));
  /* 换页 = 换了一张克隆纸，角标和句高亮都得在新纸上重画。
     放在这里而不是交给 Vue：Vue 只知道「纸变了」，不知道每个字现在排在哪。 */
  paintReaderTerms();
  /* 批注也一样：进阅读器时点记号的那几个字，在克隆页上是新节点，
     不按最后一份 notes 重画，读的时候就没有"这一句我标过"。 */
  if (sheet && S.readerNotes && S.readerNotes.length) markReadingText(S.readerNotes);
}

function readingSegments(ref, page, sheet = page.sheet) {
  // 全屏阅读使用纸面的克隆，保留段落的排版 ID，但字形节点需要从克隆页取。
  return ref.segIds.flatMap(id => sheet === page.sheet
    ? page.charMap.get(page.index + '|' + id) || []
    : [...sheet.querySelectorAll('.seg[data-id="' + CSS.escape(id) + '"] .ch')]);
}

/** 原位批注锚点跟随当前纸页的真实字形位置。 */
export function getReadingSheet() {
  const reader = !!S.readerOpen;
  const page = S.pages?.[reader ? S.rCur ?? 0 : S.actPage];
  const sheet = __readingSheet;
  if (!page || !sheet) return null;
  const points = (S.doc?.blocks || []).flatMap(ref => {
    const chars = readingSegments(ref, page, sheet);
    const first = chars[0];
    if (!first) return [];
    return [{ p: ref.p, top: first.parentElement.offsetTop, text: chars.map(el => el.textContent).join('') }];
  });
  return { page: page.index, sheet, reader, points };
}

/**
 * 该在哪几张纸上画阅读痕迹。
 *
 * 舞台态只有一张（当前页）；阅读器里是**全部页**：
 * 双页模式下并排的两页都是"正在读的纸"，只画当前页会让左页有记号、右页没有，
 * 翻到下一页记号又整片消失 —— 看起来像功能时灵时不灵。
 */
function noteSheets() {
  if (!S.readerOpen) {
    const page = S.pages?.[S.actPage];
    return page && __readingSheet ? [{ page, sheet: __readingSheet }] : [];
  }
  return (S.rpages || []).flatMap((r, i) => {
    const page = S.pages?.[i];
    const sheet = r.pg && r.pg.querySelector('.sheet');
    return page && sheet ? [{ page, sheet }] : [];
  });
}

export function markReadingText(notes) {
  S.readerNotes = Array.isArray(notes) ? notes : [];
  const targets = noteSheets();
  if (!targets.length) return;
  for (const t of targets) {
    t.sheet.querySelectorAll('.reading-annotated').forEach(el => {
      el.classList.remove('reading-annotated', 'anno-end', 'anno-hot');
      el.removeAttribute('data-anno');
      el.removeAttribute('data-anno-kind');
    });
  }
  /* 悬停卡要读的东西：批注的类别、手写内容、原句。
     只靠 data-anno 存 id，正文节点上不带长文本 —— 纸页会被整套克隆，
     字符串挂在 dataset 里等于每页复制一份。 */
  S.readerAnnos = new Map();
  bindReadingHover();
  const refs = new Map((S.doc?.blocks || []).map(ref => [ref.p, ref]));
  for (const { p, terms, annos } of notes) {
    const ref = refs.get(p);
    if (!ref) continue;
    /* 一段可以跨两页。原来只取「起始页」那张纸，落在下一页的那半句就没处可画 ——
       表现是「同一段上的批注，有的有记号、有的没有」，翻到下一页更是一个都不剩。
       这里对每张纸各取该段在当前页上的字位，谁找得到就在谁上面画。 */
    for (const { page, sheet } of targets) {
      if (page.index < ref.page) continue;
      const chars = readingSegments(ref, page, sheet);
      if (!chars.length) continue;
      const text = chars.map(el => el.textContent).join('');
      for (const term of terms || []) {
        const at = text.indexOf(term);
        if (at >= 0) chars.slice(at, at + term.length).forEach(el => el.classList.add('reading-annotated'));
      }
      /* 手动批注带段内偏移：同一句话在一段里出现两次时，只标人选中的那一处。
         偏移对不上（正文改过、或跨了排版）再退回按原文找第一处。 */
      for (const a of annos || []) {
        if (!a || !a.quote) continue;
        let at = (a.start >= 0 && text.slice(a.start, a.start + a.quote.length) === a.quote)
          ? a.start : text.indexOf(a.quote);
        let len = a.quote.length;
        if (at < 0 && len > 6) {
          /* 整句被排版切到两张纸上时，整句 indexOf 一定落空。
             退到前半截：记号画在这句话断行的地方，比整条批注凭空消失好。 */
          at = text.indexOf(a.quote.slice(0, 6));
          if (at >= 0) len = Math.max(1, Math.min(len, text.length - at));
        }
        if (at < 0) continue;
        const span = chars.slice(at, at + len);
        for (const el of span) {
          el.classList.add('reading-annotated');
          if (a.id) el.dataset.anno = a.id;
        }
        /* 记号只画在词尾：一段里批三处，三个记号要落在三句话各自的末尾 */
        const last = span[span.length - 1];
        if (last && a.id) {
          last.classList.add('anno-end');
          last.dataset.annoKind = a.kind || 'note';
        }
        if (a.id) S.readerAnnos.set(a.id, a);
      }
    }
  }
}

/* =========================================================================
   阅读增强：术语角标 + 产物句子级定位
   ========================================================================= */

let __termBound = false;

/** 术语列表由右栏产物面板推下来；这里只负责画在当前这张纸上。 */
export function markTerms(list) {
  S.readerTerms = Array.isArray(list) ? list.filter(t => t && t.anchor) : [];
  bindReadingHover();
  if (!__termBound) {
    __termBound = true;
    const host = $('#reader');
    if (host) {
      /* 角标是伪元素，点不到伪元素本身，所以命中判定挂在 .ch 上。
         派事件时把词条本体一起带上：阅读器里没有产物面板，收到就能就地出释义卡；
         编排台的「产物」页只按 id 高亮，不用再查一次。 */
      host.addEventListener('click', e => {
        const el = e.target && e.target.closest ? e.target.closest('.ch.has-badge') : null;
        if (!el || !el.dataset.term) return;
        const id = el.dataset.term;
        const note = (S.readerTerms || []).find(t => t.id === id) || {};
        window.dispatchEvent(new CustomEvent('xiyue:term', {
          detail: { ...note, id, x: e.clientX, y: e.clientY },
        }));
      });
    }
  }
  paintReaderTerms();
}

/* =========================================================================
   悬停提示（批注 / 术语）
   -------------------------------------------------------------------------
   纸上只留一枚记号：纸是用来读的，把批注正文压在字上就不是阅读器了。
   悬停才把「这条写了什么」就近摊开 —— 位置即语义，不用去右栏对着找。
   只监听 mouseover 不监听 mouseout：从字移到纸面空白时 target 变成 .sheet，
   拿不到 .ch 就等于"离开了"，一条路径收掉两种离开方式（移开 / 移到别处）。
   ========================================================================= */

let __hoverKey = '';
let __hoverBound = false;
let __hotEl = null;

function dropTip() {
  __hoverKey = '';
  if (__hotEl) { __hotEl.classList.remove('anno-hot'); __hotEl = null; }
  window.dispatchEvent(new CustomEvent('xiyue:tip', { detail: null }));
}

function bindReadingHover() {
  if (__hoverBound) return;
  __hoverBound = true;
  document.addEventListener('mouseover', e => {
    const el = e.target && e.target.closest ? e.target.closest('.ch') : null;
    const key = el ? (el.dataset.anno || el.dataset.term || '') : '';
    if (!key) {
      if (__hoverKey) dropTip();
      return;
    }
    /* 同一个记号内部逐字移动会连发 mouseover：不判重会把卡片反复重建 */
    if (key === __hoverKey) return;
    const sheet = el.closest('.sheet');
    if (!sheet) return;
    __hoverKey = key;
    if (__hotEl) __hotEl.classList.remove('anno-hot');
    __hotEl = null;

    let detail = null;
    if (el.dataset.anno) {
      /* 舞台页的页边卡片已经把这条批注摊开了（SpatialReading 的 page-annotations），
         再弹一张悬停卡就是同一句话说两遍。记号 + 悬停只属于"要干净纸面"的阅读态。 */
      if (!S.readerOpen) { dropTip(); return; }
      const a = S.readerAnnos && S.readerAnnos.get(el.dataset.anno);
      const mark = sheet.querySelector('.ch.anno-end[data-anno="' + CSS.escape(key) + '"]');
      if (a) {
        __hotEl = mark;
        detail = { type: 'anno', id: a.id, kind: a.kind || 'note', label: a.label || '', text: a.text || '', quote: a.quote || '', p: a.p };
      }
    } else {
      const t = (S.readerTerms || []).find(x => x.id === key);
      const mark = sheet.querySelector('.ch.has-badge[data-term="' + CSS.escape(key) + '"]');
      if (t) {
        __hotEl = mark;
        detail = { type: 'term', term: t.term, gloss: t.gloss, source: t.source, level: t.level, policySource: t.policySource || '' };
      }
    }
    if (!detail) return;
    const r = (__hotEl || el).getBoundingClientRect();
    const page = sheet.getBoundingClientRect();
    __hotEl?.classList.add('anno-hot');
    /* 卡片不进正文栏：贴纸页右缘（双页时正好落在两页之间的空档），
       放不下再翻到纸的左缘。贴着记号往右摊会盖住后两行字 —— 预览也不该挡读。 */
    detail.pr = page.right;
    detail.pl = page.left;
    detail.y = r.top;
    detail.bottom = r.bottom;
    window.dispatchEvent(new CustomEvent('xiyue:tip', { detail }));
  });
  /* 滚走 / 翻页 / 换纸时纸面会重建，不主动收起就会留一张卡片指向已经不在的字 */
  window.addEventListener('scroll', () => { if (__hoverKey) dropTip(); }, true);
}

function paintReaderTerms() {
  const terms = S.readerTerms || [];
  const targets = noteSheets();
  if (!targets.length) return;
  for (const t of targets) {
    t.sheet.querySelectorAll('.reading-term,.has-badge').forEach(el => {
      el.classList.remove('reading-term', 'has-badge');
      el.removeAttribute('data-lv');
      el.removeAttribute('data-term');
    });
  }
  if (!terms.length) return;
  const refs = new Map((S.doc?.blocks || []).map(ref => [ref.p, ref]));
  for (const t of terms) {
    const ref = refs.get(t.anchor.p);
    if (!ref) continue;
    const q = t.anchor.quote || t.term || '';
    if (!q) continue;
    /* 与批注同一套：段落跨页时，词可能整个落在下一页，只认起始页就永远画不出来 */
    for (const { page, sheet } of targets) {
      if (page.index < ref.page) continue;
      const chars = readingSegments(ref, page, sheet);
      if (!chars.length) continue;
      const text = chars.map(el => el.textContent).join('');
      let at = -1;
      if (typeof t.anchor.start === 'number' && text.slice(t.anchor.start, t.anchor.start + q.length) === q) {
        at = t.anchor.start;
      }
      if (at < 0) at = text.indexOf(q);
      let qlen = q.length;
      if (at < 0 && q.length > 4) {
        /* 同批注：词被拆到两页时，标出在本页的那半截并保留角标 */
        at = text.indexOf(q.slice(0, 4));
        if (at >= 0) qlen = Math.max(1, Math.min(qlen, text.length - at));
      }
      if (at < 0) continue;
      chars.slice(at, at + qlen).forEach(el => {
        el.classList.add('reading-term');
        /* 整词都带 id：悬停落在词的任何一个字上都算"停在这个词上"，
           只认首字的话，词尾那半个字就是块死区。 */
        el.dataset.term = t.id;
      });
      const first = chars[at];
      if (first) {
        first.classList.add('has-badge');
        first.dataset.lv = t.level || 'L2';
        first.dataset.term = t.id;
      }
    }
  }
}

/**
 * 产物条目 → 纸上那一句。
 *
 * 只标句不聚焦段：聚焦会把右栏切成「当前段」，而产物面板此时正挂在「要点」页 ——
 * 用户点的是清单里的一条，不该顺手把他正在看的清单换掉。
 * 滚动交给这里，因为 locateParagraph 只保证「这一段在视野里」，句子可能在段尾。
 */
export function focusReadingSpan(p, start, len, quote) {
  const ref = (S.doc?.blocks || []).find(b => b.p === p);
  if (!ref) return;
  const target = S.readerOpen
    ? S.rpages?.[ref.page]?.pg.querySelector('.sheet')
    : S.pages?.[ref.page]?.sheet;
  const sheet = target || __readingSheet;
  if (!sheet) return;
  sheet.querySelectorAll('.reading-focus').forEach(el => el.classList.remove('reading-focus'));
  const chars = readingSegments(ref, S.pages[ref.page], sheet);
  if (!chars.length) return;
  const text = chars.map(el => el.textContent).join('');
  let at = -1;
  if (typeof start === 'number' && start >= 0 && quote && text.slice(start, start + len) === quote) at = start;
  if (at < 0 && quote) at = text.indexOf(quote);
  if (at < 0) at = 0;
  const span = chars.slice(at, at + (len || 1));
  span.forEach(el => el.classList.add('reading-focus'));
  const first = span[0];
  // 仅在全屏阅读器内滚动；演示舞台的书页位置固定，不能 scrollIntoView 否则会把书页顶到顶栏下方遮挡
  if (S.readerOpen && first) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/**
 * 当前纸面上被选中的那段文字 —— 手动批注的入口。
 *
 * 只认"起点在当前纸面里"的选区，并且只取起点所在那一段：
 * 批注是按段落存的，跨段选择如果整段收下，卡片就不知道该挂在哪一段。
 * 返回的 start / len 是段内字符偏移，用来把批注标回同一处（同段有重复句时才分得清）。
 */
export function readingSelection() {
  const sel = typeof getSelection === 'function' ? getSelection() : null;
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const reader = !!S.readerOpen;
  /* 纸面从选区自己身上找，不信任 __readingSheet 缓存：
     双页模式下那张缓存可能还指着左边一页，用户在右边那张纸上选字，
     就被判成「选区不在纸上」，浮条永远不出来 —— 翻过页之后尤其容易出现。
     向上最近的 .sheet 才是选区真正落在的那张纸。 */
  const startNode = range.startContainer;
  const root = startNode.nodeType === 1 ? startNode : startNode.parentElement;
  if (!root || !root.closest) return null;
  const sheet = root.closest('.sheet');
  if (!sheet) return null;
  let page = null;
  if (S.rpages && S.rpages.length) {
    /* 阅读器里纸是克隆的，只能按「克隆页包含它」反查是第几页 */
    const at = S.rpages.findIndex(r => r.pg.contains(sheet));
    if (at >= 0) page = S.pages[at];
  }
  if (!page) page = S.pages?.find(p => p.sheet === sheet);
  if (!page) page = S.pages?.[reader ? S.rCur ?? 0 : S.actPage];
  if (!page) return null;
  const refs = (S.doc && S.doc.blocks) || [];
  for (const ref of refs) {
    const chars = readingSegments(ref, page, sheet);
    if (!chars.length) continue;
    let s = -1, e = -1;
    for (let i = 0; i < chars.length; i++) {
      if (!range.intersectsNode(chars[i])) continue;
      if (s < 0) s = i;
      e = i;
    }
    if (s < 0) continue;
    const text = chars.map(el => el.textContent).join('');
    const quote = text.slice(s, e + 1);
    if (!quote.trim()) continue;
    /* 偏移按"整段"记，不是按"这一页看得见的那截"：
       跨页段落在下一页接着排，若只存页内偏移，换页后这条批注就指到别处。
       ref.t 是整段原文；页内那截在段里的位置由它反查。对不上就退回页内偏移，
       批注照样能按原文找回来。 */
    const head = text.slice(0, Math.min(12, text.length));
    const base = typeof ref.t === 'string' ? ref.t.indexOf(head) : -1;
    return { p: ref.p, start: base >= 0 ? base + s : s, len: quote.length, quote, page: ref.page };
  }
  return null;
}

/** 切换章节时展示原来的纸页，章节标题仍用排版映射定位。 */
export function locateParagraph(p){
  const ref = S.doc?.blocks?.find(b => b.p === p);
  if (!ref || !S.pages?.length) return;
  if (S.readerOpen) {
    const previous = S.rCur ?? 0;
    const target = S.rpages?.[ref.page]?.pg.querySelector('.sheet');
    if (!target) return;
    $('#rstack').querySelectorAll('.scene-located').forEach(el => el.classList.remove('scene-located'));
    const chars = readingSegments(ref, S.pages[ref.page], target);
    chars.forEach(el => el.classList.add('scene-located'));
    S.rCur = ref.page;
    $('#rpage').textContent = (ref.page + 1) + ' / ' + S.rpages.length;
    publishReadingSheet();
    /* 定位到一段 = 也就把这一段钉住：目录跳章节、批注跳原句都走这里，
       不另设"定位但不聚焦"的入口 —— 那会让同一次点击有两种说法。
       滚动交给 focusParagraph：它按"节"取位置，不会把行送到视口边缘外。 */
    if (!focusParagraph(p, { instant: previous !== ref.page })) {
      if (chars.length) chars[0].scrollIntoView({ block: 'center', behavior: 'instant' });
      else rScrollTo(ref.page, false);
    }
    animatePageArrival(S.rpages[ref.page].pg, previous, ref.page);
    return;
  }
  // 目录导航直接切到真实纸页，避免纹理重绘和 WebGL 上下文创建阻塞点击。
  S.pages.forEach(page => page.chars.forEach(c => c.el.classList.remove('scene-located')));
  setPlaying(false);
  S.audition = 0;
  S.auditionEnd = 0;
  S.auditionScene = null;
  S.calm = 1;
  S.pagePin = ref.page;
  stageGoto(ref.page);
  readingSegments(ref, S.pages[ref.page]).forEach(el => el.classList.add('scene-located'));
  focusParagraph(p, { scroll: false });
}

function paintScriptLayer(){
  /* 没有剧本 = 还没排：幕号、字幕、目标年仪表这些"演出读数"不该出现在纸上，
     否则一张静止的纸也会被读成"正在演"。有剧本才把它们放回来。 */
  document.body.classList.toggle('no-scenes', !__scenes.length);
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
        /* 跳到这一幕自己的开演时刻（不是段落开头）：幕是在段落开演 0.2s 后才落字的，
           跳到段首会看到"还没演"的一瞬。找不到该幕的节拍再退回段首。 */
        const e = S.beats.find(x => x.type === 'scene' && x.no === i + 1);
        S.T = Math.max(0, (e ? e.t0 : (b.t0 || 0)) + 8);
        resetAll();
        paint();
      });
    }
    list.appendChild(row);
  });
}

export const stageState = S;

