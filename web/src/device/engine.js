import { parseGongwen, DEFAULT_DOC_TEXT } from "@/lib/gongwen"
import { EFFECTS as SKILLS, EFFECT_MAP, CAT_COLOR as CAT_COLOR_MAP, MARK_IDS } from "@/lib/effects"
import { shortcutBlocked } from "@/lib/keys"
const parseDoc = parseGongwen
const SAMPLE_DOC = DEFAULT_DOC_TEXT

/* ============================================================
   OFD 阅读器 Demo
   1. 技能注册表（Skill 封装层）
   2. 版式文档模型（模拟 OFD 页）
   3. 智能体编排（离线规则引擎 / 可切换大模型）
   4. 播放引擎（时序 + 特效渲染器）
   5. 交互（选中段落、滑杆调参、自然语言微调、导出）
   ============================================================ */
  /* ---------------------------------------------------------
     一、技能注册表
     目录本身在 lib/effects.ts —— 编排台、3D 舞台、技能库共用同一份。
     以前"纸上有痕迹、库里查不到"（那枚「阅」章）就是因为目录不全。
     kind: char 改字怎么动 / mark 改纸上留下什么
     level: text 整段 / char 逐字 / num 数字
     --------------------------------------------------------- */
  const SKILL_MAP = EFFECT_MAP;
  const CHAR_SKILLS = new Set(['rotate3d', 'typewriter', 'wave', 'decode']);

  /* ---------------------------------------------------------
     二、文档正文（由用户载入；无任何内置示例数据）
     --------------------------------------------------------- */
  // 每行一段：按原文特征识别标题/文号/主送/小标题/条目/落款/日期，不注入任何内容。
  let BLOCKS = [];   // 当前文档；样例仅作输入演示，剧本一律来自后台模型



  const sealSvg = (name) => `
  <svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">
    <defs><path id="sealArc" d="M60,14 a46,46 0 1,1 -0.1,0" fill="none"/></defs>
    <circle cx="60" cy="60" r="52" fill="none" stroke="#C0392B" stroke-width="3.2" opacity=".85"/>
    <circle cx="60" cy="60" r="45" fill="none" stroke="#C0392B" stroke-width="1" opacity=".55"/>
    <text font-size="8.4" fill="#C0392B" letter-spacing="1.6" font-family="Songti SC,SimSun,serif">
      <textPath href="#sealArc" startOffset="2%">${esc(name || '文档专用章')}</textPath>
    </text>
    <polygon points="60,38 64.2,50.6 77.5,50.9 67,58.9 70.9,71.6 60,63.9 49.1,71.6 53,58.9 42.5,50.9 55.8,50.6"
      fill="#C0392B" opacity=".9"/>
    <text x="60" y="88" text-anchor="middle" font-size="7.6" fill="#C0392B" font-family="Songti SC,SimSun,serif" letter-spacing="1.2">专用章</text>
  </svg>`;

  const state = {
    role: 'officer',
    scenes: [],
    jobId: '',          // 本次编排对应的后端 job；对话微调（AI 继续修改）挂在这个 job 上
    cursor: -1,
    playing: false,
    runId: 0,
    speed: 1,
    total: 0,
    t0: 0,
    raf: 0,
    voice: false,
    ambient: false,
    selected: -1,
    /* 编排台：对话是主视图，剧本是同一份数据的结构视图 */
    chat: [],
    pipe: { head: '待命', seg: null, llm: null, check: null },
    runMsg: -1,        // 正在进行的那条回复在 chat 里的下标
    openScene: -1,     // 剧本列表里展开调参的那一行
    aiDraft: {},       // 每一幕下方「让 AI 重编」输入框的草稿：重绘列表时不能丢
    aiBusy: -1,        // 正在等模型的那一幕（按钮置灰，避免连点重复提交）
    pane: 'chat',
    unread: false,
    docRaw: '',
    // 编排与模型调用都在后台（xiyue-agent）。浏览器这一侧不持有任何密钥，
    // base 留空表示同源；用 file:// 直接打开时才回落到本机服务地址。
    svc: {
      base: location.protocol === 'file:' ? 'http://127.0.0.1:8099' : '',
      available: false,
      engine: 'auto',
      provider: 'off',
      model: '',
      skills: 0,
      capSchema: null,
      capabilities: null,
      capProfile: 'full'
    }
  };

  const apiUrl = path => state.svc.base + path;

  /* ---------------------------------------------------------
     三、工具函数
     --------------------------------------------------------- */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  /* ---------------------------------------------------------
     纸面 / 面板两种宿主
     编排台要搬进 3D 剧场当右栏，那里没有 #doc / #btnPlay / #caption。
     纸面专属的查询一律走 P()：不在纸页宿主时返回一个游离节点，
     赋值与 classList 都落空，不必给几十处调用逐个加 null 判断。
     --------------------------------------------------------- */
  const inPaper = () => !!document.getElementById('doc');
  const VOID = document.createElement('div');
  const P = (sel) => (inPaper() ? document.querySelector(sel) : VOID);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const pad = n => String(n).padStart(2, '0');

  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  /* ---------------------------------------------------------
     四、渲染版式文档
     --------------------------------------------------------- */
  function renderDoc() {
    if (!inPaper()) return;
    const doc = P('#doc');
    if (!BLOCKS.length) {
      doc.innerHTML = '<div class="paper-empty"><div><b>还没有正文</b>到「工作台」载入文档，再回来编排</div></div>';
      return;
    }
    doc.innerHTML = BLOCKS.map((b, i) => {
      switch (b.k) {
        case 'redhead': return `<div class="redhead fx-para" data-idx="${i}">${esc(b.t)}</div><div class="redline"></div>`;
        case 'docno':   return `<div class="docno fx-para" data-idx="${i}"><span>${esc(b.l)}</span><span>${esc(b.r)}</span></div>`;
        case 'title':   return `<h1 class="fx-para" data-idx="${i}">${esc(b.t)}</h1>`;
        case 'addr':    return `<p class="addr fx-para" data-idx="${i}">${esc(b.t)}</p>`;
        case 'h2':      return `<p class="h2 fx-para" data-idx="${i}">${esc(b.t)}</p>`;
        case 'item':    return `<p class="item fx-para" data-idx="${i}">${esc(b.t)}</p>`;
        case 'sign':    return `<div class="sign-wrap" style="position:relative"><div class="seal" id="seal">${sealSvg(b.t)}</div><p class="sign fx-para" data-idx="${i}">${esc(b.t)}</p></div>`;
        case 'date':    return `<p class="sign date fx-para" data-idx="${i}" style="margin-top:0">${esc(b.t)}</p>`;
        default:        return `<p class="fx-para" data-idx="${i}">${esc(b.t)}</p>`;
      }
    }).join('');
    $$('.fx-para', doc).forEach(el => { el.dataset.raw = el.innerHTML; });
    fitTitle();
  }

  /* 标题不许把词拆开。
     「关于开展全市饮用水水源地安全隐患大排查专项行动的通知」在 23px 下比版心宽一点点，
     浏览器会在「安 / 全隐患」之间断行 —— 公文标题断在词中间是最扎眼的排版错误。
     办法不是硬断，而是先按版心把字号收到能一行放下（23 → 15px）；
     真的窄到一行放不下时才交给 text-wrap:balance 均分，此时至少两行等长。 */
  let titleRO = null;
  function fitTitle() {
    const h = P('#doc h1');
    if (!h) return;
    h.style.whiteSpace = 'nowrap';
    h.style.fontSize = '23px';
    const avail = () => h.clientWidth * 0.97;
    const lineCount = () => {
      const r = document.createRange();
      r.selectNodeContents(h);
      return [...r.getClientRects()].filter(x => x.width > 2).length;
    };
    let fs = 23;
    while (fs > 15 && (h.scrollWidth > avail() || lineCount() > 1)) {
      fs -= 0.5;
      h.style.fontSize = fs.toFixed(1) + 'px';
    }
    if (fs <= 15 && h.scrollWidth > avail()) {
      /* 一行确实放不下：放开换行，改成两行均分 */
      h.style.whiteSpace = '';
      h.style.fontSize = '18px';
    }
    if (!titleRO && window.ResizeObserver) {
      titleRO = new ResizeObserver((es) => {
        const w = Math.round(es[0].contentRect.width);
        if (titleRO._w === w) return;   /* 字号变化会改高度，别让它反过来再触发一次 */
        titleRO._w = w;
        fitTitle();
      });
      titleRO._w = Math.round(P('#doc').clientWidth);
      titleRO.observe(P('#doc'));
    }
  }

  function blockText(i) { return BLOCKS[i] ? BLOCKS[i].t || BLOCKS[i].l || '' : ''; }

  function paraEl(i) { return $(`.fx-para[data-idx="${i}"]`); }

  function clearFx(el) {
    if (!el) return;
    if (el.dataset.raw != null) el.innerHTML = el.dataset.raw;
    el.classList.remove('is-active');
    Array.from(el.classList).forEach(c => { if (c.startsWith('fx-') && c !== 'fx-para') el.classList.remove(c); });
    el.style.removeProperty('--fx-dur');
  }


  /* 把段落中的目标文本包成 fx-target；失败则退回整段 */
  function wrapTarget(p, target) {
    if (!target) return p;
    const raw = p.dataset.raw != null ? p.innerHTML : p.innerHTML;
    const text = p.textContent;
    const at = text.indexOf(target);
    if (at < 0) return p;
    p.innerHTML =
      esc(text.slice(0, at)) +
      '<span class="fx-target">' + esc(target) + '</span>' +
      esc(text.slice(at + target.length));
    return $('.fx-target', p) || p;
  }

  /* 逐字拆分（保留空格宽度） */
  function splitChars(host, stagger) {
    const text = host.textContent;
    host.textContent = '';
    const frag = document.createDocumentFragment();
    Array.from(text).forEach((ch, i) => {
      const s = document.createElement('span');
      s.className = 'char';
      s.textContent = ch === ' ' ? '\u00A0' : ch;
      s.style.setProperty('--i', i);
      s.style.animationDelay = Math.round(i * stagger) + 'ms';
      frag.appendChild(s);
    });
    host.appendChild(frag);
    return $$('.char', host);
  }

  /* 数字滚动 */
  function animateNumbers(host, dur) {
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      if (/\d/.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode);
    }
    nodes.forEach(node => {
      const txt = node.nodeValue;
      const m = txt.match(/(\d+(?:\.\d+)?)/);
      if (!m) return;
      const target = parseFloat(m[1]);
      const dec = (m[1].split('.')[1] || '').length;
      const start = performance.now();
      const span = document.createElement('span');
      span.className = 'num';
      const before = document.createTextNode(txt.slice(0, m.index));
      const after = document.createTextNode(txt.slice(m.index + m[1].length));
      span.textContent = '0';
      node.parentNode.insertBefore(before, node);
      node.parentNode.insertBefore(span, node);
      node.parentNode.insertBefore(after, node);
      node.parentNode.removeChild(node);
      const step = now => {
        const t = Math.min(1, (now - start) / dur);
        const e = 1 - Math.pow(1 - t, 3);
        span.textContent = (target * e).toFixed(dec);
        if (t < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  /* 乱码解译 */
  function decodeText(host, dur) {
    const pool = '░▒▓▚▞◇◆◈※§¶＃＊＠％＆';
    const chars = $$('.char', host);
    if (!chars.length) return;
    const t0 = performance.now();
    const timer = setInterval(() => {
      const t = (performance.now() - t0) / dur;
      chars.forEach((c, i) => {
        if (t > (i / chars.length) * 0.9) return;
        c.textContent = pool[Math.floor(Math.random() * pool.length)];
      });
      if (t >= 1) {
        clearInterval(timer);
        chars.forEach((c, i) => { c.textContent = c.dataset.final || c.textContent; });
      }
    }, 45);
    chars.forEach(c => { c.dataset.final = c.textContent; });
  }

  /* ---------------------------------------------------------
     五、文档要素抽取（离线规则引擎，模拟垂直模型）
     --------------------------------------------------------- */
  const ELEMENT_RULES = [
    { key:'数据', re:/\d[\d.,]*\s*(?:万)?(?:%|公里|年|个月|天|次|人|项|个|小时)/g },
    { key:'时限', re:/\d{2,4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日(?:\s*前)?|每周[一二三四五六日]\s*\d{1,2}:\d{2}|\d+\s*个月内/g },
    { key:'主体', re:/市[城市运行管理住房和城乡建设]{2,10}局?|各区政府|主要负责同志|第一责任人/g },
    { key:'风险', re:/隐患|风险|严禁|追责|问责|瞒报|漏报|事故|堵塞|泄漏/g },
    { key:'任务', re:/重点排查|建立|核查|报送|落实|开展|完成/g }
  ];

  function analyzeDoc() {
    const full = BLOCKS.map(b => b.t || '').join('\n');
    const hit = {};
    ELEMENT_RULES.forEach(r => {
      const m = full.match(r.re) || [];
      hit[r.key] = Array.from(new Set(m));
    });
    const type = /通知|通报|决定|意见|报告|请示|函/.test(BLOCKS[0] ? BLOCKS[0].t : '') ? '行政文书' : '通用文书';
    const counts = {
      段落: BLOCKS.length,
      数据: hit['数据'].length,
      时限: hit['时限'].length,
      主体: hit['主体'].length,
      风险: hit['风险'].length
    };
    return { type, hit, counts, full };
  }

  /* ---------------------------------------------------------
     六、剧本编排（仅后台生成，前端不再有写死剧本）
     --------------------------------------------------------- */

  /* 时间轴重算 */
  function recomputeTimeline() {
    let acc = 0;
    state.scenes.forEach(s => {
      s._start = acc;
      acc += (s.dur + (s.hold || 0)) / state.speed;
    });
    state.total = acc;
  }

  /* ---------------------------------------------------------
     七、编排台：对话 + 真实步骤
     编排不是「跑一个黑盒然后扔一堆结果」，而是一段可以回看的对话：
       你说一句 → 回复里带三行真步骤（切段 / 模型 / 落纸校验）→ 产物卡片可点开。
     步骤只记真实发生的事。之前那七个写死的「智能体」用 sleep 逐个点亮，
     后台其实只发一次请求，属于假装分工 —— 已删除。
     --------------------------------------------------------- */
  const PIPE_NAME = { seg: '本地切段', llm: '模型编排', check: '剧本落纸校验' };

  function pipeSteps() {
    return ['seg', 'llm', 'check'].map(k => {
      const p = state.pipe[k];
      return { k, name: PIPE_NAME[k], st: (p && p.st) || '', label: (p && p.label) || '—' };
    });
  }

  function setPipe(id, st, label) {
    state.pipe[id] = { st: st || '', label: label == null ? '—' : label };
    syncRunMsg();
  }
  function resetPipe() {
    state.pipe = { head: '待命', seg: null, llm: null, check: null };
    state.runMsg = -1;
  }
  /** 文档就绪时只点亮「本地切段」—— 那是此刻真的做完了的一步 */
  /* 字数只有一个口径：正文块 + 文号/落款这类单行块都算。
     顶栏、编排步骤、对话都用它，不允许三处数字各不相同。 */
  function docLen(bs) { return (bs || BLOCKS).reduce((n, b) => n + ((b.t || b.l || '').length), 0); }

  function syncPipeFromDoc() {
    if (!BLOCKS.length) { resetPipe(); return; }
    const len = docLen();
    state.pipe = {
      head: '待命',
      seg: { st: 'done', label: BLOCKS.length + ' 段 · ' + len + ' 字' },
      llm: { st: '', label: '待命' },
      check: { st: '', label: '—' }
    };
  }

  /* ---------------- 对话 ---------------- */
  let chatSeq = 0;
  function openPanel() {
    try { window.dispatchEvent(new CustomEvent('xiyue:panel', { detail: { pane: state.pane } })); } catch (e) {}
  }
  function chatPush(m, at) {
    m.id = ++chatSeq;
    if (at === 'head') state.chat.unshift(m); else state.chat.push(m);
    /* 人在「剧本」里，别让回复悄悄长出来 —— 给编排台留一个未读点 */
    if (m.role === 'ai' && state.pane !== 'chat') state.unread = true;
    renderChat();
    updateDot();
    return m;
  }
  function updateDot() {
    const d = $('#chatDot');
    if (d) d.hidden = !(state.unread && state.pane !== 'chat');
  }
  function chatPatch(id, patch) {
    const m = state.chat.find(x => x.id === id);
    if (!m) return;
    Object.assign(m, patch);
    if (state.pane !== 'chat') state.unread = true;
    renderChat();
    updateDot();
  }
  /** 编排中的那条回复，每完成一步原地更新，不新增消息 */
  function syncRunMsg() {
    if (state.runMsg < 0) return;
    chatPatch(state.runMsg, { steps: pipeSteps(), head: state.pipe.head });
  }

  function stepsHTML(steps) {
    if (!steps || !steps.length) return '';
    return '<div class="steps">' + steps.map(s =>
      `<div class="sp ${s.st}"><i>${s.st === 'done' ? '✓' : s.st === 'run' ? '·' : s.st === 'warn' ? '!' : s.st === 'fail' ? '×' : '·'}</i>`
      + `<span>${esc(s.name)}</span><em>${esc(s.label)}</em></div>`).join('') + '</div>';
  }
  function attachHTML(a) {
    const bits = [a.dur, a.skills ? a.skills + ' 种技能' : '', a.ok].filter(Boolean).join(' · ');
    return `<div class="attach" data-act="${a.act || 'script'}"${a.arg != null ? ` data-arg="${a.arg}"` : ''}>`
      + `<b>${esc(a.main)}</b><span>${esc(bits)}</span><span class="go">${esc(a.go || '查看')} →</span></div>`;
  }
  function actsHTML(acts) {
    if (!acts || !acts.length) return '';
    return '<div class="acts">' + acts.map(a =>
      `<button data-act="${a.act}"${a.arg != null ? ` data-arg="${a.arg}"` : ''}${a.pri ? ' class="pri"' : ''}>${esc(a.label)}</button>`
    ).join('') + '</div>';
  }
  /* 编排过程：只列真实发生的事件（第几轮、调了什么工具、回执、守护）。
     不写「正在思考…」这类占位——那会让 24 秒的等待看起来像在演。 */
  const TRACE_LABEL = {
    phase: '阶段', round: '请求', reply: '模型', tool: '工具',
    budget: '回执', nudge: '催办', guard: '守护', fallback: '回退'
  };
  function traceHTML(tr, live) {
    if (!tr || !tr.length) return '';
    const rows = tr.map(e =>
      `<div class="tl ${e.t}"><b>${TRACE_LABEL[e.t] || '事件'}</b><span>${esc(e.msg)}</span>`
      + (e.ms ? `<em>${(e.ms / 1000).toFixed(1)}s</em>` : '') + '</div>').join('');
    return `<details class="trace"${live ? ' open' : ''}>`
      + `<summary><i></i>编排过程<span>${tr.length} 条真实事件</span></summary>`
      + `<div class="tb">${rows}</div></details>`;
  }
  function chatHTML(m) {
    if (m.kind === 'note') return `<div class="note">${esc(m.text)}</div>`;
    if (m.role === 'me') return `<div class="msg me"><p>${esc(m.text)}</p></div>`;
    return '<div class="msg ai">'
      + `<div class="ai-head"><b>阅读器</b>${m.title ? `<span>${esc(m.title)}</span>` : ''}${m.cost ? `<i class="t">${esc(m.cost)}</i>` : ''}</div>`
      + (m.text ? `<p class="ai-body">${m.html ? m.text : esc(m.text)}</p>` : '')
      + traceHTML(m.trace, m.title === '编排中')
      + stepsHTML(m.steps)
      + (m.attach ? attachHTML(m.attach) : '')
      + (m.acts ? actsHTML(m.acts) : '')
      + '</div>';
  }
  function renderOrchestration() {
    const status = $('#orchestrationStatus');
    if (!status) return;
    const busy = state.pipe.head === '编排中';
    const failed = state.pipe.head === '编排失败';
    const count = state.scenes.length;
    status.textContent = busy ? '正在生成剧本…' : failed ? '编排失败，请重试'
      : count ? count + ' 幕 · ' + (state.total / 1000).toFixed(1) + ' 秒' : '尚未编排';
    const start = $('#btnOrchestrate');
    start.disabled = busy;
    start.textContent = busy ? '编排中' : failed ? '重试' : count ? '重新编排' : '开始编排';
    $('#btnPlayScore').hidden = busy || !count;
  }

  function renderChat() {
    renderOrchestration();
    const box = $('#chatList');
    if (!box) return;
    box.innerHTML = state.chat.length
      ? state.chat.map(chatHTML).join('')
      : '<div class="chat-empty"><b>先说一句。</b><span>例如「把这份通知编成有节奏的汇报，重点突出时限」——编排过程会一步一步显示在这里。</span></div>';
    box.scrollTop = box.scrollHeight;
  }

  /** 机器说的话：统一入口，省得每处都拼字符串 */
  function say(text, extra) {
    chatPush(Object.assign({ role: 'ai', text }, extra || {}));
  }

  /**
   * 文档换了一份：清空上一份的对话与剧本，只留一条系统注记。
   * 不保留——两份文档的幕混在一起会让人以为编排串了。
   */
  function resetChat() {
    state.chat = [];
    state.runMsg = -1;
    if (BLOCKS.length) {
      const len = BLOCKS.reduce((n, b) => n + ((b.t || b.l || '').length), 0);
      state.pipe = {
        head: '待命',
        seg: { st: 'done', label: BLOCKS.length + ' 段 · ' + len + ' 字' },
        llm: { st: '', label: '待命' },
        check: { st: '', label: '—' }
      };
      chatPush({ kind: 'note', text: `文档就绪 · ${BLOCKS.length} 段 · ${len} 字` });
      /* 刷新恢复：剧本还在就直接说清楚"这是上次的结果"。
         以前这里一律问"要我编排吗"，把已经接回来的剧本藏在了「剧本」tab 里，
         用户自然觉得"右侧看不到"。 */
      if (state.scenes.length) {
        const n = state.scenes.length;
        const sec = Math.round(state.scenes.reduce((a, s) => a + (s.dur || 0) + (s.hold || 0), 0) / 1000);
        const kinds = new Set(state.scenes.map(s => s.skill).filter(Boolean)).size;
        /* 内置演示剧本要明说身份，不冒充用户跑过的 AI 结果 */
        const demo = !!state.scenes[0]._demo;
        state.pipe.llm = { st: 'done', label: `${n} 幕 · ${demo ? '内置示例' : '上次结果'}` };
        state.pipe.check = { st: 'done', label: demo ? '演示剧本' : '已恢复' };
        chatPush({
          role: 'ai',
          title: demo ? '演示剧本' : '上次编排',
          text: demo
            ? `已载入内置演示剧本 ${n} 幕，纸已就位、还没开演 —— 点「从头演」或舞台播放键才动。这是示例、不是你编排的结果；点「开始编排」会清场，换成 DeepSeek 真跑出来的剧本。`
            : `上次 AI 编排的 ${n} 幕已经接回来了，纸已就位但停着，点播放才演。要看每一幕就点「查看剧本」，想重编随时说。`,
          steps: pipeSteps(),
          attach: {
            main: `${n} 幕 · ${demo ? '内置演示剧本' : '上次编排结果'}`,
            dur: `${sec}s`,
            skills: kinds,
            ok: demo ? '示例' : '已恢复',
            act: 'script',
            go: '查看剧本'
          },
          acts: [
            { label: '查看剧本', act: 'script', pri: !demo },
            { label: '从头重演', act: 'play' },
            { label: demo ? '开始编排' : '重新编排', act: 'orchestrate', pri: demo }
          ]
        });
      } else {
        /* 没有剧本才给一个可点的入口：对话是主视图，就别让用户去别处找按钮 */
        chatPush({
          role: 'ai',
          text: `正文 ${BLOCKS.length} 段、${len} 字，段已经切好了。要我按段落安排一场表演吗？也可以直接说要求。`,
          acts: [
            ...($('#btnOrchestrate') ? [] : [{ label: '开始编排', act: 'orchestrate', pri: true }]),
            { label: '重点突出时限', act: 'cmd', arg: '重点突出时限' },
            { label: '克制一些', act: 'cmd', arg: '克制一些' }
          ]
        });
      }
    } else {
      resetPipe();
    }
    renderChat();
  }

  // 阶段一语义解析：把模型「先读懂了什么」显式呈现出来
  function renderAnalysis(a) {
    const box = $('#analysisBox'), body = $('#analysisBody');
    if (!box || !body) return;
    if (!a || !a.anchors || !a.anchors.length) { box.hidden = true; return; }
    const esc2 = esc;
    const core = a.coreMessage ? '<div class="core"><b>核心结论：</b>' + esc2(a.coreMessage) + '</div>' : '';
    const head = (a.headline ? '<div class="grp"><div class="grp-t">真标题</div><div class="node">' + esc2(a.headline) + '</div></div>' : '')
      + (a.addressee ? '<div class="grp"><div class="grp-t">主送</div>' + esc2(a.addressee) + '</div>' : '');
    const structure = (a.structure || []).map(s =>
      '<div class="node"><em>[' + s.paragraph + '] ' + esc2(s.role || '') + '</em>'
      + esc2(s.heading) + '：' + esc2(s.gist) + '</div>').join('');
    const anchors = (a.anchors || []).map(x =>
      '<div class="anchor"><span class="ph">' + esc2(x.phrase) + '</span>'
      + '<span class="kd">' + esc2(x.kind || '') + ' · 第' + x.paragraph + '段</span>'
      + '<span class="sg">' + esc2(x.significance || '') + '</span></div>').join('');
    body.innerHTML = core + head
      + '<div class="grp"><div class="grp-t">章节脉络（' + (a.structure || []).length + ' 节）</div>' + (structure || '—') + '</div>'
      + '<div class="grp"><div class="grp-t">局部文字锚点（' + (a.anchors || []).length + ' 处，剧本 target 从这里取）</div>' + anchors + '</div>';
    box.hidden = false;
  }

  /* ---------------------------------------------------------
     八、编排主流程
     --------------------------------------------------------- */
  async function orchestrate() {
    if ($('#btnOrchestrate')?.disabled) return;
    stopPlay(true);
    /* 一开始编排就清场：画面收回第一页并停演。
       否则点了「开始编排」，台上还在演上一轮的戏，用户分不清眼前是新是旧。
       纸页宿主（/paper）没有舞台，派发出去也没人接，不用分支。 */
    if (!inPaper()) {
      try { window.dispatchEvent(new CustomEvent('xiyue:stage-reset')); } catch (e) {}
    }
    const run = ++state.runId;
    state.scenes = [];
    state.cursor = -1;
    state.openScene = -1;
    clearAllFx();
    renderScenes();
    updateSums();
    const analysisBox = $('#analysisBox'); if (analysisBox) analysisBox.hidden = true;

    /* 编排过程一律落在编排台：右栏收起时自动展开，不能让它在后台静默跑完 */
    switchPane('chat');
    openPanel();

    // 没有真实文档就不编排：宁可空着，也不拿假数据糊弄
    if (!BLOCKS.length) {
      say('还没有正文。先到「工作台」载入文档，我才有东西可编排。', { title: '等一下' });
      toast('还没有正文，请先到工作台载入文档');
      return;
    }

    /* 开始编排就把开场白上的按钮撤掉：那三个是入口，不是常驻操作。 */
    const greet = state.chat.find(m => m.acts && m.acts.some(a => a.act === 'orchestrate'));
    if (greet) delete greet.acts;

    const an = analyzeDoc();
    // 本地切段是真的，已在此刻完成
    state.pipe.head = '编排中';
    state.pipe.seg = { st: 'done', label: `${BLOCKS.length} 段 · ${docLen()} 字` };
    state.pipe.llm = { st: 'run', label: '请求中…' };
    state.pipe.check = { st: '', label: '—' };
    const msg = chatPush({
      role: 'ai', title: '编排中',
      text: '先把正文切成段，再把段落交给模型定表演。',
      steps: pipeSteps(), t0: Date.now(), trace: []
    });
    state.runMsg = msg.id;

    /* 事件流：来一条追加一行。120ms 合并一次重绘 —— 不合并的话
       每来一条就重绘整个对话并跳到底部，滚动条会被拽得发抖。 */
    let traceTimer = 0;
    const pushTrace = ev => {
      if (!ev || !ev.msg) return;
      msg.trace.push({ t: ev.t || 'phase', msg: String(ev.msg), ms: +ev.ms || 0 });
      if (traceTimer) return;
      traceTimer = setTimeout(() => {
        traceTimer = 0;
        if (run !== state.runId) return;
        chatPatch(msg.id, { trace: msg.trace });
      }, 120);
    };

    let backend = null;
    const tReq = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    try {
      backend = await aiAnalyze(pushTrace);
    } catch (e) {
      if (run !== state.runId) return;
      state.pipe.head = '编排失败';
      setPipe('llm', 'fail', '请求失败');
      chatPatch(state.runMsg, {
        title: '编排失败',
        text: '后台没返回：' + e.message + '。没有生成剧本（不拿本地假数据糊）。',
        steps: pipeSteps(),
        trace: msg.trace
      });
      state.runMsg = -1;
      toast('后台编排失败，未生成剧本');
      return;
    }
    if (run !== state.runId) return;
    const tCost = ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - tReq) / 1000;
    setPipe('llm', 'done', `${(backend.scenes || []).length} 幕 · 请求 ${tCost.toFixed(1)}s`);

    const neg = backend.meta && backend.meta.negotiation;
    if (neg) {
      const allowed = (neg.allowed || []).length;
      const drops = (neg.drops || []).length;
      $('#capHint').textContent = '本次可演技能 ' + allowed + ' 种，裁掉 ' + drops + ' 处（编排前裁剪）';
    }

    const scenes = (backend.scenes || []).map(s => ({
      id: s.id, p: s.p, tag: s.tag, skill: s.skill,
      target: s.target || null, text: s.text || blockText(s.p),
      why: s.why || '', intensity: +s.intensity || 1,
      dur: +s.dur || 1200, hold: +s.hold || 500
    }));
    const source = backend.engine || 'rule';

    /* 后端在编排时做过的事，合成一句话讲给人听，而不是刷一屏终端日志 */
    const notes = [];
    const counts = backend.analysis && backend.analysis.counts;
    if (counts) {
      notes.push('认定「' + (backend.analysis.docType || '文书') + '」，抓到 '
        + counts['时限'] + ' 处时限 / ' + counts['数据'] + ' 处数据 / ' + counts['主体'] + ' 个责任主体');
    }
    if ((backend.fixes || []).length) notes.push('交卷前自查改了 ' + backend.fixes.length + ' 处效果');
    if ((backend.rejected || []).length) notes.push('退回 ' + backend.rejected.length + ' 处不合适的方案');

    if (!scenes.length) {
      state.pipe.head = '编排失败';
      setPipe('llm', 'fail', '未返回场次');
      chatPatch(state.runMsg, {
        title: '编排失败', text: '后台没有返回任何场次，未生成剧本。', steps: pipeSteps(), trace: msg.trace
      });
      state.runMsg = -1;
      toast('后台未返回剧本');
      return;
    }

    renderAnalysis(backend.meta && backend.meta.analysis);

    state.scenes = scenes;
    notifyScenes();
    state.cursor = -1;
    recomputeTimeline();
    renderScenes();
    renderMarks();
    updateSums();
    // 剧本与 XML 只认后台返回的那一份；后台没给 XML 就留空，不用前端模板伪造。
    state.xml = backend.xml || '';
    const box = $('#xmlPreview');
    if (box) box.textContent = state.xml || '// 后台未返回场景 XML';

    state.pipe.head = '就绪';
    // 落纸校验：与舞台同一套判据 —— 段落范围对得上、target 能在这段原文里 indexOf 到。
    // 注意用 blockText(s.p)（本地段落原文），不能用 s.text：后者是后端给的展示文案，可能已缩写。
    const miss = scenes.filter(s => {
      const t = blockText(s.p);
      return !t || (s.target && t.indexOf(s.target) < 0);
    });
    const hit = scenes.length - miss.length;
    if (!miss.length) setPipe('check', 'done', `${hit}/${scenes.length} 幕可落纸`);
    else setPipe('check', hit ? 'warn' : 'fail', `${hit}/${scenes.length} 幕可落纸 · ${miss.length} 幕跳过`);

    const srcName = source === 'llm-tools' ? '模型 · 工具调用'
      : source === 'llm-json' ? '模型 · JSON 协议'
      : source === 'rule' ? '后台规则导演' : source;
    if (miss.length) notes.push(hit + ' 幕能落回正文，' + miss.length + ' 幕定位不到已跳过');
    else notes.push('全部 ' + scenes.length + ' 幕都能落回正文原句');

    const dur = (state.total / 1000).toFixed(1);
    chatPatch(state.runMsg, {
      title: '编排完成',
      cost: ((Date.now() - (msg.t0 || Date.now())) / 1000).toFixed(1) + 's',
      text: notes.join('；') + '。来源：' + srcName,
      steps: pipeSteps(),
      trace: msg.trace,
      attach: {
        main: scenes.length + ' 幕',
        dur: dur + 's',
        skills: String(new Set(scenes.map(s => s.skill)).size),
        ok: hit + '/' + scenes.length + ' 可落纸',
        act: 'script', go: '看剧本'
      },
      acts: [{ label: '从头演一遍', act: 'play', pri: true }]
    });
    state.runMsg = -1;

    /* 编完不自动开演：连 AI 刚出的剧本也一样，先让人看清幕表。
       也不自动跳去「剧本」页：刚展开的编排过程与总结就在对话页，跳走等于把它们盖掉。
       要看幕表点卡片上的「看剧本」，或切页签。 */
    const chip = $('#pmarks .scm[data-sc="0"]');
    if (chip) chip.scrollIntoView({ block: 'center', behavior: 'smooth' });
    toast(`已生成 ${scenes.length} 幕，点播放开始`);
  }

  /* ---------------------------------------------------------
     九、播放引擎
     --------------------------------------------------------- */
  function fmt(ms) {
    const s = Math.floor(ms / 1000);
    return pad(Math.floor(s / 60)) + ':' + pad(s % 60);
  }

  function setPlayIcon(playing) {
    P('#btnPlay').textContent = playing ? '❙❙' : '▶';
    P('#btnPlay').classList.toggle('attn', !playing);
  }

  function stopPlay(silent) {
    state.runId++;
    state.playing = false;
    state.timers && state.timers.forEach(t => clearTimeout(t));
    state.timers = [];
    cancelAnimationFrame(state.raf);
    setPlayIcon(false);
    if (!silent) { P('#caption').classList.remove('show'); if (window.speechSynthesis) speechSynthesis.cancel(); }
  }

  async function playFrom(startIdx) {
    if (!state.scenes.length) { orchestrate(); return; }
    stopPlay(true);
    const runId = ++state.runId;
    state.timers = [];
    state.playing = true;
    setPlayIcon(true);
    recomputeTimeline();
    const startAt = state.scenes[startIdx] ? state.scenes[startIdx]._start : 0;
    state.t0 = performance.now() - startAt;
    tick();
    P('#caption').classList.add('show');

    for (let i = startIdx; i < state.scenes.length; i++) {
      if (runId !== state.runId || !state.playing) return;
      state.cursor = i;
      highlightScene(i);
      const len = (state.scenes[i].dur + (state.scenes[i].hold || 0)) / state.speed;
      await runScene(state.scenes[i], runId, len);
      if (runId !== state.runId) return;
    }
    finishPlay();
  }

  function runScene(s, runId, len) {
    return new Promise(resolve => {
      const p = paraEl(s.p);
      clearAllFx(false);
      const stage = P('#dstage');
      stage.classList.add('performing');
      if (p) {
        p.classList.add('is-active');
        p.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
      applyFx(p, s);
      setMood(s);
      showCaption(s);
      if (state.voice) speak(s.text || blockText(s.p));
      const timer = setTimeout(resolve, len);
      state.timers.push(timer);
    });
  }

  function finishPlay() {
    state.playing = false;
    state.runId++;
    setPlayIcon(false);
    P('#tlFill').style.width = '100%';
    P('#timeTxt').textContent = fmt(state.total) + ' / ' + fmt(state.total);
    setTimeout(() => { if (!state.playing) P('#caption').classList.remove('show'); }, 1600);
    renderAnchors();   /* 演完把幕号与锚点放回纸面 */
    toast('表演结束 · 可点任意一幕重演');
  }

  function tick() {
    if (!state.playing) return;
    const el = Math.min(performance.now() - state.t0, state.total);
    P('#tlFill').style.width = (state.total ? (el / state.total) * 100 : 0) + '%';
    P('#timeTxt').textContent = fmt(el) + ' / ' + fmt(state.total);
    state.raf = requestAnimationFrame(tick);
  }

  /* ---------------------------------------------------------
     十、特效渲染
     --------------------------------------------------------- */
  function clearAllFx(clearStage) {
    $$('.fx-para').forEach(clearFx);
    if (clearStage !== false) {
      P('#dstage').classList.remove('performing');
      setMood(null);
    }
    const seal = P('#seal'); if (seal && clearStage !== false) seal.classList.remove('show');
  }

  /* 整页色调：一幕一种场记色，对应专利的「页面表演」 */
  function setMood(s) {
    const st = P('#dstage');
    st.classList.remove('mood-open', 'mood-alert', 'mood-focus', 'mood-seal');
    if (!s) return;
    if (/^(shake|glitch)$/.test(s.skill)) st.classList.add('mood-alert');
    else if (s.skill === 'stamp') st.classList.add('mood-seal');
    else if (s.skill === 'spotlight') st.classList.add('mood-focus');
    else if (s.skill === 'reveal') st.classList.add('mood-open');
  }

  function applyFx(p, s) {
    if (!p) return;
    const skillId = SKILL_MAP[s.skill] ? s.skill : 'slide';
    const k = s.intensity || 1;
    const dur = Math.max(280, Math.round(s.dur / state.speed));
    p.style.setProperty('--fx-dur', dur + 'ms');

    const host = s.target ? wrapTarget(p, s.target) : p;
    host.style.setProperty('--fx-dur', dur + 'ms');
    host.classList.add('fx-' + skillId);

    if (CHAR_SKILLS.has(skillId)) { p.classList.add('fx-char'); splitChars(host, 34 * k); }
    if (skillId === 'countup') animateNumbers(host, dur);
    if (skillId === 'decode') decodeText(host, dur);
    if (skillId === 'stamp') {
      const seal = P('#seal');
      const r = host.getBoundingClientRect();
      setTimeout(() => {
        if (seal) seal.classList.add('show');
        burst(r.left + r.width * 0.7, r.top + r.height * 0.6, '#C0392B', 34);
      }, 240 / state.speed);
    }
    if (skillId === 'shake' || skillId === 'glitch') {
      const r = host.getBoundingClientRect();
      burst(r.left + r.width / 2, r.top + r.height / 2, '#D9443C', 16);
    }
  }

  /* 单幕试演：点剧本某一行 = 只看这一条。
     3D 宿主发专门的 event，舞台演到本幕尾帧就停（playAll 是从这幕演到片尾，语义不同）。 */
  function auditionScene(i) {
    if (!inPaper()) {
      /* 把当前剧本随事件带过去：改完 skill 立刻试演时，舞台必须用新剧本重建时间轴，
         否则纸上绑的还是旧效果（右侧显示变了、左侧没变，就是这个原因）。 */
      try { window.dispatchEvent(new CustomEvent('xiyue:stage-audition', { detail: { at: i, scenes: state.scenes.slice() } })); } catch (e) {}
      return;
    }
    stopPlay(true);
    const s = state.scenes[i];
    if (!s) return;
    clearAllFx();
    const p = paraEl(s.p);
    P('#dstage').classList.add('performing');
    if (p) { p.classList.add('is-active'); p.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    applyFx(p, s);
    setMood(s);
    showCaption(s);
    state.cursor = i;
    highlightScene(i);
  }

  let capTimer;
  function showCaption(s) {
    clearTimeout(capTimer);
    P('#capTag').textContent = s.tag || '表演';
    P('#capText').textContent = s.text || blockText(s.p);
    P('#caption').classList.add('show');
    capTimer = setTimeout(() => { if (!state.playing) P('#caption').classList.remove('show'); }, (s.dur + (s.hold || 0)) / state.speed + 400);
  }

  function highlightScene(i) {
    $$('#sceneList .sc-row').forEach((el, idx) => el.classList.toggle('on', idx === i));
    $$('#tlMarks .mk').forEach((el, idx) => el.classList.toggle('on', idx === i));
    $$('#pmarks .scm').forEach(el => el.classList.toggle('on', +el.dataset.sc === i));
    const cur = $$('#sceneList .sc-row')[i];
    if (cur && state.playing) {
      const box = $('#sceneList');
      const top = cur.offsetTop - 100;
      if (Math.abs(box.scrollTop - top) > 160) box.scrollTo({ top, behavior: 'smooth' });
    }
  }

  /* ---------------------------------------------------------
     十一、面板渲染：剧本 = 一行一幕
     原来是一张张卡片 + 一个跑到列表最底部的编辑面板，
     点第 15 幕要滚半天才看到滑杆。现在：点行就地展开，
     原文引用、目标句、参数、试演、删除都在这一行下面。
     --------------------------------------------------------- */
  /** 「为什么这么编」是给人看的：把 anchor[6] 这类内部编号去掉 */
  function cleanWhy(s) {
    return String(s || '')
      .replace(/anchor\[\d+\]\s*/g, '')
      .replace(/该\s*anchor/g, '这处')
      .replace(/\banchor\b/gi, '关键词')
      .trim();
  }

  /* 效果下拉按分类分组：22 个效果平铺成一长条等于没有分类 */
  function skillOptions(cur) {
    const groups = new Map();
    SKILLS.forEach(k => {
      if (!groups.has(k.cat)) groups.set(k.cat, []);
      groups.get(k.cat).push(k);
    });
    return [...groups.entries()].map(([cat, list]) =>
      `<optgroup label="${cat}">` +
      list.map(k => `<option value="${k.id}"${k.id === cur ? ' selected' : ''}>${k.name}</option>`).join('') +
      `</optgroup>`).join('');
  }

  function quoteHTML(s) {
    const raw = blockText(s.p) || '';
    if (!raw) return '<span class="q-none">（这段没有正文）</span>';
    const tg = s.target || '';
    const at = tg ? raw.indexOf(tg) : -1;
    if (at < 0) return esc(raw);
    return esc(raw.slice(0, at)) + '<mark>' + esc(tg) + '</mark>' + esc(raw.slice(at + tg.length));
  }

  function inlineHTML(i) {
    const s = state.scenes[i];
    if (!s) return '';
    /* 同段落还有几幕：用户说的「这一段」常常不止一幕，得让他知道重编会动几幕 */
    const samePara = state.scenes.filter(x => x.p === s.p).length;
    const busy = state.aiBusy === i;
    const compact = !!$('#btnOrchestrate');
    return `<div class="inline" data-in="${i}">
      ${compact ? '' : `<div class="quote">${quoteHTML(s)}</div>`}
      ${!compact && s.why ? `<div class="why">${esc(cleanWhy(s.why))}</div>` : ''}
      <div class="tarrow">
        <span class="tk">作用</span>
        <b class="tv" title="${esc(s.target || '')}">${s.target ? esc(s.target) : '整段'}</b>
        ${inPaper()
          ? '<em class="tnote">逐句选字在 3D 舞台</em>'
          : `<button class="pick" data-act="pick" data-arg="${i}">在纸上改选</button>`}
      </div>
      <div class="fld"><label>效果</label><select data-f="skill">${skillOptions(s.skill)}</select></div>
      ${compact ? '<details class="scene-settings"><summary>更多设置</summary>' : ''}
      <div class="fld"><label>强度</label><input type="range" data-f="intensity" min="0.5" max="2" step="0.05" value="${s.intensity || 1}"><b data-v="intensity">${(s.intensity || 1).toFixed(2)}</b></div>
      <div class="fld"><label>时长</label><input type="range" data-f="dur" min="500" max="3000" step="100" value="${s.dur}"><b data-v="dur">${(s.dur / 1000).toFixed(1)}s</b></div>
      <div class="acts">
        ${compact ? '' : `<button class="pri" data-act="audition" data-arg="${i}">试演</button>`}
        <button class="danger" data-act="del" data-arg="${i}">删除</button>
      </div>
      ${compact ? '</details><details class="scene-settings"' + (busy ? ' open' : '') + '><summary>用 AI 修改</summary>' : ''}
      <div class="aire${busy ? ' busy' : ''}">
        <div class="rl"><span>让 AI 重编</span><i>${busy ? '正在等模型…' : '只动你点的这一处'}</i></div>
        <input class="aiq" data-f="aiq" data-arg="${i}" value="${esc(state.aiDraft[i] || '')}"
               placeholder="比如：这一幕太吵，换成克制的手法，落点还是 17 处"${busy ? ' disabled' : ''}>
        <div class="acts">
          <button class="pri" data-act="ai-scene" data-arg="${i}" title="Enter"${busy ? ' disabled' : ''}>只重编这一幕</button>
          <button data-act="ai-para" data-arg="${i}" title="Ctrl / ⌘ + Enter"${busy ? ' disabled' : ''}>重编第 ${compact ? s.p + 1 : s.p} 段${compact || samePara > 1 ? `（共 ${samePara} 幕）` : ''}</button>
        </div>
      </div>
      ${compact ? '</details>' : ''}
    </div>`;
  }

  function renderScenes() {
    const box = $('#sceneList');
    if (!box) return;
    const cnt = $('#paneCount');
    if (cnt) { cnt.textContent = state.scenes.length; cnt.hidden = !state.scenes.length; }
    if (!state.scenes.length) {
      if ($('#btnOrchestrate')) {
        box.innerHTML = '<div class="scenes-empty"><b>还没有剧本</b><span>从上方开始编排。</span></div>';
        return;
      }
      box.innerHTML = '<div class="scenes-empty"><b>还没有剧本</b><span>在下面说一句「编排这份文档」，或点「从头演」。</span></div>';
      return;
    }
    box.innerHTML = state.scenes.map((s, i) => {
      const nm = SKILL_MAP[s.skill] ? SKILL_MAP[s.skill].name : s.skill;
      const tg = /风险|红线|警示/.test(s.tag) ? ' t3' : (/数据|指标|时限/.test(s.tag) ? ' t2' : '');
      const on = i === state.cursor || i === state.openScene;
      const brief = (s.target || blockText(s.p) || '').slice(0, 34);
      /* 标签要显示出来：幕的 tag（时限/关键数据/风险…）决定了这一幕为什么值得演，
         只用来给序号着色等于没写。桌面装置页早就显示了，编排台这一支漏了。 */
      const tagText = String(s.tag || '').trim();
      const tagHTML = tagText
        ? `<span class="tg${tg}" title="${esc(tagText)}">${esc(tagText)}</span>`
        : '';
      if ($('#btnOrchestrate')) {
        return `<div class="sc-row score-row${on ? ' on' : ''}" data-i="${i}">
          <button type="button" class="score-select" data-act="locate" data-arg="${i}" aria-expanded="${i === state.openScene}">
            <span class="no">${pad(i + 1)}</span>
            <span class="mid">
              <strong>${esc(brief || '未指定原文')}</strong>
              <small class="meta">${tagHTML}<span class="meta-t">第 ${s.p + 1} 段 · ${esc(nm)} · ${(s.dur / 1000).toFixed(1)} 秒</span></small>
            </span>
          </button>
          <button type="button" class="ghost score-play" data-act="audition" data-arg="${i}" aria-label="试演第 ${i + 1} 幕">▶</button>
        </div>` + (i === state.openScene ? inlineHTML(i) : '');
      }
      return `<div class="sc-row${on ? ' on' : ''}" data-i="${i}">
          <span class="no">${pad(i + 1)}</span>
          <div class="mid">
            <div class="l1"><span class="sk">${esc(nm)}</span><span class="tg${tg}">${esc(s.tag || '表演')}</span><span class="du">${(s.dur / 1000).toFixed(1)}s</span></div>
            <div class="l2">${esc(brief)}</div>
          </div>
        </div>`
        + (i === state.openScene ? inlineHTML(i) : '');
    }).join('');
    bindScenes();
    renderAnchors();
  }

  function bindScenes() {
    const box = $('#sceneList');
    if (!box) return;
    $$('#sceneList .sc-row').forEach(el => {
      const s = state.scenes[+el.dataset.i];
      if (!el.classList.contains('score-row')) el.onclick = () => selectScene(+el.dataset.i, true);
      /* 鼠标停在某一幕上，纸面那一段跟着亮一下——先看它在原文哪儿，再决定改不改 */
      el.onmouseenter = () => { const p = s && paraEl(s.p); if (p) p.classList.add('peek'); };
      el.onmouseleave = () => { const p = s && paraEl(s.p); if (p) p.classList.remove('peek'); };
    });
    box.onclick = e => {
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      e.stopPropagation();
      doSceneAct(b.dataset.act, +b.dataset.arg);
    };
    $$('#sceneList .inline').forEach(inl => {
      const i = +inl.dataset.in;
      const s = state.scenes[i];
      if (!s) return;
      const aiq = $('[data-f="aiq"]', inl);
      if (aiq) {
        aiq.oninput = e => { state.aiDraft[i] = e.target.value; };
        /* Enter = 只重编这一幕，Ctrl/Cmd+Enter = 重编整段。
           两件事都不能少：
           1) 键不许冒泡 —— 舞台/装置页都在 window 上监听键盘，F 开阅读器、空格开演，
              在这里打字会把演出点了名；
           2) 中文输入法选词用的是 Enter，isComposing 时不能当提交，
              否则一句没打完就先把幕改了。 */
        aiq.onkeydown = e => {
          e.stopPropagation();
          if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          doSceneAct(e.metaKey || e.ctrlKey ? 'ai-para' : 'ai-scene', i);
        };
      }
      const sel = $('[data-f="skill"]', inl);
      if (sel) sel.onchange = e => {
        s.skill = e.target.value;
        if (s.tag !== '手动') s.tag = '手动';
        s.why = '手动改效果';
        recomputeTimeline(); renderScenes(); highlightScene(i); updateSums(); buildXml();
        /* 关键：改完必须写回 store，舞台才能用新 skill 重建字效曲线。
           以前只改了编排台自己的 state，纸上还是旧效果。 */
        notifyScenes();
        auditionScene(i);
        say('第 ' + (i + 1) + ' 幕换成「' + (SKILL_MAP[s.skill] || {}).name + '」，已试演一遍。', { title: '改一幕' });
      };
      const inten = $('[data-f="intensity"]', inl);
      if (inten) {
        inten.oninput = e => {
          s.intensity = parseFloat(e.target.value);
          $('[data-v="intensity"]', inl).textContent = s.intensity.toFixed(2);
        };
        inten.onchange = () => { notifyScenes(); auditionScene(i); };
      }
      const dur = $('[data-f="dur"]', inl);
      if (dur) dur.oninput = e => {
        s.dur = +e.target.value;
        $('[data-v="dur"]', inl).textContent = (s.dur / 1000).toFixed(1) + 's';
      };
      if (dur) dur.onchange = () => {
        recomputeTimeline(); renderMarks(); updateSums(); buildXml(); notifyScenes(); auditionScene(i);
      };
    });
  }

  function selectScene(i, preview) {
    if (!state.scenes[i]) return;
    state.cursor = i;
    state.selected = -1;
    state.openScene = state.openScene === i ? -1 : i;
    renderScenes();
    highlightScene(i);
    if (preview) auditionScene(i);
    const row = $$('#sceneList .sc-row')[i];
    if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    /* 展开的调参面板比一行高得多：只把行滚进来，面板会掉到视野外，
       用户以为"点了没反应"。展开时把面板一起滚进来。 */
    const inl = document.querySelector('#sceneList .inline');
    if (inl && preview) inl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    /* 幕号也带一次滚动：点右栏第 7 幕，纸面要跟着翻到那一段 */
    const chip = $('#pmarks .scm[data-sc="' + i + '"]');
    if (chip && preview) chip.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function doSceneAct(act, i) {
    const n = state.scenes.length;
    if (!n || isNaN(i)) return;
    if (act === 'locate') {
      selectScene(i, false);
      window.dispatchEvent(new CustomEvent('xiyue:stage-locate', { detail: { at: i, scenes: state.scenes.slice() } }));
      $('#sceneList .score-select[data-arg="' + i + '"]')?.focus({ preventScroll: true });
      return;
    }
    if (act === 'audition') {
      state.cursor = i;
      highlightScene(i);
      auditionScene(i);
      return;
    }
    if (act === 'ai-scene' || act === 'ai-para') { aiRevise(act === 'ai-para' ? 'para' : 'scene', i); return; }
    if (act === 'pick') {
      /* 选字交给舞台：纸上点哪儿就是哪儿，比在下拉里猜"第几段第几个字"直观。
         舞台选完派 xiyue:target-picked 回来，这里只负责发起。 */
      try {
        window.dispatchEvent(new CustomEvent('xiyue:pick-target', { detail: { scene: i } }));
      } catch (e) {}
      toast('在纸上点一句话，这一幕就改成演那一句');
      return;
    }
    /* 上移 / 下移拿掉了：幕序是编排结果，靠两个按钮微调既调不出节奏，
       又把一行里的动作按钮挤成四个。要换顺序就说一句「把第 6 幕挪到第 3 幕前面」，
       AI 改的还会连带重排时间轴。 */
    if (act === 'del') {
      const s = state.scenes.splice(i, 1)[0];
      state.openScene = -1;
      state.cursor = Math.min(i, state.scenes.length - 1);
      say('删掉第 ' + (i + 1) + ' 幕（' + ((SKILL_MAP[s.skill] || {}).name || s.skill) + '）。', { title: '改一幕' });
    } else { return; }
    recomputeTimeline(); renderScenes(); renderMarks(); updateSums(); buildXml();
    notifyScenes();                     /* 幕序变了，舞台的时间轴也要跟着重排 */
    highlightScene(state.cursor);
  }

  function renderMarks() {
    const box = P('#tlMarks');
    box.innerHTML = state.scenes.map((s, i) => {
      const pct = state.total ? (s._start / state.total) * 100 : 0;
      return `<span class="mk" data-i="${i}" style="left:${pct}%" title="${esc(s.tag)}"></span>`;
    }).join('');
    $$('#tlMarks .mk').forEach(el => {
      el.onclick = e => { e.stopPropagation(); selectScene(+el.dataset.i, true); };
    });
  }

  /* ---------------------------------------------------------
     AI → 纸面：幕号与锚点
     编排结果原本只活在右栏列表里，纸面一声不响 —— 看起来就是
     「AI 在做一份东西、文档在做另一份东西」。这里把每一幕落回正文：
       · 命中 target 的句子加一条极淡的金色下划（锚点，不盖字）
       · 段落右页边挂一个幕号（01…14），点它 = 演这一幕
     两条都只在"有剧本"时出现，换剧本就重画。
     --------------------------------------------------------- */
  function renderAnchors() {
    if (!inPaper()) return;          /* 幕号与锚点是纸面标记，剧场里没有纸 */
    if (state.playing) return;                       /* 演出中不重排 DOM，免得打断正在跑的动作 */
    const host = P('#pmarks');
    const doc = P('#doc');
    if (!host || !doc) return;
    host.innerHTML = '';
    $$('.fx-para', doc).forEach(el => { if (el.dataset.raw != null) el.innerHTML = el.dataset.raw; });
    if (!state.scenes.length) return;

    const pr = P('.paper').getBoundingClientRect();
    const byPara = new Map();
    state.scenes.forEach((s, i) => {
      if (s.p == null) return;
      if (!byPara.has(s.p)) byPara.set(s.p, []);
      byPara.get(s.p).push({ s, i });
    });

    byPara.forEach((list, p) => {
      const el = paraEl(p);
      if (!el) return;
      const text = el.textContent;

      /* 锚点：长 target 优先占位，重叠的跳过（同一句被两幕命中时，只留先到的那一幕） */
      const hits = [];
      list
        .slice()
        .sort((a, b) => String(b.s.target || '').length - String(a.s.target || '').length)
        .forEach(({ s, i }) => {
          const t = String(s.target || '');
          if (t.length < 2) return;
          const at = text.indexOf(t);
          if (at < 0) return;
          if (hits.some(h => at < h.end && at + t.length > h.start)) return;
          hits.push({ start: at, end: at + t.length, t, i });
        });
      hits.sort((a, b) => a.start - b.start);
      if (hits.length) {
        let out = '', cur = 0;
        hits.forEach(h => {
          out += esc(text.slice(cur, h.start))
            + '<span class="ai-anchor" data-sc="' + h.i + '">' + esc(h.t) + '</span>';
          cur = h.end;
        });
        el.innerHTML = out + esc(text.slice(cur));
      }

      /* 幕号：贴着这一段的右页边，同一段有多幕就往下排 */
      const er = el.getBoundingClientRect();
      list.forEach(({ s, i }, k) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'scm';
        chip.dataset.sc = String(i);
        chip.textContent = pad(i + 1);
        chip.style.top = Math.round(er.top - pr.top + 3 + k * 24) + 'px';
        chip.title = [s.tag, s.target || s.text || ''].filter(Boolean).join(' · ').slice(0, 40);
        chip.addEventListener('click', () => selectScene(i, true));
        chip.addEventListener('mouseenter', (e) => {
          e.stopPropagation();
          showCaption(s);
          const a = el.querySelector('.ai-anchor[data-sc="' + i + '"]');
          if (a) a.classList.add('lit');
        });
        chip.addEventListener('mouseleave', () => {
          P('#caption').classList.remove('show');
          const a = el.querySelector('.ai-anchor[data-sc="' + i + '"]');
          if (a) a.classList.remove('lit');
        });
        host.appendChild(chip);
      });
    });
  }

  function updateSums() {
    if ($('#sumScenes')) {
      $('#sumScenes').textContent = state.scenes.length;
      $('#sumDur').textContent = state.total ? (state.total/1000).toFixed(1).replace(/\.0$/, '') + 's' : '0s';
      $('#sumSkills').textContent = new Set(state.scenes.map(s => s.skill)).size;
    }
    renderOrchestration();
    P('#timeTxt').textContent = '00:00 / ' + fmt(state.total);
    if (!state.playing) P('#tlFill').style.width = '0%';
    // 没有剧本就没有可播的东西：阅读界面不该摆一条空的播放器
    document.body.classList.toggle('has-script', !!state.scenes.length);
  }

  /* ---------------------------------------------------------
     十二、技能库
     --------------------------------------------------------- */
  /* 配色跟目录同源（lib/effects.ts）：新增分类只改那一处 */
  const CAT_COLOR = CAT_COLOR_MAP;

  function skillSampleHTML(s, animate) {
    const txt = s.level === 'char' ? '责任主体' : s.level === 'num' ? '100' : '关键要求';
    /* 批注/印记类不改"字怎么动"，改的是"纸上多一笔" —— 预览也得画出那一笔，
       否则卡片上只有一行字，用户还是不知道它跟别的有什么区别。 */
    if (s.kind === 'mark') {
      const t = s.id === 'gong' ? '市政府' : s.id === 'seal4' ? '阅' : s.id === 'ring' ? '关键' : '重点';
      return `<span class="smk smk-${s.id}${animate ? ' on' : ''}">${t}</span>`;
    }
    /* 静态态：不动，避免 20 多张卡同时播放导致排版抖动 */
    if (!animate) {
      return `<span class="sstat" style="--c:${CAT_COLOR[s.cat] || '#CFCDC7'}">${txt}</span>`;
    }
    if (s.level === 'char') {
      const chars = Array.from(txt).map((c, i) =>
        `<span class="char" style="--i:${i};animation-delay:${i * 30}ms">${c}</span>`).join('');
      return `<span class="fx-${s.id}" style="--fx-dur:1300ms">${chars}</span>`;
    }
    return `<span class="fx-${s.id}" style="--fx-dur:1400ms">${txt}</span>`;
  }

  /* 技能库按"字怎么出来 → 纸上留下什么"分组。
     「批阅 / 印记」放在同一屏里靠前的位置：它们是这套阅读器里最像
     "有人看过"的东西，平铺到底部就等于没有。 */
  const CAT_ORDER = ['入场', '强调', '警示', '数据', '聚焦', '解密', '批阅', '印记', '收束'];

  function renderSkills() {
    const groups = new Map();
    SKILLS.forEach(s => {
      if (!groups.has(s.cat)) groups.set(s.cat, []);
      groups.get(s.cat).push(s);
    });
    const order = CAT_ORDER.filter(c => groups.has(c))
      .concat([...groups.keys()].filter(c => !CAT_ORDER.includes(c)));
    $('#skillGrid').innerHTML = order.map(cat => `
      <div class="skgrp">${cat}<i>${groups.get(cat).length}</i></div>
      ${groups.get(cat).map(s => `
      <div class="skill" data-skill="${s.id}">
        <div class="sname">${s.name}<i>${s.cat}</i></div>
        <div class="sdemo">${skillSampleHTML(s, false)}</div>
        <div class="sdesc">${s.desc}</div>
      </div>`).join('')}`).join('');
    $$('#skillGrid .skill').forEach(card => {
      const id = card.dataset.skill;
      const d = $('.sdemo', card);
      card.onmouseenter = () => { d.innerHTML = skillSampleHTML(SKILL_MAP[id], true); };
      card.onmouseleave = () => { d.innerHTML = skillSampleHTML(SKILL_MAP[id], false); };
      card.onclick = () => applySkillToSelection(id);
    });
    const scEl = $('#skillCount'); if (scEl) scEl.textContent = SKILLS.length;
    renderSkillJson(SKILLS[0].id);
  }

  function renderSkillJson(id) {
    const s = SKILL_MAP[id];
    $('#skillJson').innerHTML =
`{
  <span class="tk">"skill"</span>: <span class="ts">"${s.id}"</span>,
  <span class="tk">"name"</span>: <span class="ts">"${s.name}"</span>,
  <span class="tk">"renderer"</span>: <span class="ts">"${s.level}"</span>,
  <span class="tk">"matchTags"</span>: [<span class="ts">"${s.tags.join('","')}"</span>],
  <span class="tk">"params"</span>: {
    <span class="tk">"intensity"</span>: 1.0,   <span style="color:#5A5F69">// 0.5 ~ 2.0</span>
    <span class="tk">"duration"</span>: 1200,   <span style="color:#5A5F69">// ms</span>
    <span class="tk">"stagger"</span>: 34       <span style="color:#5A5F69">// 逐字间隔</span>
  },
  <span class="tk">"desc"</span>: <span class="ts">"${s.desc}"</span>
}`;
  }

  function applySkillToSelection(id) {
    /* 优先作用于选中段落；其次作用于当前幕所在段落 */
    let idx = state.selected;
    if (idx < 0 && state.cursor >= 0 && state.scenes[state.cursor]) idx = state.scenes[state.cursor].p;
    if (idx < 0) { toast(inPaper() ? '先在纸面上点一个段落，再选效果' : '先在剧本里点开要改的那一幕，再选效果'); return; }

    const cur = state.scenes[state.cursor];
    if (cur && cur.p === idx) {
      cur.skill = id;
      cur.tag = '手动';
      renderScenes(); highlightScene(state.cursor); buildXml();
      notifyScenes();                   /* 先同步新剧本，再试演，纸上才会显示新效果 */
      auditionScene(state.cursor);
      toast('已把本幕换成「' + SKILL_MAP[id].name + '」');
    } else {
      /* 新的一幕要带 target：没有 target 就等于"作用于整段"，
         朱批/压圈这类批注会横跨整整一段，看起来像乱涂。 */
      const raw = blockText(idx) || '';
      const tgt = firstSentence(raw) || raw.slice(0, 24);
      const isMark = MARK_IDS.includes(id);
      const s = {
        id: 'm' + Date.now(), p: idx, tag: '手动', skill: id, target: tgt,
        text: (tgt || raw.slice(0, 34)) + (tgt && tgt.length < raw.length ? '…' : ''),
        why: '手动追加：用户指定该段落使用该效果',
        intensity: 1, dur: isMark ? 1600 : 1200, hold: 500
      };
      state.scenes.push(s);
      state.cursor = state.scenes.length - 1;
      recomputeTimeline(); renderScenes(); renderMarks(); updateSums(); buildXml();
      notifyScenes();
      auditionScene(state.cursor);
      toast('已新增一幕：' + SKILL_MAP[id].name + (tgt ? '（作用：' + tgt.slice(0, 12) + '…）' : ''));
    }
  }

  /** 取一段正文的第一句，作为新幕默认的作用文字（可再在纸上改选） */
  function firstSentence(t) {
    const s = String(t || '').trim();
    if (!s) return '';
    const m = s.match(/^[^。；！？]{4,28}[。；！？]?/);
    return (m ? m[0] : s.slice(0, 20)).replace(/[。；！？]$/, '');
  }

  /* ---------------------------------------------------------
     十三、XML / 导出
     --------------------------------------------------------- */
  // 剧本一旦被改，后台那份 XML 就过期了：作废它，绝不拿前端模板伪造一份。
  function invalidateXml() {
    state.xml = '';
    const el = $('#xmlPreview');
    if (el) el.textContent = '// 剧本已改动。点「下载表演场景 XML」由后台重新生成。';
  }
  const buildXml = invalidateXml;  // 兼容旧调用点

  async function downloadXml() {
    if (!BLOCKS.length || !state.scenes.length) { toast('还没有可导出的剧本'); return; }
    try {
      const fresh = await callApi('/api/scenes/xml', {
        docId: state.docId,
        paragraphs: BLOCKS.map(b => ({ k: b.k, t: b.t || b.l || '' })),
        role: state.role,
        scenes: state.scenes
      }, 15000);
      if (fresh && fresh.xml) {
        state.xml = fresh.xml;
        if ($('#xmlPreview')) $('#xmlPreview').textContent = fresh.xml;
      } else throw new Error('后台未返回 XML');
    } catch (e) {
      toast('导出失败：后台未返回 XML（' + e.message + '）');
      return;
    }
    const blob = new Blob([state.xml], { type: 'application/xml;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.docTitle || 'document') + '.perform.xml';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    toast('已导出表演场景 XML');
  }

  /* ---------------------------------------------------------
     十四、后台编排服务
     编排、技能校验、模型调用、密钥全在 xiyue-agent（Python）。
     浏览器只发「段落 + 角色」，收「剧本 + XML」，不再持有任何 apiKey。
     --------------------------------------------------------- */
  function docPayload() {
    return {
      docId: state.docId,
      paragraphs: BLOCKS.map(b => ({ k: b.k, t: b.t || b.l || '' })),
      role: state.role,
      engine: state.svc.engine,
      capabilities: state.svc.capabilities || undefined
    };
  }

  async function callApi(path, body, timeoutMs, method) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), timeoutMs || 60000);
    try {
      const res = await fetch(apiUrl(path), {
        method: method || (body ? 'POST' : 'GET'),
        signal: ctrl.signal,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || ('HTTP ' + res.status));
      return data;
    } finally {
      clearTimeout(to);
    }
  }

  function renderCaps() {
    const box = $('#capSwitch'); if (!box) return;
    const fields = state.svc.capSchema && state.svc.capSchema.fields || {};
    const names = Object.keys(fields);
    if (!names.length) { box.innerHTML = '<span class="hint">能力清单未加载</span>'; return; }
    const cpp = state.svc.capSchema.recommendedCppProfile || {};
    const cur = state.svc.capabilities || Object.fromEntries(names.map(n => [n, true]));
    let html = '<button class="preset ' + (state.svc.capProfile === 'full' ? 'on' : '') + '" data-cap-set="full">全能力（HTML 验证器）</button>'
      + '<button class="preset ' + (state.svc.capProfile === 'cpp' ? 'on' : '') + '" data-cap-set="cpp">C++ 只读预览档（推荐）</button>';
    html += names.map(n => '<button class="' + (cur[n] ? 'on' : '') + '" data-cap="' + n + '" title="' + (fields[n] || '') + '">' + n + '</button>').join('');
    box.innerHTML = html;
    $('#capState').textContent = state.svc.capProfile === 'cpp' ? 'C++ 档' : state.svc.capProfile === 'custom' ? '自定义' : '全能力';
  }

  async function loadCapSchema() {
    try {
      state.svc.capSchema = await callApi('/api/skills/capabilities', null, 5000);
      renderCaps();
    } catch (e) { $('#capHint').textContent = '能力清单加载失败：' + e.message; }
  }

  async function refreshService() {
    try {
      const h = await callApi('/api/health', null, 4000);
      state.svc.available = true;
      state.svc.provider = h.llm ? h.llm.provider : 'off';
      state.svc.model = (h.llm && h.llm.model) || '';
      state.svc.skills = h.skills || 0;
      const on = !!(h.llm && (h.llm.configured || h.llm.mock));
      P('#btnModel').classList.toggle('on', on);
      P('#btnModel').innerHTML = '<span class="ic">\u2699</span>' + (on ? 'AI 服务 · 已接模型' : 'AI 服务');
      return h;
    } catch (e) {
      state.svc.available = false;
      P('#btnModel').classList.remove('on');
      P('#btnModel').innerHTML = '<span class="ic">\u2699</span>AI 服务 · 未连接';
      return null;
    }
  }

  /**
   * 读 `/api/analyze/stream` 的事件流。
   * 每个事件都是服务端当场发生的事（第几轮请求、调了什么工具、回执给了什么账目），
   * 不是定时器编出来的「思考中…」——所以它显示得慢，就是模型真的慢。
   */
  async function aiAnalyzeStream(onEvent) {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 120000);
    try {
      let res;
      try {
        res = await fetch(apiUrl('/api/analyze/stream'), {
          method: 'POST',
          signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(docPayload())
        });
      } catch (e) {
        throw Object.assign(new Error(e.message), { streamUnsupported: true });
      }
      if (res.status === 404 || res.status === 405) {
        throw Object.assign(new Error('该后端没有流式接口'), { streamUnsupported: true });
      }
      if (!res.ok || !res.body) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.detail || ('HTTP ' + res.status));
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let final = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let cut;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, cut);
          buf = buf.slice(cut + 2);
          for (const line of chunk.split('\n')) {
            if (line.indexOf('data: ') !== 0) continue;
            let ev;
            try { ev = JSON.parse(line.slice(6)); } catch (e) { continue; }
            if (ev.t === 'result') final = ev.data;
            else if (ev.t === 'error') throw new Error(ev.msg || '编排失败');
            else if (onEvent) onEvent(ev);
          }
        }
      }
      if (!final) throw new Error('编排流断开了，没拿到结果');
      return final;
    } finally {
      clearTimeout(to);
    }
  }

  async function aiAnalyze(onEvent) {
    let data;
    try {
      data = await aiAnalyzeStream(onEvent);
    } catch (e) {
      /* 老后端没有流式接口时退回一次性请求：功能不降级，只是看不到过程 */
      if (!e || !e.streamUnsupported) throw e;
      if (onEvent) onEvent({ t: 'phase', msg: '后端不支持事件流，改为一次性请求（看不到中间过程）' });
      data = await callApi('/api/analyze', docPayload(), 90000);
    }
    if (data.xml) state.xml = data.xml;
    /* 编排成功后，把这份剧本挂到一个后端 job 上 —— 后续「继续修改」走
       /api/jobs/{id}/chat 让 AI 理解意图定向改，而不是本地正则猜。
       建 job + 把 scenes 写进 perform 产物，chat / retry / revert 才有现场可改。 */
    try {
      const created = await callApi('/api/jobs', docPayload(), 20000);
      const jobId = created.job && created.job.id;
      if (jobId && Array.isArray(data.scenes) && data.scenes.length) {
        const perf = {
          scenes: data.scenes.map(s => ({
            p: s.p, skill: s.skill, tag: s.tag, target: s.target,
            text: s.text, why: s.why, intensity: s.intensity, dur: s.dur, hold: s.hold
          }))
        };
        await callApi(`/api/jobs/${jobId}/stages/perform`, { artifact: perf }, 20000, 'PUT');
        state.jobId = jobId;
      }
    } catch (e) {
      /* 建 job 失败不阻塞编排：仍可看剧本、播放；只是对话微调退化为本地指令 */
      state.jobId = '';
    }
    return data;
  }

  /** 对话微调：把一句话交给后端 AI，让它理解意图并定向修改剧本。
      返回更新后的 scenes；失败返回 null，由调用方回退本地指令。
      注意 propagate=false：job 的流水线只有 perform 产物（analyze 直编 + 手动写回），
      classify/outline/plan 没跑，propagate=true 会触发 guard 的前序检查而 409。 */
  async function aiChat(message) {
    if (!state.jobId) return null;
    try {
      const res = await callApi(`/api/jobs/${state.jobId}/chat`, { message, propagate: false }, 60000);
      const perf = res.job && res.job.artifacts && res.job.artifacts.perform;
      if (!perf || !Array.isArray(perf.scenes)) return null;
      /* 用改后的 scenes 单独刷新 XML：chat(propagate=false) 不跑 guard，job.xml 是旧的 */
      let xml = res.job.xml || '';
      try {
        const fresh = await callApi('/api/scenes/xml', {
          docId: state.docId,
          paragraphs: BLOCKS.map(b => ({ k: b.k, t: b.t || b.l || '' })),
          role: state.role,
          scenes: perf.scenes
        }, 15000);
        if (fresh && fresh.xml) xml = fresh.xml;
      } catch (e) { /* XML 刷新失败不阻塞，保留旧值 */ }
      return {
        scenes: perf.scenes,
        xml,
        turn: res.turn || null
      };
    } catch (e) {
      return null;
    }
  }

  function scenePayload() {
    return state.scenes.map(s => ({
      p: s.p, skill: s.skill, tag: s.tag, target: s.target,
      text: s.text, why: s.why, intensity: s.intensity, dur: s.dur, hold: s.hold
    }));
  }

  /** 定向重编要有「现场」：没有 job 就现建一个，把当前剧本写进 perform。 */
  async function ensureJob() {
    if (state.jobId) return state.jobId;
    const created = await callApi('/api/jobs', docPayload(), 20000);
    const jobId = created.job && created.job.id;
    if (!jobId) return '';
    if (state.scenes.length) {
      await callApi(`/api/jobs/${jobId}/stages/perform`, { artifact: { scenes: scenePayload() } }, 20000, 'PUT');
    }
    state.jobId = jobId;
    return jobId;
  }

  /** AI 重编：scope='scene' 只重排这一幕，scope='para' 只重排这一幕所在的整段。
      这是「我只想改这一处」的正解 —— 以前只有整篇 chat，模型一改就顺手动了别处。 */
  async function aiRevise(scope, i) {
    const s = state.scenes[i];
    if (!s) return;
    const text = (state.aiDraft[i] || '').trim();
    if (!text) {
      toast('先写一句要怎么改，比如「太吵了，换克制的手法，落点还留在 17 处」');
      return;
    }
    if (state.aiBusy >= 0) return;
    const para = s.p;
    const label = scope === 'para' ? `第 ${para} 段` : `第 ${i + 1} 幕`;
    state.aiBusy = i;
    renderScenes();
    say(`正在让 AI 重编${label}：${text}`, { title: 'AI 重编' });
    try {
      const jobId = await ensureJob();
      if (!jobId) throw new Error('后端任务没建起来');
      /* 先把眼前这份剧本同步给后端再改：用户可能刚上移/删过幕，
         后端若还拿着旧数组，s5 指的就不是他点的那一幕。 */
      await callApi(`/api/jobs/${jobId}/stages/perform`, { artifact: { scenes: scenePayload() } }, 20000, 'PUT');
      const url = scope === 'para'
        ? `/api/jobs/${jobId}/paragraphs/${para}/retry`
        : `/api/jobs/${jobId}/scenes/s${i + 1}/retry`;
      const res = await callApi(url, { instruction: text }, 90000);
      const perf = res.job && res.job.artifacts && res.job.artifacts.perform;
      if (!perf || !Array.isArray(perf.scenes) || !perf.scenes.length) throw new Error('模型没有给出可用的幕');
      state.scenes = perf.scenes.map(x => Object.assign({}, x));
      /* 重编可能把一段拆成几幕：光标落到这一段的第一幕，别停在一个已不存在的下标上 */
      let at = scope === 'para' ? state.scenes.findIndex(x => x.p === para) : Math.min(i, state.scenes.length - 1);
      if (at < 0) at = Math.min(i, state.scenes.length - 1);
      state.cursor = at;
      state.openScene = at;
      state.aiDraft[i] = '';
      delete state.aiDraft[at];
      recomputeTimeline(); renderScenes(); renderMarks(); updateSums(); buildXml();
      notifyScenes();
      auditionScene(at);
      const sum = (res.turn && res.turn.summary) || `${label}已重编`;
      say(sum, { title: 'AI 重编' });
    } catch (e) {
      toast('重编失败：' + (e.message || e));
      say('这次重编没成功：' + (e.message || e) + '。剧本保持原样。', { title: 'AI 重编' });
    } finally {
      state.aiBusy = -1;
      renderScenes();
    }
  }

  /* 服务状态弹层：只读状态 + 引擎选择，不设任何密钥输入框 */
  function openServiceDialog() {
    const old = $('#modelModal');
    if (old) { old.remove(); return; }
    const m = document.createElement('div');
    m.id = 'modelModal';
    m.style.cssText = 'position:fixed;inset:0;z-index:90;display:grid;place-items:center;background:rgba(4,5,8,.72);backdrop-filter:blur(6px)';
    const ok = state.svc.available;
    const line = (k, v, color) => `<div class="fld" style="display:flex;gap:10px;align-items:baseline">
        <label style="width:56px;color:var(--muted)">${k}</label>
        <span style="flex:1;font-family:var(--mono);font-size:11px;color:${color || 'var(--txt)'}">${esc(v)}</span></div>`;
    m.innerHTML = `<div style="width:480px;border:1px solid var(--line2);border-radius:14px;background:#12141A;padding:20px;box-shadow:0 30px 80px rgba(0,0,0,.6)">
      <h3 style="margin:0 0 4px;font-size:14px">后台编排服务</h3>
      <p style="margin:0 0 14px;font-size:11px;color:var(--muted);line-height:1.7">
        剧本由 xiyue-agent 生成：文种识别 → 要素抽取 → 技能匹配 → 工具调用编排 → 守护层校验 → 场景 XML。<br>
        模型密钥只配在服务端 <code style="color:var(--gold)">.env</code>，浏览器不接触、也不保存。
      </p>
      ${line('服务', ok ? '已连接 · ' + (state.svc.base ? state.svc.base.replace(/^https?:\/\//, '') : '同源 /api') : '未连接（回退浏览器内置规则）', ok ? '#8FBF7F' : '#D98A6A')}
      ${line('模型', ok ? (state.svc.provider === 'off' ? '未启用（规则导演）' : state.svc.provider + ' · ' + (state.svc.model || '默认')) : '—')}
      ${line('技能库', ok ? state.svc.skills + ' 个（服务端注册表）' : '浏览器内置 16 个')}
      <div class="fld" style="margin-top:14px;display:flex;gap:8px;align-items:center">
        <label style="width:56px;color:var(--muted)">引擎</label>
        <button data-engine="auto" class="eng" style="flex:1;height:30px;border-radius:8px;border:1px solid var(--line);cursor:pointer;font-size:11px">自动（优先模型，失败回退）</button>
        <button data-engine="rule" class="eng" style="flex:1;height:30px;border-radius:8px;border:1px solid var(--line);cursor:pointer;font-size:11px">本地规则</button>
      </div>
      <p style="margin:10px 0 0;font-size:10.5px;color:var(--dim);line-height:1.6">
        服务端未配置密钥时，「自动」会自动落到规则导演 —— 整条链路仍完整，只是编排由确定性规则完成。
      </p>
      <div class="row" style="display:flex;gap:8px;margin-top:16px">
        <button id="svcReplay" style="flex:1;height:34px;border:none;border-radius:8px;background:linear-gradient(150deg,#EFC478,#D19C3E);color:#221905;font-weight:600;cursor:pointer">重新编排</button>
        <button id="svcClose" style="width:80px;height:34px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--sub);cursor:pointer">关闭</button>
      </div>
    </div>`;
    document.body.appendChild(m);

    const paint = () => $$('.eng', m).forEach(b => {
      const on = b.dataset.engine === state.svc.engine;
      b.style.background = on ? 'rgba(229,180,92,.16)' : 'transparent';
      b.style.borderColor = on ? 'var(--gold)' : 'var(--line)';
      b.style.color = on ? 'var(--gold)' : 'var(--sub)';
    });
    paint();
    $$('.eng', m).forEach(b => {
      b.onclick = () => { state.svc.engine = b.dataset.engine; paint(); };
    });

    $('#svcClose').onclick = () => m.remove();
    m.onclick = e => { if (e.target === m) m.remove(); };
    $('#svcReplay').onclick = () => {
      m.remove();
      toast(state.svc.engine === 'rule' ? '按本地规则重新编排…' : '已提交后台编排…');
      orchestrate();
    };
  }

  /* ---------------------------------------------------------
     十五、氛围音 / 配音 / 粒子
     --------------------------------------------------------- */
  let actx = null, amb = null;

  function toggleAmbient() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { toast('当前浏览器不支持音频'); return; }
    if (!actx) actx = new AC();
    if (actx.state === 'suspended') actx.resume();

    if (amb) {
      amb.g.gain.cancelScheduledValues(actx.currentTime);
      amb.g.gain.linearRampToValueAtTime(0.0001, actx.currentTime + 0.7);
      setTimeout(() => { amb && amb.oscs.forEach(o => { try { o.stop(); } catch (e) {} }); amb = null; }, 800);
      return;
    }
    const g = actx.createGain();
    g.gain.value = 0.0001;
    g.connect(actx.destination);
    const filt = actx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 480;
    filt.connect(g);
    const oscs = [55, 82.5, 110.3].map((f, i) => {
      const o = actx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      o.detune.value = i * 3 - 3;
      o.connect(filt);
      o.start();
      return o;
    });
    g.gain.linearRampToValueAtTime(0.03, actx.currentTime + 2.2);
    amb = { g, oscs };
  }

  function speak(text) {
    if (!('speechSynthesis' in window)) return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text).replace(/\s+/g, ''));
      u.lang = 'zh-CN';
      u.rate = 1.06;
      u.pitch = 0.94;
      speechSynthesis.speak(u);
    } catch (e) {}
  }

  const cvs = P('#fxCanvas');
  let ctx2d = null, parts = [], praf = 0;
  function fitCanvas() {
    if (!inPaper()) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cvs.width = window.innerWidth * dpr;
    cvs.height = window.innerHeight * dpr;
    ctx2d = cvs.getContext('2d');
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function burst(x, y, color, n) {
    if (!ctx2d) fitCanvas();
    for (let i = 0; i < (n || 24); i++) {
      const a = Math.random() * Math.PI * 2, sp = 0.8 + Math.random() * 4.2;
      parts.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 0.8,
        life: 1, size: 0.8 + Math.random() * 2.2, color
      });
    }
    if (!praf) praf = requestAnimationFrame(stepParts);
  }
  function stepParts() {
    ctx2d.clearRect(0, 0, window.innerWidth, window.innerHeight);
    parts = parts.filter(p => p.life > 0);
    parts.forEach(p => {
      p.x += p.vx; p.y += p.vy; p.vy += 0.06; p.vx *= 0.985; p.life -= 0.014;
      ctx2d.globalAlpha = Math.max(0, p.life);
      ctx2d.fillStyle = p.color;
      ctx2d.beginPath();
      ctx2d.arc(p.x, p.y, p.size * Math.max(.4, p.life), 0, Math.PI * 2);
      ctx2d.fill();
    });
    ctx2d.globalAlpha = 1;
    praf = parts.length ? requestAnimationFrame(stepParts) : 0;
    if (!parts.length) ctx2d.clearRect(0, 0, window.innerWidth, window.innerHeight);
  }

  /* ---------------------------------------------------------
     十六、自然语言微调
     --------------------------------------------------------- */
  const SYN = [
    [/故障|闪断|乱码|卡顿/, 'glitch'],
    [/闪烁|闪一下|闪起来/, 'blink'],
    [/旋转|翻转|转起来/, 'rotate3d'],
    [/打字|打印|逐字出/, 'typewriter'],
    [/扫|激光|光带/, 'scan'],
    [/划线|荧光笔|勾出/, 'marker'],
    [/数字|滚数/, 'countup'],
    [/印章|盖章|落款/, 'stamp'],
    [/波浪|起伏|跳跃|跳一下/, 'wave'],
    [/震|抖动|告警|警报|预警/, 'shake'],
    [/聚光|聚焦|突出/, 'spotlight'],
    [/色散|重影|故障色/, 'chroma'],
    [/呼吸|发光|金光|金/, 'glow'],
    [/上浮|淡入|飘/, 'slide'],
    [/揭示|开场|拉开/, 'reveal'],
    [/解密|破解/, 'decode']
  ];
  const ORD = { '一':1, '二':2, '三':3, '四':4, '五':5, '六':6, '七':7, '八':8, '九':9, '十':10, '十一':11, '十二':12, '十三':13, '十四':14, '十五':15, '十六':16, '十七':17 };

  function matchSkill(t) {
    for (const [re, id] of SYN) if (re.test(t)) return id;
    return null;
  }
  function matchPara(t) {
    const m = t.match(/第\s*([一二三四五六七八九十\d]+)\s*(?:段|句|块|行)/);
    if (m) {
      const n = ORD[m[1]] || parseInt(m[1], 10);
      const list = $$('.fx-para');
      const el = list[n - 1];
      if (el) return +el.dataset.idx;
    }
    if (/标题/.test(t)) return 2;
    if (/总体目标|目标|指标|数据/.test(t)) return 6;
    if (/任务|排查/.test(t)) return 8;
    if (/分工|责任|主体/.test(t)) return 12;
    if (/风险|追责|红线/.test(t)) return 14;
    if (/落款|签发|盖章/.test(t)) return 15;
    return null;
  }

  function bump(k) {
    if (!state.scenes.length) { orchestrate(); return; }
    state.scenes.forEach(s => { s.intensity = Math.min(2, Math.max(0.5, (s.intensity || 1) * k)); });
    renderScenes(); highlightScene(state.cursor);
    auditionScene(Math.max(0, state.cursor));
  }

  /**
   * 一句话指令 = 一轮对话。
   * 每次输入先落一条「你」，再按分支给出「阅读器」的回复；
   * 能本地做的就地做完并说清楚改了什么，不能的就整篇重排（走 orchestrate 自己那套步骤）。
   */
  function handleCommand(raw) {
    const t = (raw || '').trim();
    if (!t) return;
    const b = $('#chatInput'); if (b) b.value = '';

    chatPush({ role: 'me', text: t });
    switchPane('chat');
    openPanel();

    if (/导出|生成xml|下载/.test(t)) {
      downloadXml();
      say('剧本已导出为场景 XML（看浏览器下载）。', { title: '导出' });
      return;
    }
    if (/重新编排|重排|再来一遍|重新表演|编一遍|编排一下/.test(t)) { orchestrate(); return; }
    if (/配音/.test(t)) { toggleVoice(); say(state.voice ? '配音已开，字幕由浏览器语音朗读。' : '配音已关。', { title: '配音' }); return; }
    if (/音乐|氛围|bgm/i.test(t)) { toggleAmbientBtn(); say(state.ambient ? '氛围音已开。' : '氛围音已关。', { title: '氛围音' }); return; }

    /* —— 继续修改优先交给真实 AI ——
       后端已接 DeepSeek 且本次编排建了 job 时，把自然语言交给 /api/jobs/{id}/chat，
       由模型理解「要改哪一幕、改成什么样」并定向修改，而不是用本地正则猜。
       只有 AI 不可用 / 没建成 job / 失败时，才回退到下面的本地正则指令。 */
    if (state.svc.available && state.jobId && state.scenes.length) {
      const runMsg = chatPush({
        role: 'ai', title: '修改中',
        text: '交给模型理解你的意图，定向调整剧本…',
        steps: [{ k: 'llm', name: '模型修订', st: 'run', label: '理解中…' }], t0: Date.now()
      });
      const prevRun = state.runMsg; state.runMsg = runMsg.id;
      aiChat(t).then(result => {
        if (!result) {
          chatPatch(runMsg.id, { title: '改用本地指令', text: '模型修订没走通，改用本地规则理解这句话。', steps: [] });
          state.runMsg = prevRun;
          handleCommandLocal(t);
          return;
        }
        /* 把 AI 改好的剧本落地：同步 scenes / xml，并派发给舞台重演 */
        state.scenes = result.scenes.map(s => ({
          id: s.id, p: s.p, tag: s.tag, skill: s.skill,
          target: s.target || null, text: s.text || '', why: s.why || '',
          intensity: +s.intensity || 1, dur: +s.dur || 1200, hold: +s.hold || 500
        }));
        state.xml = result.xml || state.xml;
        recomputeTimeline(); renderScenes(); renderMarks(); updateSums();
        notifyScenes();
        const box = $('#xmlPreview'); if (box) box.textContent = state.xml || '// 后台未返回场景 XML';
        const sum = result.turn && result.turn.summary;
        chatPatch(runMsg.id, {
          title: '已修改',
          cost: ((Date.now() - (runMsg.t0 || Date.now())) / 1000).toFixed(1) + 's',
          text: (sum || '已按你的要求调整剧本') + '。',
          steps: [{ k: 'llm', name: '模型修订', st: 'done', label: '已生效' }]
        });
        state.runMsg = -1;
        toast('已按你的要求修改剧本');
      }).catch(() => {
        chatPatch(runMsg.id, { title: '改用本地指令', text: '模型修订失败，改用本地规则。', steps: [] });
        state.runMsg = prevRun;
        handleCommandLocal(t);
      });
      return;
    }

    handleCommandLocal(t);
  }

  /** 本地规则指令：离线 / 无 job / AI 失败时的兜底，与旧版一致 */
  function handleCommandLocal(t) {
    if (/更炫|炫酷|炸裂|强烈|夸张|加点料/.test(t)) {
      if (!state.scenes.length) { say('还没有剧本。先说一句「编排这份文档」，我编完再加料。', { title: '等一下' }); return; }
      bump(1.32);
      say('全部 ' + state.scenes.length + ' 幕强度 ×1.32，时长已按新参数重算。觉得过了就说「克制一些」。', { title: '整体加强' });
      return;
    }
    if (/克制|低调|收敛|简单点|不要太/.test(t)) {
      if (!state.scenes.length) { say('还没有剧本可收敛。先编一遍。', { title: '等一下' }); return; }
      bump(0.72);
      say('全部 ' + state.scenes.length + ' 幕强度 ×0.72，只保留必要强调。', { title: '整体收敛' });
      return;
    }

    const skill = matchSkill(t);
    const pIdx = matchPara(t);

    if (skill && pIdx != null) {
      const name = (SKILL_MAP[skill] || {}).name || skill;
      const exist = state.scenes.find(s => s.p === pIdx);
      if (exist) {
        exist.skill = skill;
        exist.tag = '手动';
        exist.why = '自然语言微调：' + t;
        state.cursor = state.scenes.indexOf(exist);
        state.openScene = state.cursor;
        recomputeTimeline(); renderScenes(); highlightScene(state.cursor);
        renderMarks(); updateSums(); buildXml();
        notifyScenes();
        auditionScene(state.cursor);
        say('第 ' + (pIdx + 1) + ' 段原来是别的效果，已换成「' + name + '」并试演了一遍。',
          { title: '改一幕', acts: [{ label: '在剧本里调参', act: 'audition', arg: state.cursor }] });
      } else {
        const s = {
          id: 'c' + Date.now(), p: pIdx, tag: '手动', skill,
          text: blockText(pIdx).slice(0, 36) + '…',
          why: '自然语言微调：' + t, intensity: 1, dur: 1300, hold: 500
        };
        state.scenes.push(s);
        state.cursor = state.scenes.length - 1;
        state.openScene = state.cursor;
        recomputeTimeline(); renderScenes(); renderMarks(); updateSums(); buildXml();
        notifyScenes();
        auditionScene(state.cursor);
        say('第 ' + (pIdx + 1) + ' 段原本没有表演，已补一幕「' + name + '」。',
          { title: '补一幕', acts: [{ label: '在剧本里调参', act: 'audition', arg: state.cursor }] });
      }
      return;
    }

    if (skill) {
      if (state.selected < 0) {
        say('已经认到效果「' + ((SKILL_MAP[skill] || {}).name || skill) + '」，但没说是哪一段。在纸上点一段，或说「第三段 ……」。', { title: '缺一段' });
        return;
      }
      applySkillToSelection(skill);
      say('已套用到第 ' + (state.selected + 1) + ' 段。', { title: '改一幕' });
      return;
    }

    if (/第\s*[一二三四五六七八九十\d]+\s*(段|句|块)/.test(t) && /改|换|加|做/.test(t)) {
      say('知道要改哪一段，但没认出效果名。可用的有：旋转 / 闪烁 / 数字滚动 / 印章 / 扫描 / 描红。', { title: '没听懂' });
      return;
    }

    if (state.svc.available) { orchestrate(); return; }
    say('后台没连上，我只能做本地指令：更炫 / 克制 / 第三段闪烁 / 导出剧本。', { title: '离线' });
  }

  /* ---------------------------------------------------------
     十七、UI 绑定
     --------------------------------------------------------- */
  /** 右栏三个视图：编排台（对话）/ 剧本 / 资料 */
  function switchPane(name) {
    state.pane = name;
    if (name === 'chat') state.unread = false;
    $$('.panes button').forEach(b => b.classList.toggle('on', b.dataset.pane === name));
    ['chat', 'script', 'art', 'more'].forEach(k => {
      const el = $('#pane-' + k);
      if (el) el.hidden = (k !== name);
    });
    if (name === 'script') renderScenes();
    updateDot();
    /* 告诉外壳切了哪个页签：切到「剧本」时舞台要停住，让人安心读幕表。
       外壳接住后只暂停、不续播，起幕仍由明确的播放动作决定。 */
    try { window.dispatchEvent(new CustomEvent('xiyue:panel', { detail: { pane: name } })); } catch (e) {}
  }

  function toggleVoice() {
    state.voice = !state.voice;
    P('#btnVoice').classList.toggle('on', state.voice);
    if (!state.voice && window.speechSynthesis) window.speechSynthesis.cancel();
    toast(state.voice ? '配音已开 · 由浏览器语音合成朗读字幕' : '配音已关');
  }
  function toggleAmbientBtn() {
    state.ambient = !state.ambient;
    P('#btnAmbient').classList.toggle('on', state.ambient);
    toggleAmbient();
  }

  let bindAbort = null

  /* 面板与纸面分开绑。
     剧场（3D 演出）里只有编排台，没有纸：这时候若照旧绑 #btnPlay / #caption，
     命中的是舞台自己的播放键与字幕条 —— 同名不同物，按一下空格就会把 3D 演出
     按进 2D 播放器的状态。所以纸面控件只在有 #doc 时才绑。 */
  function bind() {
    if (bindAbort) bindAbort.abort()
    bindAbort = new AbortController()
    bindPanel(bindAbort.signal)
    if (inPaper()) bindPaper(bindAbort.signal)
  }

  function bindPanel(sig) {
    const on = (sel, ev, fn) => { const el = $(sel); if (el) el.addEventListener(ev, fn, sig) }

    /* 舞台在纸上选完一句，把"作用是哪几个字"送回来。
       以前作用文字是 AI/示例写死的，用户改不了 —— 这是唯一能改的口子。
       必须挂在面板侧：3D 演出页里没有纸宿主，bindPaper 根本不会跑。 */
    window.addEventListener('xiyue:target-picked', e => {
      const d = e.detail || {};
      applyPickedTarget(d.scene, d.p, d.text);
    }, sig);

    on('#capSwitch', 'click', e => {
      const set = e.target.closest('[data-cap-set]');
      if (set) {
        if (set.dataset.capSet === 'full') { state.svc.capabilities = null; state.svc.capProfile = 'full'; }
        else {
          const p = state.svc.capSchema && state.svc.capSchema.recommendedCppProfile || {};
          state.svc.capabilities = Object.assign({}, p);
          state.svc.capProfile = 'cpp';
        }
        renderCaps();
        const hint = $('#capHint'); if (hint) hint.textContent = '已切换能力档，下一次「开始编排」按新能力裁剪。';
        return;
      }
      const b = e.target.closest('[data-cap]'); if (!b) return;
      const names = Object.keys((state.svc.capSchema && state.svc.capSchema.fields) || {});
      const cur = Object.assign(Object.fromEntries(names.map(n => [n, true])), state.svc.capabilities || {});
      cur[b.dataset.cap] = !cur[b.dataset.cap];
      state.svc.capabilities = cur;
      state.svc.capProfile = 'custom';
      renderCaps();
      const hint = $('#capHint'); if (hint) hint.textContent = '自定义能力：下一次编排只挑画得出来的技能。';
    });

    /* 常用指令：就在对话框左侧的 ✦，不再单独摆一条任务下达栏 */
    on('#quickChips', 'click', e => {
      const b = e.target.closest('button'); if (!b) return;
      handleCommand(b.dataset.cmd);
    });
    /* 整页唯一的输入框：编排台底部那一行 */
    on('#chatSend', 'click', () => { const i = $('#chatInput'); if (i) handleCommand(i.value) });
    on('#chatInput', 'keydown', e => { if (e.key === 'Enter') handleCommand($('#chatInput').value) });

    on('#chatList', 'click', e => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act, arg = b.dataset.arg != null ? +b.dataset.arg : null;
      if (act === 'script') switchPane('script');
      else if (act === 'orchestrate') orchestrate();
      else if (act === 'cmd') handleCommand(String(b.dataset.arg || ''));
      else if (act === 'play') { switchPane('script'); playAll(0); }
      else if (act === 'audition' && arg != null) { switchPane('script'); selectScene(arg, true); }
    });

    /* 收起按钮没有 data-pane，别被卷进切页 */
    $$('.panes button').forEach(b => {
      if (!b.dataset.pane) return;
      b.onclick = () => switchPane(b.dataset.pane);
    });

    on('#btnOrchestrate', 'click', orchestrate);
    on('#btnPlayScore', 'click', () => {
      if (!state.scenes.length) return;
      switchPane('script');
      playAll(0);
    });
    on('#btnReplay', 'click', () => {
      if (!state.scenes.length) { orchestrate(); return; }
      switchPane('script'); playAll(0);
    });

    on('#btnExport', 'click', downloadXml);
    on('#btnCopy', 'click', async () => {
      try {
        await navigator.clipboard.writeText(JSON.stringify(state.scenes, null, 2));
        toast('剧本 JSON 已复制');
      } catch (e) { toast('复制失败，可手动选中'); }
    });
    on('#btnShare', 'click', async () => {
      const link = 'https://xiyue.demo/p/OFD-2026-37-' + Math.random().toString(36).slice(2, 8);
      try { await navigator.clipboard.writeText(link); } catch (e) {}
      toast('分享链接已生成并复制：' + link);
    });

    /* 这几个开关/弹窗只在纸页外壳里有；剧场里没有对应按钮，P() 落到游离节点 */
    P('#btnVoice').onclick = toggleVoice;
    P('#btnAmbient').onclick = toggleAmbientBtn;
    P('#btnModel').onclick = openServiceDialog;
  }

  function bindPaper(sig) {
    P('#btnPlay').onclick = () => {
      if (state.playing) { stopPlay(); return; }
      if (!state.scenes.length) { orchestrate(); return; }
      const from = (state.cursor >= state.scenes.length - 1 || state.cursor < 0) ? 0 : state.cursor;
      playFrom(from);
    };

    P('#timeline').onclick = e => {
      const r = e.currentTarget.getBoundingClientRect();
      const pct = (e.clientX - r.left) / r.width;
      if (!state.scenes.length) return;
      let idx = 0;
      state.scenes.forEach((s, i) => { if (s._start / state.total <= pct) idx = i; });
      playFrom(idx);
    };

    P('#speedBox').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      state.speed = parseFloat(b.dataset.speed);
      $$('#speedBox button').forEach(x => x.classList.toggle('on', x === b));
      recomputeTimeline(); renderMarks(); updateSums(); buildXml();
      toast('速度 ' + b.textContent);
    };

    P('#btnTheater').onclick = () => {
      const on = document.body.classList.toggle('theater');
      P('#btnTheater').classList.toggle('on', on);
      const mode = P('#topMode'); if (mode) mode.textContent = on ? '剧场模式' : '表演模式';
      setTimeout(fitCanvas, 60);
    };

    /* 点纸面段落 → 直接落到「这一幕」：剧本里对应行展开，没有就提示补一幕。 */
    P('#doc').addEventListener('click', e => {
      const p = e.target.closest('.fx-para');
      if (!p) return;
      const idx = +p.dataset.idx;
      state.selected = idx;
      stopPlay(true);
      clearAllFx(true);
      P('#dstage').classList.add('performing');
      p.classList.add('is-active');
      const si = state.scenes.findIndex(s => s.p === idx);
      if (si >= 0) { switchPane('script'); selectScene(si, false); }
      else {
        switchPane('chat');
        say('第 ' + (idx + 1) + ' 段还没有表演。说一句「第 ' + (idx + 1) + ' 段加印章」，我就补一幕。', { title: '选定段落' });
      }
      openPanel();
      toast('已选中第 ' + (idx + 1) + ' 段');
    });

    document.addEventListener('keydown', e => {
      /* 焦点在输入框/下拉/按钮上时，键归控件：否则在编排台说话时，
         空格会开演、R 会重播、T 会切剧场。 */
      if (shortcutBlocked(e.target)) return;
      if (e.code === 'Space') { e.preventDefault(); const b = P('#btnPlay'); if (b) b.click(); }
      if (e.key === 'r' || e.key === 'R') { if (state.scenes.length) playFrom(0); }
      if (e.key === 't' || e.key === 'T') { const b = P('#btnTheater'); if (b) b.click(); }
    }, sig);

    window.addEventListener('resize', fitCanvas, sig);
  }

  /** 把纸上选中的那句写回这一幕，并立刻重排剧本与试演 */
  function applyPickedTarget(si, p, text) {
    const s = state.scenes[si | 0];
    if (!s) return;
    if (p != null && !isNaN(+p)) s.p = +p;
    s.target = String(text || '').trim();
    if (!s.target) return;
    /* 手动改过的幕要标成手动，免得再被"AI 原样"误导 */
    if (s.tag !== '手动') s.tag = '手动';
    recomputeTimeline(); renderScenes(); renderMarks(); highlightScene(si | 0); updateSums(); buildXml();
    notifyScenes();
    auditionScene(si | 0);
    say('第 ' + ((si | 0) + 1) + ' 幕改成演「' + s.target.slice(0, 18) + (s.target.length > 18 ? '…' : '') + '」。', { title: '改作用文字' });
  }

  /* 播放出口：纸页自己演；剧场交给 3D 舞台（它有一套自己的时间轴与镜头）。
     用事件而不是 import 舞台：装置页不该把 2700 行的演出内核拖进自己的包。 */
  function playAll(startIdx) {
    if (inPaper()) return playFrom(startIdx);
    try {
      window.dispatchEvent(new CustomEvent('xiyue:stage-play', { detail: { from: startIdx || 0 } }));
    } catch (e) {}
  }

  /* ---------------------------------------------------------
     十八、启动
     --------------------------------------------------------- */
  /* 载入真实文档：只把用户粘贴的正文放进 BLOCKS，然后走后台编排 */
  function loadDocument(text) {
    const raw = String(text || '');
    /* 同一份正文再点一次「开始编排」= 只想重排，不该把聊天记录和剧本一起清掉 */
    if (raw === state.docRaw && BLOCKS.length) return true;
    const blocks = parseDoc(raw);
    if (!blocks.length) { toast('正文为空'); return false; }
    state.docRaw = raw;
    BLOCKS = blocks;
    state.docId = 'doc-' + Date.now();
    const titleBlock = blocks.find(b => b.k === 'title') || blocks[0];
    state.docTitle = (titleBlock.t || titleBlock.l || '未命名文档').slice(0, 40);
    state.scenes = [];
    state.xml = '';
    invalidateXml();
    P('#docTitle').textContent = state.docTitle;
    P('#docStat').textContent = blocks.length + ' 段 · ' + docLen(blocks) + ' 字';
    // 切段是此刻真做完的事，步骤据此点亮；模型那一步要等用户点「开始编排」
    syncPipeFromDoc();
    resetChat();
    notifyDoc();
    renderDoc();
    renderScenes();
    updateSums();
    return true;

  }

  function clearDocument() {
    BLOCKS = [];
    state.docRaw = '';
    state.docId = '';
    state.docTitle = '';
    state.scenes = [];
    state.xml = '';
    P('#docTitle').textContent = '未载入文档';
    P('#docStat').textContent = '0 段 · 0 字';
    resetPipe();
    resetChat();
    const ab = $('#analysisBox'); if (ab) { ab.hidden = true; $('#analysisBody').innerHTML = ''; }
    renderDoc();
    renderScenes();
    renderMarks();
    updateSums();
    invalidateXml();
  }

  function init() {
    state.docId = '';
    state.docTitle = '';
    renderDoc();
    resetPipe();
    renderSkills();
    renderMarks();
    bind();
    fitCanvas();
    clearDocument();

    // 文档随页面启动自动就位（正文由应用侧给出，阅读界面不再提供粘贴框）。
    // 只载入文档，绝不自动请求模型 —— 编排完全由用户主动触发，避免每次刷新都烧 token。
    loadDocument(SAMPLE_DOC);
    syncPipeFromDoc();
    resetChat();

    refreshService().then(h => {
      if (!h) return;
      const who = h.llm && h.llm.configured ? (h.llm.provider + ' / ' + h.llm.model) : '规则导演';
      chatPush({ kind: 'note', text: '已连接 · ' + who + ' · 技能 ' + (h.skills || 0) + ' 个' }, 'head');
    });
    loadCapSchema();
  }

  /* 调试出口：控制台可直接 __XY__.play() / __XY__.state.scenes */
  window.__XY__ = {
    state, SKILLS, get BLOCKS() { return BLOCKS; }, orchestrate, playFrom, auditionScene,
    handleCommand, loadDocument, clearDocument, buildXml, refreshService, updateSums,
    play: () => (P('#btnPlay').click())
  };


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

