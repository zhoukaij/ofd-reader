/**
 * 内置演示剧本。
 *
 * 这是「产品演示」的一部分，不是假编排：它按与真实 AI 编排完全相同的字段形状
 * （p / tag / skill / target / text / why / dur / hold）写成，舞台和编排台都按
 * 同一套逻辑消费。用户一进来就能看到完整的演出与剧本，点「开始编排」会清场，
 * 换成 DeepSeek 真跑出来的结果。
 *
 * `_demo` 只是给 UI 用来标注「这是示例，不是你编的」，不参与演出逻辑。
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

export const DEMO_SCENES: DemoScene[] = [
  { id: 'd01', p: 2, tag: '核心结论', skill: 'reveal', target: '饮用水水源地安全隐患大排查', text: '关于开展全市饮用水水源地安全隐患大排查专项行动的通知', why: '标题揭示：先立住这份公文要解决的事', intensity: 1, dur: 1500, hold: 500, _demo: true },
  { id: 'd02', p: 3, tag: '对象', skill: 'typewriter', target: '各区县环保分局、各供水单位', text: '各区县环保分局、各供水单位、市直有关部门：', why: '主送逐字打出，明确责任范围', intensity: 0.9, dur: 1200, hold: 300, _demo: true },
  { id: 'd03', p: 4, tag: '背景', skill: 'slide', target: '保障城乡居民饮水安全', text: '为深入贯彻国家关于饮用水水源地保护的决策部署', why: '引言克制上浮，交代行动依据', intensity: 0.8, dur: 1300, hold: 300, _demo: true },
  { id: 'd04', p: 6, tag: '关键数据', skill: 'countup', target: '2026年9月30日前', text: '重大隐患整改率必须达到100%', why: '时限与整改率滚动，先把硬指标钉住', intensity: 1.3, dur: 1800, hold: 600, _demo: true },
  { id: 'd05', p: 8, tag: '责任主体', skill: 'rotate3d', target: '青山水库一级保护区', text: '重点核查取水口上游5公里内的排污口', why: '第一个排查对象用立体翻转立住', intensity: 1.1, dur: 1400, hold: 350, _demo: true },
  { id: 'd06', p: 10, tag: '风险', skill: 'glitch', target: '35眼机井', text: '对管龄超过20年的老旧管网优先安排检测', why: '地下水源风险用故障闪断提示隐患', intensity: 1.2, dur: 1400, hold: 400, _demo: true },
  { id: 'd07', p: 13, tag: '关键数据', skill: 'countup', target: '12项指标', text: '浑浊度、氨氮、总磷、挥发酚等12项指标', why: '监测指标数量滚动，强化可执行性', intensity: 1.2, dur: 1500, hold: 400, _demo: true },
  { id: 'd08', p: 15, tag: '红线', skill: 'blink', target: '严禁迟报、漏报、瞒报', text: '同步通报卫健、供水与属地政府', why: '报告纪律闪烁，抓住红线', intensity: 1.3, dur: 1500, hold: 450, _demo: true },
  { id: 'd09', p: 18, tag: '时限', skill: 'scan', target: '2026年6月20日前', text: '各单位结合实际制定具体实施方案', why: '光束扫过动员部署节点', intensity: 1, dur: 1300, hold: 300, _demo: true },
  { id: 'd10', p: 20, tag: '督查', skill: 'shake', target: '挂牌督办', text: '对整改滞后、敷衍应付的挂牌督办', why: '督查阶段的强制手段震动告警', intensity: 1.3, dur: 1400, hold: 400, _demo: true },
  { id: 'd11', p: 23, tag: '责任主体', skill: 'rotate3d', target: '市生态环境局', text: '市生态环境局负责统筹调度、数据归集与执法联动', why: '五方职责用逐字翻转区分', intensity: 1.1, dur: 1600, hold: 400, _demo: true },
  { id: 'd12', p: 26, tag: '关键数据', skill: 'countup', target: '每周五17:00', text: '排查数据每周五17:00前报送', why: '报送时点滚动，形成节奏记忆', intensity: 1.2, dur: 1400, hold: 350, _demo: true },
  { id: 'd13', p: 27, tag: '追责', skill: 'shake', target: '严肃追责问责', text: '对排查走过场、整改不到位、瞒报漏报的', why: '问责条款用最强告警收束工作要求', intensity: 1.4, dur: 1500, hold: 450, _demo: true },
  { id: 'd14', p: 30, tag: '调度', skill: 'scan', target: '周调度与月通报', text: '每周五17:00前将排查进展报送市水源地保护办公室', why: '新增章节的调度机制，光束扫读', intensity: 1, dur: 1400, hold: 350, _demo: true },
  { id: 'd15', p: 38, tag: '机制', skill: 'marker', target: '联防联控', text: '相邻区县交界处水源地实行联合巡查、联合执法', why: '长效机制用划线强调', intensity: 1, dur: 1400, hold: 350, _demo: true },
  { id: 'd16', p: 41, tag: '追责', skill: 'shake', target: '依法依规追究', text: '涉嫌犯罪的，移送司法机关处理', why: '监督问责章的硬约束', intensity: 1.4, dur: 1500, hold: 450, _demo: true },
  { id: 'd17', p: 47, tag: '落款', skill: 'gong', target: '临江市生态环境局', text: '临江市生态环境局', why: '公章钤印落定，文件生效归档', intensity: 1.2, dur: 1300, hold: 700, _demo: true },
  { id: 'd18', p: 27, tag: '批阅', skill: 'pen', target: '严肃追责问责', text: '对排查走过场、整改不到位、瞒报漏报的', why: '问责条款上朱批「压责」，表示这段被人复核定过', intensity: 1, dur: 1600, hold: 600, _demo: true },
  { id: 'd19', p: 8, tag: '圈注', skill: 'ring', target: '青山水库一级保护区', text: '重点核查取水口上游5公里内的排污口', why: '在首个排查对象上画圈，像审阅时圈出来的重点', intensity: 1, dur: 1100, hold: 400, _demo: true },
]
