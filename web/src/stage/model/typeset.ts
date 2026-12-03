/**
 * 文本 → 舞台纸页（typeset）
 *
 * 为什么需要它：3D 舞台原来只认 `doc.json` —— 那是 OFD 转换出来的字符级几何
 * （每条 seg 带 x / baseline / adv），换一份文档就得重做 OFD。
 * 而装置页的文档是用户粘贴的纯文本。两边读的不是同一份东西，
 * 所以「从装置页点 3D 演出」看到的永远是另一份公文 —— 看起来就像硬拼上去的两个 demo。
 *
 * 这里把纯文本排成舞台能直接吃的 doc 结构（pages[].segs[] + pages[].lines[]）。
 * 引擎不用改：它本来就只依赖 seg 的坐标与 lines 的行信息。
 *
 * 版式按公文习惯取值（A4 / 三号仿宋 / 28mm 左白边），单位统一 mm，
 * 与引擎一致（引擎再乘 S.K 转 px）。
 */

export type BlockKind =
  | 'redhead'
  | 'docno'
  | 'title'
  | 'addr'
  | 'h1'
  | 'h2'
  | 'item'
  | 'body'
  | 'sign'
  | 'date'
  | 'note'
  | 'page'

export interface SrcBlock {
  k: BlockKind | string
  t?: string
  /** 旧 parseDoc 对发文字号给的是 l/r 两个字段 */
  l?: string
  r?: string
}

export interface StageSeg {
  id: string
  x: number
  baseline: number
  w: number
  fs: number
  adv: number
  fontId: string
  font: string
  text: string
  color: string
  sx: number
  /** 归属段落序号（装置页编排用；引擎不读） */
  p?: number
  /** 段落类型：舞台不再靠"字号大小"猜红头/标题，直接读这里 */
  k?: BlockKind
}

export interface StageLine {
  text: string
  baseline: number
  mm: number
  segs: string[]
  x0: number
  x1: number
}

export interface StagePage {
  index: number
  w: number
  h: number
  segs: StageSeg[]
  images: { res?: string; x: number; y: number; w: number; h: number }[]
  lines: StageLine[]
}

export interface StageBlockRef {
  p: number
  k: BlockKind
  t: string
  page: number
  /** 该段在纸上落到的 seg id（跨页会分到多页），供编排高亮用 */
  segIds: string[]
}

export interface StageDoc {
  name: string
  pageW: number
  pageH: number
  fonts: { id: string; name: string; file: string }[]
  pages: StagePage[]
  /** 文本来源的文档会带上段落索引，OFD 来的 doc.json 没有 */
  blocks?: StageBlockRef[]
  generated?: boolean
}

/* ---------------- 版式常量（mm） ---------------- */
export const PAGE_W = 210.02
export const PAGE_H = 297.01
const MARGIN_L = 28
const MARGIN_R = 26
const TOP = 30
const BOTTOM = 274
const BODY_W = PAGE_W - MARGIN_L - MARGIN_R

const FS_BODY = 5.63 // 三号仿宋
const FS_TITLE = 7.747 // 二号小标宋
const FS_REDHEAD = 16.5 // 红头（原公文约 22.9，这里压一点避免两行占掉半页）
const LEAD_BODY = 7.55
const LEAD_TITLE = 11.6

/**
 * 字体选择说明：
 * 内嵌的 font_10_10.ttf / font_17_17.ttf 是**原公文的子集字体** —— 只包含那份文档用到的字。
 * 用它渲染别的正文，缺字会得到 0 宽字形，整行被压成一团（实测「临环发〔2026〕27 号」13 字只有 53px）。
 * 所以文本排版一律走系统字体栈，不碰子集字体。id 前缀 sys- 由引擎的 familyFor 识别。
 */
const FONT_FS = 'sys-fs'
const FONT_XBS = 'sys-xbs'
const FONT_HT = 'sys-ht'
const NAME_FS = '系统仿宋'
const NAME_XBS = '系统宋体'
const NAME_HT = '系统黑体'

const RED = '#C8102E'

interface Style {
  fs: number
  fontId: string
  font: string
  color: string
  align: 'left' | 'center' | 'right'
  indent: number // 首行缩进（字）
  lead: number
  before: number // 段前距
  after: number
}

