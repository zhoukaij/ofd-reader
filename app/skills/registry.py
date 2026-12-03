"""技能库：智能体能选的「特效动词」全集。

为什么技能要由**服务端**定义而不是前端写死：
- 模型必须在一份封闭清单里选，否则会编出 `explode`、`rainbow` 这种前端没有的 id；
- 每个技能自带参数区间（强度 / 时长 / 停留），模型给的数字会被夹到合法范围，
  不会出现「强度 9 把正文抖出纸面」；
- 技能还带「抽取目标片段」的正则，规则引擎和模型都靠它把 target 落到原文上，
  保证特效作用的是真实存在的文字，而不是模型臆想的句子。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field, replace

# 渲染原语词表：这是两端（HTML 验证器 / C 端 OFD 阅读器）必须实现的**最小集合**。
# 一个技能 = 若干原语的组合，客户端只要实现这些原语 + 一条缓动曲线求值，
# 就能吃下全部技能，而不必为每个技能 id 各写一份渲染代码。
# 新增原语等于新增跨端工作量，必须双方确认后才能加。
PRIMITIVES: dict[str, str] = {
    "opacity": "整块透明度渐变（含闪烁式往返）",
    "translate": "位移动画（X/Y，用于上浮、抖动、光带掠过）",
    "scale": "等比缩放（含 scaleX 近似 3D 翻转）",
    "rotate": "平面旋转",
    "clip": "区域裁剪/遮罩生长（划线、高光带、色差裁切）",
    "color": "墨色/描边着色（金光呼吸、红色描边、整体色调）",
    "pageDim": "压暗其余区域（聚光）",
    "layerBlend": "图层通道偏移（色散重影）",
    "glyphStagger": "逐字错峰（需要客户端能枚举字符框）",
    "textInterp": "文本内容插值（数字滚动 / 乱码还原 / 逐字打进，需要客户端能重排版）",
    "particle": "粒子发射（印章扩散、告警碎屑）",
}


@dataclass(frozen=True)
class Skill:
    id: str
    name: str
    cat: str  # 入场 / 强调 / 警示 / 数据 / 解密 / 收束 / 聚焦
    level: str  # text 整段 / char 逐字 / num 数字
    desc: str
    tags: tuple[str, ...]
    intensity: tuple[float, float] = (0.7, 1.3)
    dur: tuple[int, int] = (800, 2000)
    hold: tuple[int, int] = (200, 1000)
    needs_target: bool = False
    # 规则导演抽 target 用的模式（按顺序取第一个命中）
    target_patterns: tuple[str, ...] = field(default_factory=tuple)
    # 规则导演给整段打分用：命中一个就加分
    cue_patterns: tuple[str, ...] = field(default_factory=tuple)
    # 规则引擎里的基础优先级，用于裁剪超长剧本
    priority: int = 50

    # ---- 渲染规格：跨端契约（HTML 验证器与 C 端 OFD 阅读器共用）----
    # 这些字段不描述"怎么演"，只描述"要客户端做什么能力"，两端据此实现同一件事。
    primitives: tuple[str, ...] = ()  # 见 PRIMITIVES 词表
    cost: str = "low"  # low | mid | high，能力协商时的裁剪依据
    requires: tuple[str, ...] = ()  # glyphBoxes / textInterp / clipRegion / layerBlend / particleLayer / pageDim
    degrade_to: str = "slide"  # 客户端缺能力时退到哪个 id（链必须是 DAG，终点 slide）
    avoid: str = ""  # 禁忌：什么情况下不该用它（既给模型看，也给守护层看）

    def to_public(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "cat": self.cat,
            "level": self.level,
            "desc": self.desc,
            "tags": list(self.tags),
            "params": {
                "intensity": {"min": self.intensity[0], "max": self.intensity[1], "default": 1.0},
                "dur": {"min": self.dur[0], "max": self.dur[1], "default": 1200},
                "hold": {"min": self.hold[0], "max": self.hold[1], "default": 500},
            },
            "needsTarget": self.needs_target,
            # 渲染规格：客户端据此判断自己能不能画、画不了退到哪
            "render": {
                "primitives": list(self.primitives),
                "cost": self.cost,
                "requires": list(self.requires),
                "degradeTo": self.degrade_to,
            },
            "avoid": self.avoid,
        }

    def tool_schema(self) -> dict:
        """转成 OpenAI function 参数里 enum 用的一行说明。"""
        return {"id": self.id, "name": self.name, "desc": self.desc, "tags": "、".join(self.tags), "level": self.level}


SKILLS: tuple[Skill, ...] = (
    Skill(
        id="reveal",
        name="标题揭示",
        cat="入场",
        level="text",
        desc="上浮 + 字距收拢 + 红线生长，用于开篇立仪式感",
        tags=("标题", "开场", "结论"),
        intensity=(0.8, 1.3),
        dur=(1000, 2200),
        hold=(300, 1200),
        cue_patterns=(r"^(关于|关于印发|关于开展|关于做好)", r"通知$|通知|意见$|报告$|方案$"),
        priority=95,
    ),
    Skill(
        id="slide",
        name="上浮入场",
        cat="入场",
        level="text",
        desc="轻上浮淡入，最克制的基础入场",
        tags=("背景", "正文", "过渡"),
        intensity=(0.6, 1.2),
        dur=(600, 1600),
        hold=(200, 800),
        priority=30,
    ),
    Skill(
        id="rotate3d",
        name="立体旋转",
        cat="强调",
        level="char",
        desc="逐字沿 X 轴翻转，适合责任主体、专名、机构",
        tags=("责任主体", "专名", "机构"),
        intensity=(0.8, 1.4),
        dur=(900, 2000),
        hold=(300, 900),
        needs_target=True,
        target_patterns=(
            r"各(?:区|县|市)?政府",
            r"市[\u4e00-\u9fa5]{2,8}(?:局|委|办|中心)",
            r"[\u4e00-\u9fa5]{2,10}(?:局|委员会|管理中心)",
        ),
        cue_patterns=(r"负责|责任|主体|牵头|承办|第一责任人",),
        priority=80,
    ),
    Skill(
        id="blink",
        name="警示闪烁",
        cat="警示",
        level="text",
        desc="两段式明暗闪烁，抓时限与红线",
        tags=("时间节点", "红线", "禁止"),
        intensity=(0.7, 1.5),
        dur=(800, 2200),
        hold=(300, 900),
        needs_target=True,
        target_patterns=(
            r"\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*前?",
            r"每周[一二三四五六日天]\s*\d{1,2}\s*[:：]\s*\d{2}\s*前",
            r"为期\s*\d+\s*个?月",
            r"\d+\s*个\s*月",
        ),
        cue_patterns=(r"前完成|之前|截止|期限|为期|节点",),
        priority=85,
    ),
    Skill(
        id="glow",
        name="荧光呼吸",
        cat="强调",
        level="text",
        desc="金光呼吸，适合目标、指标、成效",
        tags=("目标", "指标", "成效"),
        intensity=(0.7, 1.5),
        dur=(900, 2200),
        hold=(300, 900),
        needs_target=True,
        target_patterns=(r"\d+(?:\.\d+)?\s*%", r"\d+(?:\.\d+)?\s*(?:万公里|公里|万人次|户|家|项|个)"),
        cue_patterns=(r"必须|确保|达到|目标|以上|不低于",),
        priority=75,
    ),
    Skill(
        id="typewriter",
        name="逐字打印",
        cat="入场",
        level="char",
        desc="打字机效果 + 光标，适合主送对象与引语",
        tags=("对象", "引语", "抬头"),
        intensity=(0.7, 1.3),
        dur=(800, 2200),
        hold=(200, 700),
        cue_patterns=(r"^各.{0,20}[：:]$", r"^[\u4e00-\u9fa5]{2,10}[、，][\u4e00-\u9fa5]{2,10}[：:]$"),
        priority=70,
    ),
    Skill(
        id="scan",
        name="光束扫描",
        cat="强调",
        level="text",
        desc="高光带掠过，引导视线快速扫读条件与数据",
        tags=("条件", "数据", "范围"),
        intensity=(0.7, 1.3),
        dur=(800, 1800),
        hold=(200, 700),
        needs_target=True,
        target_patterns=(r"超过\s*\d+\s*年", r"管龄", r"\d+\s*年(?:以上|以内)", r"不少于\s*\d+"),
        cue_patterns=(r"超过|以上|以内|不少于|不少于",),
        priority=60,
    ),
    Skill(
        id="marker",
        name="荧光划线",
        cat="强调",
        level="text",
        desc="荧光笔从左至右划出，适合关键做法与名词",
        tags=("任务", "要求", "名词"),
        intensity=(0.7, 1.3),
        dur=(700, 1800),
        hold=(200, 700),
        needs_target=True,
        target_patterns=(r"“[^”]{2,18}”", r"「[^」]{2,18}」", r"一线一档|一企一策|日调度|周通报"),
        cue_patterns=(r"重点|建立|机制|台账|档案",),
        priority=65,
    ),
    Skill(
        id="countup",
        name="数字滚动",
        cat="数据",
        level="num",
        desc="数字从 0 滚到目标值，强化数据记忆",
        tags=("关键数据", "指标", "数量"),
        intensity=(0.8, 1.4),
        dur=(900, 2200),
        hold=(300, 900),
        needs_target=True,
        target_patterns=(
            r"\d+(?:\.\d+)?\s*万公里",
            r"\d+(?:\.\d+)?\s*公里",
            r"\d+(?:\.\d+)?\s*万元",
            r"\d+(?:\.\d+)?\s*亿元",
            r"\d+(?:\.\d+)?\s*万人次",
            r"\d+(?:\.\d+)?\s*平方米",
            r"\d+(?:\.\d+)?\s*%",
            r"\d+(?:\.\d+)?\s*(?:万户|户|家)",
        ),
        cue_patterns=(r"\d",),
        priority=88,
    ),
    Skill(
        id="decode",
        name="乱码解译",
        cat="解密",
        level="char",
        desc="字符先乱码再定型，制造「被破解 / 被还原」感",
        tags=("风险", "依据", "隐秘"),
        intensity=(0.8, 1.4),
        dur=(900, 2000),
        hold=(250, 800),
        needs_target=True,
        target_patterns=(r"瞒报|漏报|隐瞒|未报",),
        cue_patterns=(r"依据|来源|核查|比对|数据归集",),
        priority=45,
    ),
    Skill(
        id="stamp",
        name="印章落定",
        cat="收束",
        level="text",
        desc="印章盖章落定 + 粒子扩散，收尾用",
        tags=("落款", "签发", "结论"),
        intensity=(0.8, 1.3),
        dur=(700, 1600),
        hold=(500, 1400),
        needs_target=True,
        target_patterns=(r"[\u4e00-\u9fa5]{4,20}(?:中心|政府|局|委员会|办公室)",),
        cue_patterns=(r"年\s*\d{1,2}\s*月\s*\d{1,2}\s*日$",),
        priority=92,
    ),
    Skill(
        id="wave",
        name="波浪起伏",
        cat="强调",
        level="char",
        desc="逐字正弦起伏，节奏感强，适合口号式要求",
        tags=("口号", "要求", "节奏"),
        intensity=(0.7, 1.3),
        dur=(800, 1800),
        hold=(200, 700),
        needs_target=True,
        target_patterns=(r"“[^”]{2,24}”", r"「[^」]{2,24}」"),
        cue_patterns=(r"原则|方针|坚持",),
        priority=55,
    ),
    Skill(
        id="glitch",
        name="故障闪断",
        cat="警示",
        level="text",
        desc="色差与裁切抖动，表现异常与隐患",
        tags=("风险", "隐患", "异常"),
        intensity=(0.7, 1.5),
        dur=(700, 1800),
        hold=(250, 800),
        needs_target=True,
        target_patterns=(r"严禁[^。；]{2,20}", r"禁止[^。；]{2,20}", r"未通风[^。；]{0,12}", r"瞒报|漏报"),
        cue_patterns=(r"严禁|禁止|违规|事故|未通风|下井|瞒报|漏报",),
        priority=82,
    ),
    Skill(
        id="shake",
        name="震动告警",
        cat="警示",
        level="text",
        desc="横向抖动 + 红色描边，最强告警",
        tags=("追责", "处罚", "严禁"),
        intensity=(0.6, 1.6),
        dur=(600, 1500),
        hold=(300, 1000),
        needs_target=True,
        target_patterns=(r"严肃追责问责", r"追责问责", r"追究[^。；]{2,12}责任", r"通报批评", r"问责"),
        cue_patterns=(r"追责|问责|处罚|严肃|一经发现",),
        priority=90,
    ),
    Skill(
        id="spotlight",
        name="聚光聚焦",
        cat="聚焦",
        level="text",
        desc="压下其余段落，只留一处光，用于结论",
        tags=("重点", "结论", "决策"),
        intensity=(0.8, 1.4),
        dur=(1000, 2400),
        hold=(400, 1200),
        cue_patterns=(r"总体目标|总体要求|工作目标|原则",),
        priority=72,
    ),
    Skill(
        id="chroma",
        name="色散重影",
        cat="强调",
        level="text",
        desc="RGB 分离抖动，赛博感强调对比数据",
        tags=("数据", "对比", "反差"),
        intensity=(0.7, 1.4),
        dur=(700, 1800),
        hold=(200, 700),
        needs_target=True,
        target_patterns=(r"\d+(?:\.\d+)?\s*%", r"\d+(?:\.\d+)?\s*倍"),
        cue_patterns=(r"同比|环比|下降|上升|增长",),
        priority=50,
    ),
    # ---- 批阅 / 印记：纸上留下"人看过"的痕迹 ----
    # 这几样以前是前端自动铺的氛围，用户看到一枚「阅」章却在清单里找不到出处；
    # 现在它们是正式技能，和字效一样由模型/用户在封闭清单里点名。
    Skill(
        id="pen",
        name="朱批批阅",
        cat="批阅",
        level="text",
        desc="红笔划线 + 页边竖排批注 + 小「阅」章，表示这段有人批过",
        tags=("批阅", "重点", "责任"),
        intensity=(0.8, 1.3),
        dur=(1200, 2200),
        hold=(400, 1000),
        needs_target=True,
        target_patterns=(
            r"严禁[^。；，]{2,16}",
            r"一律[^。；，]{2,16}",
            r"[^。；，]{2,12}(?:责任|问责)",
        ),
        cue_patterns=(r"严禁|不得|一律|责任|落实|考核|问责",),
        priority=70,
    ),
    Skill(
        id="seal4",
        name="小「阅」章",
        cat="批阅",
        level="text",
        desc="在选区旁盖一方小私章，只表示「看过、认了」，不压全文",
        tags=("批阅", "留痕"),
        intensity=(0.8, 1.2),
        dur=(600, 1200),
        hold=(300, 800),
        cue_patterns=(r"阅知|传阅|已阅|归档|存查|印发",),
        priority=45,
    ),
    Skill(
        id="ring",
        name="手绘压圈",
        cat="批阅",
        level="text",
        desc="红笔绕选区画一圈，比高亮更像人手画的",
        tags=("关键词", "圈注"),
        intensity=(0.8, 1.3),
        dur=(800, 1600),
        hold=(300, 900),
        needs_target=True,
        target_patterns=(
            r"[^，。；]{2,10}(?:隐患|风险|红线|底线|禁区)",
        ),
        cue_patterns=(r"隐患|风险|红线|底线|禁区",),
        priority=65,
    ),
    Skill(
        id="beam",
        name="检阅光带",
        cat="批阅",
        level="text",
        desc="一道光带自上而下扫过选区，像在逐行核验",
        tags=("核验", "数据"),
        intensity=(0.7, 1.2),
        dur=(900, 1800),
        hold=(200, 700),
        cue_patterns=(r"核验|核查|查验|比对|抽查",),
        priority=55,
    ),
    Skill(
        id="gong",
        name="公章钤印",
        cat="印记",
        level="text",
        desc="大公章重重落下，纸面震一下，红印留在选区",
        tags=("落款", "签发", "生效"),
        intensity=(0.9, 1.4),
        dur=(900, 1800),
        hold=(400, 1200),
        cue_patterns=(r"特此通知|特此报告|现予发布|签发|印章",),
        priority=85,
    ),
    Skill(
        id="ink",
        name="泼墨点染",
        cat="印记",
        level="text",
        desc="墨点溅开渲染关键词，用于重大风险与结论",
        tags=("风险", "重大"),
        intensity=(0.7, 1.3),
        dur=(900, 1800),
        hold=(300, 900),
        needs_target=True,
        target_patterns=(r"[^，。；]{2,12}(?:事故|灾难|重大隐患)",),
        cue_patterns=(r"重大|特别重大|事故|灾难",),
        priority=60,
    ),
)

# ---------------------------------------------------------------
# 渲染规格表：跨端契约的唯一来源
# 刻意集中成一张表而不是散进 16 个技能块 —— HTML 验证器与 C 端渲染器
# 对着同一张表实现；改某个技能的成本或退化目标只需动一行。
# 判定原则：`primitives` 说"要客户端做什么"，`requires` 说"客户端得先具备什么"，
# `cost`/`degrade_to` 说"给不了就退到哪"。三样都不描述"怎么演"。
# ---------------------------------------------------------------
RENDER_SPEC: dict[str, dict] = {
    "reveal": dict(
        primitives=("opacity", "translate", "clip"), cost="low", requires=(),
        degrade_to="slide",
        avoid="不承担立题作用的普通段落不要用，会抢标题的位置",
    ),
    "slide": dict(
        primitives=("opacity", "translate"), cost="low", requires=(),
        degrade_to="slide",
        avoid="最克制、存在感最低的一档，留给确实不需要强调的过场",
    ),
    "rotate3d": dict(
        primitives=("rotate", "scale", "opacity", "glyphStagger"), cost="mid",
        requires=("glyphBoxes",), degrade_to="glow",
        avoid="target 超过 12 字不要逐字（会拖到十几秒）；不要用在数据句上",
    ),
    "blink": dict(
        primitives=("opacity",), cost="low", requires=(), degrade_to="glow",
        avoid="中性陈述、背景句不要用它；闪得多了警示就失效",
    ),
    "glow": dict(
        primitives=("color", "opacity"), cost="low", requires=(), degrade_to="slide",
        avoid="不要用在与数据或指标无关的纯陈述句上",
    ),
    "typewriter": dict(
        primitives=("textInterp", "opacity"), cost="mid",
        requires=("glyphBoxes", "textInterp"), degrade_to="reveal",
        avoid="只用于主送机关、引语、抬头这类短行；长段落打字机会严重拖慢节奏",
    ),
    "scan": dict(
        primitives=("clip", "translate"), cost="low", requires=("clipRegion",),
        degrade_to="marker",
        avoid="不要用于警示句，光带是中性引导，会削弱警示力度",
    ),
    "marker": dict(
        primitives=("clip", "color"), cost="low", requires=("clipRegion",),
        degrade_to="glow",
        avoid="target 要落在名词性短语上；整句划线会变成高亮噪声",
    ),
    "countup": dict(
        primitives=("textInterp",), cost="mid", requires=("textInterp",),
        degrade_to="glow",
        avoid="文号、年号、条款号这类非指标数字绝不能滚；单位要和数字一起滚",
    ),
    "decode": dict(
        primitives=("textInterp", "glyphStagger"), cost="high",
        requires=("glyphBoxes", "textInterp"), degrade_to="glitch",
        avoid="成本高、要重排版；不要用在正式结论句上，会显得不可信",
    ),
    "stamp": dict(
        primitives=("particle", "opacity", "rotate", "scale"), cost="high",
        requires=("particleLayer",), degrade_to="reveal",
        avoid="只落在落款/签发那一处，盖在正文语句上像乱盖章",
    ),
    "wave": dict(
        primitives=("translate", "glyphStagger"), cost="mid", requires=("glyphBoxes",),
        degrade_to="glow",
        avoid="只用于口号、方针类短句；严肃追责段禁用，会显得轻佻",
    ),
    "glitch": dict(
        primitives=("clip", "layerBlend"), cost="mid",
        requires=("clipRegion", "layerBlend"), degrade_to="shake",
        avoid="非风险内容不要用，会让人误以为文件出错",
    ),
    "shake": dict(
        primitives=("translate", "color"), cost="low", requires=(), degrade_to="glow",
        avoid="留给真正需要读者停一下的追责/处罚句；普通要求句用它会把整份文件演成通缉令",
    ),
    "spotlight": dict(
        primitives=("pageDim", "opacity"), cost="low", requires=("pageDim",),
        degrade_to="glow",
        avoid="只用于结论/目标段；不要插在并列条款中间，压暗其余会打断并列关系",
    ),
    "chroma": dict(
        primitives=("layerBlend",), cost="high",
        requires=("layerBlend", "fullRepaint"), degrade_to="glitch",
        avoid="能力协商时优先被裁掉；仅用于同比/环比反差，普通陈述禁用",
    ),
    # 批阅 / 印记：靠"叠加一层痕迹"，不重排正文，客户端成本都不高
    "pen": dict(
        primitives=("clip", "color", "rotate"), cost="mid",
        requires=("clipRegion",), degrade_to="marker",
        avoid="一段只批一次；满篇朱批等于没批，且会把公文演成练习册",
    ),
    "seal4": dict(
        primitives=("opacity", "rotate", "scale"), cost="low",
        requires=(), degrade_to="reveal",
        avoid="只表达「看过」；不要在签发/生效处用它，那是公章的位置",
    ),
    "ring": dict(
        primitives=("clip", "rotate"), cost="low",
        requires=("clipRegion",), degrade_to="marker",
        avoid="圈的必须是一个完整短语；圈住半句会截断语义",
    ),
    "beam": dict(
        primitives=("clip", "translate"), cost="low",
        requires=("clipRegion",), degrade_to="scan",
        avoid="中性引导用；警示句请用 shake/blink，光带压不住告警",
    ),
    "gong": dict(
        primitives=("particle", "opacity", "scale", "rotate"), cost="high",
        requires=("particleLayer",), degrade_to="stamp",
        avoid="只落在落款/签发处；盖在正文条款上等于当场改文件效力",
    ),
    "ink": dict(
        primitives=("particle", "opacity"), cost="mid",
        requires=("particleLayer",), degrade_to="stamp",
        avoid="只给重大风险与结论；普通要求句用它会把文件演成事故通报",
    ),
}

_ALLOWED_REQUIRES = frozenset(
    {"glyphBoxes", "textInterp", "clipRegion", "layerBlend", "particleLayer", "pageDim", "fullRepaint"}
)
_ALLOWED_COST = frozenset({"low", "mid", "high"})


def _apply_render_specs(skills: tuple[Skill, ...]) -> tuple[Skill, ...]:
    """把规格表合并进技能定义，并在导入时就暴露配置错误（而不是等到运行到那一幕）。"""
    ids = {s.id for s in skills}
    unknown_specs = set(RENDER_SPEC) - ids
    if unknown_specs:
        raise AssertionError(f"渲染规格里有技能库里不存在的 id：{sorted(unknown_specs)}")
    merged: list[Skill] = []
    for skill in skills:
        spec = RENDER_SPEC.get(skill.id)
        if spec is None:
            raise AssertionError(f"技能 {skill.id} 缺渲染规格，C 端无法实现")
        bad_primitives = set(spec["primitives"]) - set(PRIMITIVES)
        if bad_primitives:
            raise AssertionError(f"{skill.id} 用了未登记的原语：{sorted(bad_primitives)}")
        bad_requires = set(spec["requires"]) - _ALLOWED_REQUIRES
        if bad_requires:
            raise AssertionError(f"{skill.id} 声明了未知能力依赖：{sorted(bad_requires)}")
        if spec["cost"] not in _ALLOWED_COST:
            raise AssertionError(f"{skill.id} 成本分级非法：{spec['cost']}")
        if spec["degrade_to"] not in ids:
            raise AssertionError(f"{skill.id} 的退化目标不存在：{spec['degrade_to']}")
        merged.append(replace(skill, **spec))
    return tuple(merged)


SKILLS = _apply_render_specs(SKILLS)

SKILL_MAP: dict[str, Skill] = {s.id: s for s in SKILLS}
SKILL_IDS: tuple[str, ...] = tuple(SKILL_MAP)

CHAR_SKILLS = frozenset({"rotate3d", "typewriter", "wave", "decode"})

_COMPILED_TARGETS = {
    s.id: [re.compile(p) for p in s.target_patterns] for s in SKILLS
}
_COMPILED_CUES = {
    s.id: [re.compile(p) for p in s.cue_patterns] for s in SKILLS
}


def catalog_text(allowed: set[str] | None = None) -> str:
    """给模型看的技能目录：带上禁忌，模型才知道「不要用在哪」，比只给描述准。"""
    lines = []
    for s in SKILLS:
        if allowed is not None and s.id not in allowed:
            continue
        line = f"{s.id}｜{s.name}｜{s.desc}｜适合:{'/'.join(s.tags)}"
        if s.avoid:
            line += f"｜忌:{s.avoid}"
        lines.append(line)
    return "\n".join(lines)


def extract_target(skill_id: str, text: str) -> str:
    """从原文里抽一段作为特效作用目标，抽不到返回空串。"""
    for pattern in _COMPILED_TARGETS.get(skill_id, []):
        match = pattern.search(text)
        if match:
            return match.group(0).strip()
    return ""


def cue_score(skill_id: str, text: str) -> int:
    return sum(1 for pattern in _COMPILED_CUES.get(skill_id, []) if pattern.search(text))


def to_public_list(allowed: set[str] | None = None) -> list[dict]:
    return [s.to_public() for s in SKILLS if allowed is None or s.id in allowed]


def degrade_chain(skill_id: str, limit: int = 6) -> list[str]:
    """退化链：客户端缺能力时依次尝试的顺序，最后一项一定是自洽的终止技能。

    能力协商要用它，所以这里把「链路必须收敛」做成可查询的，而不是散落在文档里。
    """
    chain = [skill_id]
    while len(chain) < limit:
        nxt = SKILL_MAP[chain[-1]].degrade_to
        if nxt == chain[-1]:
            break
        if nxt in chain:
            raise AssertionError(f"退化链成环：{' -> '.join(chain + [nxt])}")
        chain.append(nxt)
    return chain


def _self_check() -> None:
    for sid in SKILL_IDS:
        chain = degrade_chain(sid)
        if chain[-1] != "slide":
            raise AssertionError(f"{sid} 的退化链没有落到 slide：{' -> '.join(chain)}")
    if SKILL_MAP["slide"].degrade_to != "slide":
        raise AssertionError("slide 必须是退化终点（degrade_to 指向自身）")


_self_check()