/* ---------------- 剧场右栏（无纸宿主） ----------------
   3D 演出页只需要编排台，不需要那张 2D 纸：纸由舞台自己按 OFD 坐标排。
   所以这里只起「对话 + 剧本 + 技能库」这一半，文档由外壳从 store 送进来，
   保证面板里排的段落和舞台上演的段落是同一份。
   ------------------------------------------------------------------ */
export function startPanel(seed) {
  if (started) { renderScenes(); return; }
  started = true;
  resetPipe();
  renderSkills();
  renderScenes();
  bind();
  applyPanelDoc(seed);
  refreshService().then((h) => {
    if (!h) return;
    const who = h.llm && h.llm.configured ? (h.llm.provider + ' / ' + h.llm.model) : '规则导演';
    chatPush({ kind: 'note', text: '已连接 · ' + who + ' · 技能 ' + (h.skills || 0) + ' 个' }, 'head');
  });
  loadCapSchema();
}

/** 换文档（工作台载入了新正文）：只换面板这一侧的数据，舞台自己会跟着换纸 */
export function setPanelDoc(seed) {
  if (!seed || !seed.blocks || !seed.blocks.length) return;
  const sig = seed.blocks.map(b => b.t || b.l || '').join('\u0001');
  if (sig === state._panelSig) return;
  applyPanelDoc(seed);
}