const STYLE: Record<BlockKind, Style> = {
  redhead: { fs: FS_REDHEAD, fontId: FONT_XBS, font: NAME_XBS, color: RED, align: 'center', indent: 0, lead: FS_REDHEAD * 1.35, before: 0, after: 6 },
  docno: { fs: FS_BODY, fontId: FONT_FS, font: NAME_FS, color: '', align: 'center', indent: 0, lead: LEAD_BODY, before: 2, after: 8 },
  title: { fs: FS_TITLE, fontId: FONT_XBS, font: NAME_XBS, color: '', align: 'center', indent: 0, lead: LEAD_TITLE, before: 2, after: 7 },
  addr: { fs: FS_BODY, fontId: FONT_FS, font: NAME_FS, color: '', align: 'left', indent: 0, lead: LEAD_BODY, before: 0, after: 0 },
  h1: { fs: FS_BODY, fontId: FONT_HT, font: NAME_HT, color: '', align: 'left', indent: 2, lead: LEAD_BODY, before: 2, after: 0 },
  h2: { fs: FS_BODY, fontId: FONT_HT, font: NAME_HT, color: '', align: 'left', indent: 2, lead: LEAD_BODY, before: 0, after: 0 },
  item: { fs: FS_BODY, fontId: FONT_FS, font: NAME_FS, color: '', align: 'left', indent: 2, lead: LEAD_BODY, before: 0, after: 0 },
  body: { fs: FS_BODY, fontId: FONT_FS, font: NAME_FS, color: '', align: 'left', indent: 2, lead: LEAD_BODY, before: 0, after: 0 },
  sign: { fs: FS_BODY, fontId: FONT_FS, font: NAME_FS, color: '', align: 'right', indent: 0, lead: LEAD_BODY, before: 8, after: 0 },
  date: { fs: FS_BODY, fontId: FONT_FS, font: NAME_FS, color: '', align: 'right', indent: 0, lead: LEAD_BODY, before: 0, after: 0 },
  note: { fs: FS_BODY, fontId: FONT_FS, font: NAME_FS, color: '', align: 'center', indent: 0, lead: LEAD_BODY, before: 4, after: 0 },
  page: { fs: FS_BODY, fontId: FONT_FS, font: NAME_FS, color: '', align: 'center', indent: 0, lead: LEAD_BODY, before: 0, after: 0 },
}

/** 行首禁则：这些标点不能落在一行开头 */
const NO_START = new Set('，。、；：！？）》」』】…”,.;:!?)]}'.split(''))

/** 单个字符的步进宽度（mm）。中文/全角标点按一个字号，西文约半个。 */
export function charWidth(ch: string, fs: number): number {
  if (ch === ' ' || ch === '\u3000') return fs * (ch === ' ' ? 0.5 : 1)
  const cp = ch.codePointAt(0) ?? 0
  if (cp >= 0x2e80 && cp <= 0x9fff) return fs // CJK 统一表意文字
  if (cp >= 0xff00 && cp <= 0xff60) return fs // 全角标点
  if (cp >= 0x3000 && cp <= 0x303f) return fs // CJK 标点
  return fs * 0.52
}

/** 按可用宽度折行；行首禁则标点会并到上一行末 */
export function wrapLine(text: string, fs: number, width: number): string[] {
  const src = [...text]
  const out: string[] = []
  let cur = ''
  let w = 0
  for (const ch of src) {
    const cw = charWidth(ch, fs)
    if (cur && w + cw > width) {
      if (NO_START.has(ch)) {
        // 标点挂到行末（略超宽也不让它单独成行）
        cur += ch
        out.push(cur)
        cur = ''
        w = 0
        continue
      }
      out.push(cur)
      cur = ch
      w = cw
      continue
    }
    cur += ch
    w += cw
  }
  if (cur) out.push(cur)
  return out.length ? out : ['']
}

/* 标题断行：公文标题宁可在"词"与"词"之间断，也不能把「安全隐患」「专项行动」
   这类词拆到两行。中文没有空格，这里用一张常见构词头表来定断点：
   在版心允许的最靠右位置上，往前找一个"下一行以这些词开头"的位置。 */
const WORD_HEADS = [
  '关于', '进一步', '切实', '全面', '加强', '深化', '推进', '实施', '开展', '建立', '完善',
  '专项', '工作', '行动', '通知', '意见', '方案', '报告', '决定', '通报', '要求', '规定',
  '责任', '管理', '整治', '排查', '整改', '落实', '验收', '保障', '安全', '应急', '监测',
]

