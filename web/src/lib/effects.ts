/**
 * 特效目录 —— 全站唯一真源。
 *
 * 之前的问题：舞台上能看到的"人为痕迹"（红笔划线、竖排批注、小「阅」章、压圈、
 * 公章、泼墨）是引擎自动铺的氛围，右侧技能库里既没有名字也选不到；用户看到一枚
 * 「阅」章，问"这是哪来的"，答不上来。反过来，技能库里的 16 个字效又只是"字怎么
 * 出现"，撑不起"沉浸式阅读"该有的批阅层次。
 *
 * 所以这里把特效分成两族，都进同一个目录、都能被剧本引用：
 *   char —— 改"字怎么动"（逐字/整段/数字），作用对象是选中的那几个字；
 *   mark —— 改"纸上留下什么"（划线、批注、章、圈、墨、光带），叠加在选区之上。
 *
 * 一条规则：纸上出现的任何一笔，都必须能在这个目录里找到出处。
 * 引擎不再生成目录之外的装饰。
 */

export type EffectKind = 'char' | 'mark'
export type EffectLevel = 'char' | 'text' | 'num'

export interface Effect {
  id: string
  name: string
  cat: string
  kind: EffectKind
  level: EffectLevel
  desc: string
  tags: string[]
}

export const CAT_COLOR: Record<string, string> = {
  入场: '#C9C7C1',
  强调: '#E5B45C',
  警示: '#D9443C',
  数据: '#5FD0C0',
  批阅: '#B2271B',
  印记: '#C9663F',
  聚焦: '#F0C878',
  收束: '#D9776E',
  解密: '#8FA3C8',
}