function applyPanelDoc(seed) {
  if (!seed || !seed.blocks || !seed.blocks.length) { resetChat(); return; }
  BLOCKS = seed.blocks.slice();
  state.docRaw = seed.raw || '';
  state.docTitle = seed.title || '未命名文档';
  state._panelSig = BLOCKS.map(b => b.t || b.l || '').join('\u0001');
  /* 刷新恢复时 store 里还留着上次的剧本：一并接回来，
     否则面板一挂载就会用空数组把舞台上的剧本冲掉。 */
  state.scenes = Array.isArray(seed.scenes) ? seed.scenes.slice() : [];
  syncPipeFromDoc();
  resetChat();
  notifyDoc();
  /* 顺序不能反：updateSums 读的是 state.total，而它由 recomputeTimeline 算出来。
     原来这里是 updateSums() → recomputeTimeline()，于是首屏 19 幕永远显示「0s 时长」，
     要等用户点一次播放才会被另一条路径改对。 */
  recomputeTimeline();
  renderScenes();
  updateSums();
}

/** 离开剧场：停掉这一侧的所有定时与监听（舞台有自己的生命周期） */
export function stopPanel() {
  if (bindAbort) { bindAbort.abort(); bindAbort = null; }
  try { stopPlay(true); } catch (e) {}
  try { cancelAnimationFrame(state.raf); } catch (e) {}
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
