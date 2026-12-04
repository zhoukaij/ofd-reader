import { DEFAULT_DOC_TEXT, parseGongwen } from './gongwen'

/**
 * 内置演示剧本。
 *
 * 这是「产品演示」的一部分，不是假编排：它按与真实 AI 编排完全相同的字段形状
 * （p / tag / skill / target / text / why / dur / hold）写成，舞台和编排台都按
 * 同一套逻辑消费。用户一进来就能看到完整的演出与剧本，点「开始编排」会清场，
 * 换成 DeepSeek 真跑出来的结果。
 *
 * `_demo` 只是给 UI 用来标注「这是示例，不是你编的」，不参与演出逻辑。
 *
 * **段落号不写死**。原来表里 19 处 `p: 27` 是照着一份示例公文数的，正文一来就全错位：
 * 演示剧本跟着正文走，正文里插一段，落款那幕就演到别人身上。
 * 现在只声明「这一幕演哪句话」，由 `resolveDemoScenes` 到正文里定位段落。
 */
export interface DemoScene {
  id: string
  /** 对应 parseGongwen 的段落下标（0 基） */
  p: number
  tag: string
  skill: string
  target: string
  text: string
  why: string
  intensity: number
  dur: number
  hold: number
  _demo: true
}

/** 种子：`at` 只是「原来大约在第几段」，用于同一句话出现多次时挑最近的一处。 */
type DemoSeed = Omit<DemoScene, 'p' | '_demo'> & { at?: number }