export function breakTitle(text: string, fs: number, width: number): string[] {
  const chars = [...text]
  const total = chars.reduce((n, c) => n + charWidth(c, fs), 0)
  if (total <= width) return [text]
  const maxN = Math.max(4, Math.floor(width / fs) - 1)
  if (chars.length <= maxN) return [text]
  let at = -1
  for (let i = maxN; i >= Math.max(4, Math.floor(maxN * 0.55)); i--) {
    const head = chars.slice(i, i + 2).join('')
    if (WORD_HEADS.some((w) => w.startsWith(head) || head.startsWith(w))) {
      at = i
      break
    }
  }
  if (at < 0) at = maxN
  // 第二行只剩一两个字（「的通知」）也不好看：把断点往前挪
  if (chars.length - at < 4) at = Math.max(4, chars.length - 6)
  const l1 = chars.slice(0, at).join('')
  const l2 = chars.slice(at).join('')
  return l2 ? [l1, l2] : [l1]
}

function kindOf(b: SrcBlock): BlockKind {
  const k = String(b.k || 'body')
  if (
    k === 'h1' || k === 'h2' || k === 'item' || k === 'body' || k === 'title' ||
    k === 'redhead' || k === 'docno' || k === 'addr' || k === 'sign' ||
    k === 'date' || k === 'note' || k === 'page'
  ) {
    return k as BlockKind
  }
  return 'body'
}

function textOf(b: SrcBlock): string {
  const t = b.t ?? b.l ?? ''
  const r = b.r ? String(b.r) : ''
  return String(t) + r
}

/**
 * 把段落排成纸页。
 * @param blocks 装置页 parseDoc 的结果（段落类型 + 文本）
 * @param name   文档标题（舞台标题栏用）
 */
export function typesetDocument(blocks: SrcBlock[], name = '未命名文档'): StageDoc {
  const pages: StagePage[] = []
  const refs: StageBlockRef[] = []
  let page = newPage(0)
  let y = TOP
  let segSeq = 0

  const pushPage = () => {
    pages.push(page)
    page = newPage(pages.length)
    y = TOP
  }

  const ensure = (h: number) => {
    if (y + h > BOTTOM && page.lines.length) pushPage()
  }

  blocks.forEach((raw, pi) => {
    const kind = kindOf(raw)
    const text = textOf(raw).trim()
    if (!text) return
    const st = STYLE[kind] ?? STYLE.body
    // 红头必须单行：字号随字数压到版心内（公文红头本来就是一整行排开）
    const fs = kind === 'redhead' ? Math.min(st.fs, (BODY_W * 0.98) / Math.max(1, [...text].length)) : st.fs
    const lead = kind === 'redhead' ? fs * 1.42 : st.lead

    y += st.before
    const indentW = st.indent * fs
    // 正文类段落首行缩进两字，所以首行可用宽更窄；其余段落（标题/主送/落款）按版心切
    const indented = kind === 'body' || kind === 'h2' || kind === 'item' || kind === 'h1'
    const use =
      kind === 'title'
        ? breakTitle(text, fs, BODY_W)
        : wrapLine(text, fs, indented ? BODY_W - indentW : BODY_W)

    const segIds: string[] = []
    const startPage = page.index
    use.forEach((lineText, li) => {
      ensure(lead)
      const w = lineText.length ? [...lineText].reduce((n, c) => n + charWidth(c, fs), 0) : 0
      let x = MARGIN_L
      if (st.align === 'center') x = MARGIN_L + (BODY_W - w) / 2
      else if (st.align === 'right') x = MARGIN_L + BODY_W - w - fs * 2
      else if (li === 0 && st.indent) x = MARGIN_L + indentW

      // 居中/右对齐的行可能跨页，落页后才算最终归属
      const baseline = y + fs * 0.87
      const id = 't' + segSeq++
      page.segs.push({
        id,
        x: round(x),
        baseline: round(baseline),
        w: round(w),
        fs,
        adv: fs,
        fontId: st.fontId,
        font: st.font,
        text: lineText,
        color: st.color,
        sx: 1,
        p: pi,
        k: kind,
      })
      page.lines.push({
        text: lineText,
        baseline: round(baseline),
        mm: fs,
        segs: [id],
        x0: round(x),
        x1: round(x + w),
      })
      segIds.push(id)
      y += lead
    })
    y += st.after
    refs.push({
      p: pi,
      k: kind,
      t: text,
      // 段落在纸上通常落在同一页；跨页时以起始页为准
      page: startPage,
      segIds,
    })
  })

  pages.push(page)

  // 空文档也要有一页，否则舞台渲染不出纸张
  if (!pages.length) pages.push(newPage(0))

  return {
    name,
    pageW: PAGE_W,
    pageH: PAGE_H,
    // 不用内嵌子集字体，见上方字体说明；这里只做记录，引擎按 familyFor 取系统字体栈
    fonts: [],
    pages,
    blocks: refs,
    generated: true,
  }
}

function newPage(index: number): StagePage {
  return { index, w: PAGE_W, h: PAGE_H, segs: [], images: [], lines: [] }
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000
}