/** 目录顺序即面板顺序：先"字怎么出来"，再"纸上留下什么"，最后收束 */
export const EFFECTS: Effect[] = [
  /* ---- 字效：入场 ---- */
  {
    id: 'reveal',
    name: '标题揭示',
    cat: '入场',
    kind: 'char',
    level: 'text',
    desc: '上浮 + 字距收拢，落定后画一道金线',
    tags: ['标题', '开场', '结论'],
  },
  {
    id: 'slide',
    name: '上浮入场',
    cat: '入场',
    kind: 'char',
    level: 'text',
    desc: '轻上浮淡入，最克制的基础入场',
    tags: ['背景', '正文'],
  },
  {
    id: 'typewriter',
    name: '逐字打印',
    cat: '入场',
    kind: 'char',
    level: 'char',
    desc: '打字机效果 + 光标，适合主送与引语',
    tags: ['对象', '引语'],
  },

  /* ---- 字效：强调 ---- */
  {
    id: 'rotate3d',
    name: '立体旋转',
    cat: '强调',
    kind: 'char',
    level: 'char',
    desc: '逐字沿 X 轴翻转，适合主体、专名',
    tags: ['责任主体', '专名', '机构'],
  },
  {
    id: 'glow',
    name: '荧光呼吸',
    cat: '强调',
    kind: 'char',
    level: 'text',
    desc: '金光呼吸，适合目标、指标',
    tags: ['目标', '指标', '成效'],
  },
  {
    id: 'scan',
    name: '光束扫描',
    cat: '强调',
    kind: 'char',
    level: 'text',
    desc: '高光带掠过，引导视线快速扫读',
    tags: ['条件', '数据'],
  },
  {
    id: 'marker',
    name: '荧光划线',
    cat: '强调',
    kind: 'char',
    level: 'text',
    desc: '荧光笔从左至右划出，适合关键名词',
    tags: ['任务', '要求', '名词'],
  },
  {
    id: 'wave',
    name: '波浪起伏',
    cat: '强调',
    kind: 'char',
    level: 'char',
    desc: '逐字正弦起伏，节奏感强',
    tags: ['口号', '要求'],
  },
  {
    id: 'chroma',
    name: '色散重影',
    cat: '强调',
    kind: 'char',
    level: 'text',
    desc: 'RGB 分离抖动，赛博感强调',
    tags: ['数据', '对比'],
  },

  /* ---- 字效：警示 ---- */
  {
    id: 'blink',
    name: '警示闪烁',
    cat: '警示',
    kind: 'char',
    level: 'text',
    desc: '两段式明暗闪烁，抓时限与红线',
    tags: ['时间节点', '红线', '禁止'],
  },
  {
    id: 'glitch',
    name: '故障闪断',
    cat: '警示',
    kind: 'char',
    level: 'text',
    desc: '色差与裁切抖动，表现异常与隐患',
    tags: ['风险', '隐患', '异常'],
  },
  {
    id: 'shake',
    name: '震动告警',
    cat: '警示',
    kind: 'char',
    level: 'text',
    desc: '横向抖动 + 红色描边，最强告警',
    tags: ['追责', '处罚', '严禁'],
  },

  /* ---- 字效：数据 ---- */
  {
    id: 'countup',
    name: '数字滚动',
    cat: '数据',
    kind: 'char',
    level: 'num',
    desc: '数字从 0 滚到目标值，强化数据记忆',
    tags: ['关键数据', '指标'],
  },
  {
    id: 'decode',
    name: '乱码解译',
    cat: '解密',
    kind: 'char',
    level: 'char',
    desc: '字符先乱码再定型，制造「被破解」感',
    tags: ['风险', '依据', '隐秘'],
  },

  /* ---- 字效：聚焦 / 收束 ---- */
  {
    id: 'spotlight',
    name: '聚光聚焦',
    cat: '聚焦',
    kind: 'char',
    level: 'text',
    desc: '压下其余段落，只留一处光',
    tags: ['重点', '结论'],
  },
  {
    id: 'stamp',
    name: '压印落定',
    cat: '收束',
    kind: 'char',
    level: 'text',
    desc: '字被压进纸里，带轻微回弹，收尾用',
    tags: ['落款', '签发', '结论'],
  },

  /* ---- 批阅：纸上留下的笔迹 ---- */
  {
    id: 'pen',
    name: '朱批批阅',
    cat: '批阅',
    kind: 'mark',
    level: 'text',
    desc: '红笔划线 + 页边竖排批注 + 小「阅」章，一眼看出有人批过',
    tags: ['批阅', '重点', '责任'],
  },
  {
    id: 'seal4',
    name: '小「阅」章',
    cat: '批阅',
    kind: 'mark',
    level: 'text',
    desc: '只盖一方私章，表示「看过、认了」，不压全文',
    tags: ['批阅', '留痕'],
  },
  {
    id: 'ring',
    name: '手绘压圈',
    cat: '批阅',
    kind: 'mark',
    level: 'text',
    desc: '红笔绕选区画一圈，比高亮更像人手画的',
    tags: ['关键词', '圈注'],
  },
  {
    id: 'beam',
    name: '检阅光带',
    cat: '批阅',
    kind: 'mark',
    level: 'text',
    desc: '一道光带自上而下扫过选区，像在逐行核验',
    tags: ['核验', '数据'],
  },

  /* ---- 印记：正式钤印 ---- */
  {
    id: 'gong',
    name: '公章钤印',
    cat: '印记',
    kind: 'mark',
    level: 'text',
    desc: '大公章重重落下，纸面震一下，红印留在选区',
    tags: ['落款', '签发', '生效'],
  },
  {
    id: 'ink',
    name: '泼墨点染',
    cat: '印记',
    kind: 'mark',
    level: 'text',
    desc: '墨点溅开渲染关键词，用于重大风险与结论',
    tags: ['风险', '重大'],
  },
]

export const EFFECT_MAP: Record<string, Effect> = Object.fromEntries(
  EFFECTS.map((e) => [e.id, e]),
)

export const MARK_IDS = EFFECTS.filter((e) => e.kind === 'mark').map((e) => e.id)

export function effectName(id: string): string {
  return EFFECT_MAP[id]?.name ?? id
}