const SEEDS: DemoSeed[] = [
  { id: 'd01', at: 2, tag: '核心结论', skill: 'reveal', target: '饮用水水源地安全隐患大排查', text: '关于开展全市饮用水水源地安全隐患大排查专项行动的通知', why: '标题揭示：先立住这份公文要解决的事', intensity: 1, dur: 1500, hold: 500 },
  { id: 'd02', at: 3, tag: '对象', skill: 'typewriter', target: '各区县环保分局、各供水单位', text: '各区县环保分局、各供水单位、市直有关部门：', why: '主送逐字打出，明确责任范围', intensity: 0.9, dur: 1200, hold: 300 },
  { id: 'd03', at: 4, tag: '背景', skill: 'slide', target: '保障城乡居民饮水安全', text: '为深入贯彻国家关于饮用水水源地保护的决策部署', why: '引言克制上浮，交代行动依据', intensity: 0.8, dur: 1300, hold: 300 },
  { id: 'd04', at: 6, tag: '关键数据', skill: 'countup', target: '2026年9月30日前', text: '重大隐患整改率必须达到100%', why: '时限与整改率滚动，先把硬指标钉住', intensity: 1.3, dur: 1800, hold: 600 },
  { id: 'd05', at: 8, tag: '责任主体', skill: 'rotate3d', target: '青山水库一级保护区', text: '重点核查取水口上游5公里内的排污口', why: '第一个排查对象用立体翻转立住', intensity: 1.1, dur: 1400, hold: 350 },
  { id: 'd06', at: 10, tag: '风险', skill: 'glitch', target: '35眼机井', text: '对管龄超过20年的老旧管网优先安排检测', why: '地下水源风险用故障闪断提示隐患', intensity: 1.2, dur: 1400, hold: 400 },
  { id: 'd07', at: 13, tag: '关键数据', skill: 'countup', target: '12项指标', text: '浑浊度、氨氮、总磷、挥发酚等12项指标', why: '监测指标数量滚动，强化可执行性', intensity: 1.2, dur: 1500, hold: 400 },
  { id: 'd08', at: 15, tag: '红线', skill: 'blink', target: '严禁迟报、漏报、瞒报', text: '同步通报卫健、供水与属地政府', why: '报告纪律闪烁，抓住红线', intensity: 1.3, dur: 1500, hold: 450 },
  { id: 'd09', at: 18, tag: '时限', skill: 'scan', target: '2026年6月20日前', text: '各单位结合实际制定具体实施方案', why: '光束扫过动员部署节点', intensity: 1, dur: 1300, hold: 300 },
  { id: 'd10', at: 20, tag: '督查', skill: 'shake', target: '挂牌督办', text: '对整改滞后、敷衍应付的挂牌督办', why: '督查阶段的强制手段震动告警', intensity: 1.3, dur: 1400, hold: 400 },
  { id: 'd11', at: 23, tag: '责任主体', skill: 'rotate3d', target: '市生态环境局', text: '市生态环境局负责统筹调度、数据归集与执法联动', why: '五方职责用逐字翻转区分', intensity: 1.1, dur: 1600, hold: 400 },
  { id: 'd12', at: 26, tag: '关键数据', skill: 'countup', target: '每周五17:00', text: '排查数据每周五17:00前报送', why: '报送时点滚动，形成节奏记忆', intensity: 1.2, dur: 1400, hold: 350 },
  { id: 'd13', at: 27, tag: '追责', skill: 'shake', target: '严肃追责问责', text: '对排查走过场、整改不到位、瞒报漏报的', why: '问责条款用最强告警收束工作要求', intensity: 1.4, dur: 1500, hold: 450 },
  { id: 'd14', at: 30, tag: '调度', skill: 'scan', target: '周调度与月通报', text: '每周五17:00前将排查进展、问题清单和整改台账报送市水源地保护办公室', why: '新增章节的调度机制，光束扫读', intensity: 1, dur: 1400, hold: 350 },
  { id: 'd15', at: 38, tag: '机制', skill: 'marker', target: '联防联控', text: '相邻区县交界处水源地实行联合巡查、联合执法', why: '长效机制用划线强调', intensity: 1, dur: 1400, hold: 350 },
  { id: 'd16', at: 41, tag: '追责', skill: 'shake', target: '依法依规追究', text: '涉嫌犯罪的，移送司法机关处理，不得以', why: '监督问责章的硬约束', intensity: 1.4, dur: 1500, hold: 450 },
  { id: 'd17', at: 47, tag: '落款', skill: 'gong', target: '临江市生态环境局', text: '临江市生态环境局', why: '公章钤印落定，文件生效归档', intensity: 1.2, dur: 1300, hold: 700 },
  { id: 'd18', at: 27, tag: '批阅', skill: 'pen', target: '严肃追责问责', text: '对排查走过场、整改不到位、瞒报漏报的', why: '问责条款上朱批「压责」，表示这段被人复核定过', intensity: 1, dur: 1600, hold: 600 },
  { id: 'd19', at: 8, tag: '圈注', skill: 'ring', target: '青山水库一级保护区', text: '重点核查取水口上游5公里内的排污口', why: '在首个排查对象上画圈，像审阅时圈出来的重点', intensity: 1, dur: 1100, hold: 400 },
  /* 暗访实录：这是整份文件里唯一「有具体问题、有责任单位、有整改期限」的一段，
     演示时最能说明「逐条督办」这件事，所以给它两幕。 */
  { id: 'd20', at: 45, tag: '隐患', skill: 'glitch', target: '直排入库', text: '生活污水未经处理直排入库', why: '暗访实录：取水口上游的直排口，风险用故障闪断', intensity: 1.3, dur: 1400, hold: 450 },
  { id: 'd21', at: 50, tag: '督办', skill: 'marker', target: '逐项验收销号', text: '以上5处问题由市水源地保护办公室统一挂牌', why: '督办收口：五处问题逐项销号，划线收束', intensity: 1.1, dur: 1400, hold: 400 },
]

/**
 * 把种子落到真实段落上。
 *
 * 定位顺序：整句 → 前 10 字（和测试同一口径）→ 幕的 target。都落不到就丢掉这一幕：
 * 演一句正文里没有的话，比少演一幕更糟。
 */
export function resolveDemoScenes(blocks: { k: string; t?: string; l?: string; r?: string }[]): DemoScene[] {
  const texts = blocks.map((b) => (b.t != null ? String(b.t) : String(b.l ?? '') + String(b.r ?? '')))
  const out: DemoScene[] = []
  for (const s of SEEDS) {
    const hit = (q: string): number[] => texts.reduce<number[]>((acc, t, i) => (t.includes(q) ? [...acc, i] : acc), [])
    let at = hit(s.text)
    if (!at.length) at = hit(s.text.slice(0, 10))
    if (!at.length) at = hit(s.target)
    if (!at.length) continue
    const hint = s.at ?? at[0]
    const p = at.reduce((best, x) => (Math.abs(x - hint) < Math.abs(best - hint) ? x : best), at[0])
    out.push({ ...s, p, _demo: true })
  }
  return out
}

export const DEMO_SCENES: DemoScene[] = resolveDemoScenes(parseGongwen(DEFAULT_DOC_TEXT))
