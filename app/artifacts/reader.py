"""阅读增强产物：大纲 / 摘要 / 要点 / 任务表 / 时间轴 / 数据卡 / 术语注释 / 检索。

全部是**确定性规则**，不调模型。三条理由：
1. 每条产物都必须能精确指回原文（p, start, len, quote）。模型给的条目一旦定位不到
   就只能丢，规则抽取天然可定位 —— 这是「可追溯」这条产品承诺的地基；
2. 没有密钥、甚至断网时也要能出结果，演示不能因为没配 Key 就整页空白；
3. 数字与时限是公文里最不能编的东西。编一个「整改率 95%」比不写更糟。

产物契约（前端按这个渲染，其它字段可增不可改）：

    anchor := {p, start, len, quote}   # p 是段落下标，start 是段内字符偏移
"""
from __future__ import annotations

import json
import re
from typing import Any, Iterable, Sequence

from ..llm.factory import create_provider
from .config import load_artifacts_config

# ---------------- 基础常量 ----------------

_SENT_END = "。；！？"

# 数据只认带明确量纲的。「17 处水源地」「12 项指标」「2 小时」都是可核对的量，
# 「第 3 次」「2026 年」「17:00」不是 —— 前者靠 `(?<![第\d.])` 挡序数，
# 后者压根不在量纲表里（「年」「日」「时」故意不收，否则每条日期都会变成数据卡）。
NUM_RE = re.compile(
    r"(?<![第\d.])(\d+(?:\.\d+)?)\s*"
    r"(万公里|公里|万元|亿元|万人次|平方米|吨|%|％|处|家|户|眼|项|次|人|台|套|座|条|份|小时|分钟)"
)

ABS_DATE = re.compile(r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日")
MONTH_DATE = re.compile(r"(?<![\d年])(\d{1,2})\s*月\s*(\d{1,2})\s*日(?![\d])")
MONTH_END = re.compile(r"(\d{1,2})\s*月底")

ORG_RE = re.compile(
    r"(?:国家|省|市|区|县|镇|街道)?[\u4e00-\u9fa5]{2,8}"
    r"(?:分局|局|委员会|办公室|管理中心|指挥部|人民政府|管理处|集团|公司)"
)

# 中文机构名没有词边界，正则会把前面的定语一起吃进来：
#   「责任单位四类字段按市局」→ 不是机构；「前报送市水源地保护办公室」→ 是机构。
# 前一类靠停用词表剔除，后一类靠剥掉左侧谓语。
NON_ORG = ("单位", "字段", "模板", "内容", "要求", "情况", "工作", "数据", "标准",
           "编号", "状态", "时限", "人员", "资金", "任务", "台账", "清单", "事项", "问题", "规定", "本单")

RISK_WORDS = ("严禁", "禁止", "不得", "追责", "问责", "处罚", "瞒报", "漏报", "迟报", "违规", "弄虚作假", "涉嫌犯罪")
GOAL_WORDS = ("总体目标", "工作目标", "必须达到", "确保", "目标", "全面摸清")
TASK_VERBS = (
    "负责", "开展", "建立", "推进", "落实", "完成", "排查", "整治", "核查", "报送",
    "组织", "检测", "巡查", "改造", "封堵", "演练", "上报", "规范", "保障", "归集",
)

# 政策与专名释义库：(词条, 权威释义, 档位 L1=政策法规/核心机制 L2=业务专名, 政策来源/发布原文)
GLOSSARY: tuple[tuple[str, str, str, str], ...] = (
    (
        "集中式饮用水水源地",
        "为城市或乡镇集中供水、取水量达到规定规模的水源地，须依法划定保护区并设置界标与警示牌。",
        "L1",
        "《中华人民共和国水污染防治法》第六十三条 / 生态环境部《集中式饮用水水源地规范化建设环境保护技术要求》（HJ 773-2015）",
    ),
    (
        "一级保护区",
        "水源地保护层级中管控最严的核心区域，禁止新建、改建、扩建与供水设施和保护水源无关的建设项目。",
        "L1",
        "《中华人民共和国水污染防治法》第六十五条",
    ),
    (
        "二级保护区",
        "一级保护区外围的缓冲管控区，禁止新建排放污染物的建设项目，已建排污项目须依法拆除或关闭。",
        "L1",
        "《中华人民共和国水污染防治法》第六十六条",
    ),
    (
        "一源一档",
        "以单处水源地为单元建立全要素电子与纸质台账，归集区划批复、取水口坐标、污染源清单及监测整改记录。",
        "L1",
        "生态环境部、水利部《全国集中式饮用水水源地环境保护专项行动方案》（环环监〔2018〕25号）",
    ),
    (
        "一患一策",
        "针对排查发现的每一处环境隐患单独制定整治方案，明确责任单位、整改措施、完成时限与销号验收标准。",
        "L1",
        "生态环境部《饮用水水源地环境保护专项排查整治工作指南》",
    ),
    (
        "闭环管理",
        "建立“排查发现—交办督办—整改落实—核查销号—回头看”全链条机制，确保每项问题责任到人、留痕可溯。",
        "L1",
        "国务院办公厅《关于加强生态环境保护督察整改工作的指导意见》",
    ),
    (
        "挂牌督办",
        "对问题突出、整改滞后或存在反弹风险的地区和单位，由上级部门公开挂牌列管、限期整改并通报进展。",
        "L1",
        "生态环境部《环境违法案件挂牌督办管理办法》（环办〔2009〕117号）",
    ),
    (
        "排污口",
        "直接或通过沟渠、管道等间接向江河湖库水体排放工业废水、生活污水的口门，须依法排查登记并分类整治。",
        "L2",
        "国务院办公厅《关于加强入河入海排污口监督管理工作的实施意见》（国办函〔2022〕17号）",
    ),
    (
        "河长制",
        "由各级党政主要负责同志担任河长湖长，统筹水资源保护、水域岸线管理、水污染防治与水环境治理的制度。",
        "L1",
        "中共中央办公厅、国务院办公厅《关于全面推行河长制的意见》（厅字〔2016〕42号）",
    ),
    (
        "备用水源",
        "主水源发生突发水污染事件或水量不足时启用的应急替代水源，须定期演练切换装置并保障管网连通。",
        "L2",
        "住房城乡建设部、生态环境部《城市供水应急能力建设技术指南》",
    ),
    (
        "交叉督查",
        "由上级部门统筹抽调异地执法与技术骨干开展互查核验，防止属地自查自纠流于形式。",
        "L2",
        "生态环境部《生态环境保护综合行政执法稽查办法》",
    ),
    (
        "双人办案",
        "现场检查、调查取证及文书送达须由两名以上持有行政执法证的人员共同实施，确保程序合法、证据有效。",
        "L2",
        "《中华人民共和国行政处罚法》第四十二条 / 《生态环境行政处罚办法》第二十一条",
    ),
    (
        "面源污染",
        "农业化肥农药施用、畜禽养殖、农村生活污水等分散排放形成的水体污染，区别于固定排污口的点源污染。",
        "L2",
        "农业农村部、生态环境部《农业面源污染治理与监督指导实施方案（试行）》（环办土壤〔2021〕8号）",
    ),
    (
        "取水口",
        "供水工程从江河、湖泊、水库或地下水含水层直接引取原水的构筑物进口位置，是保护区划定的核心基准点。",
        "L2",
        "《饮用水水源保护区划分技术规范》（HJ 338-2018）",
    ),
    (
        "销号",
        "隐患整治完成并经现场复核、两级签字确认后，在督办台账中正式核销办结的程序。",
        "L2",
        "生态环境督察整改销号工作规范",
    ),
    (
        "溯源",
        "围绕水质异常或违法排污点位，沿管网、支流及汇水区域反向追查污染源头与责任主体的技术执法手段。",
        "L2",
        "生态环境部《入河排污口监督管理技术指南 溯源总则》（HJ 1312-2023）",
    ),
)

POLICY_DOCS: dict[str, dict[str, str]] = {
    "集中式饮用水水源地": {
        "title": "中华人民共和国水污染防治法",
        "docNo": "主席令第七十号（2017年修正）",
        "issuer": "全国人民代表大会常务委员会",
        "effectiveDate": "2018-01-01",
        "article": "第六十三条",
        "excerpt": "国家建立饮用水水源保护区制度。饮用水水源保护区分为一级保护区和二级保护区；必要时，可以在饮用水水源保护区外围划定一定的区域作为准保护区。饮用水水源保护区的划定，由有关市、县人民政府提出划定方案，报省、自治区、直辖市人民政府批准。",
    },
    "一级保护区": {
        "title": "中华人民共和国水污染防治法",
        "docNo": "主席令第七十号（2017年修正）",
        "issuer": "全国人民代表大会常务委员会",
        "effectiveDate": "2018-01-01",
        "article": "第六十五条",
        "excerpt": "禁止在饮用水水源一级保护区内新建、改建、扩建与供水设施和保护水源无关的建设项目；已建成的与供水设施和保护水源无关的建设项目，由县级以上人民政府责令拆除或者关闭。禁止在饮用水水源一级保护区内从事网箱养殖、旅游、游泳、垂钓或者其他可能污染饮用水水体的活动。",
    },
    "二级保护区": {
        "title": "中华人民共和国水污染防治法",
        "docNo": "主席令第七十号（2017年修正）",
        "issuer": "全国人民代表大会常务委员会",
        "effectiveDate": "2018-01-01",
        "article": "第六十六条",
        "excerpt": "禁止在饮用水水源二级保护区内新建、改建、扩建排放污染物的建设项目；已建成的排放污染物的建设项目，由县级以上人民政府责令拆除或者关闭。在饮用水水源二级保护区内从事网箱养殖、旅游等活动的，应当按照规定采取措施，防止污染饮用水水体。",
    },
    "一源一档": {
        "title": "全国集中式饮用水水源地环境保护专项行动方案",
        "docNo": "环环监〔2018〕25号",
        "issuer": "生态环境部、水利部",
        "effectiveDate": "2018-03-23",
        "article": "排查整治台账要求",
        "excerpt": "各地要逐一建立集中式饮用水水源地环境问题清单和“一源一档”工作台账，全面归集保护区划定批复、界标警示牌设置、一级二级保护区内排污口与违建项目整治进展、日常巡查及水质监测档案，实现问题动态清零与长效管护。",
    },
    "挂牌督办": {
        "title": "环境违法案件挂牌督办管理办法",
        "docNo": "环办〔2009〕117号",
        "issuer": "原环境保护部（现生态环境部）",
        "effectiveDate": "2009-09-25",
        "article": "第二条、第八条",
        "excerpt": "挂牌督办是指环境保护行政主管部门对违反环保法律法规、严重污染环境或存在重大环境隐患的案件，公开提出督办要求，限期责令下级部门或责任单位办理并向社会公开结果。被挂牌督办的单位未按期完成整改的，应当依法依规追究相关责任。",
    },
    "排污口": {
        "title": "国务院办公厅关于加强入河入海排污口监督管理工作的实施意见",
        "docNo": "国办函〔2022〕17号",
        "issuer": "国务院办公厅",
        "effectiveDate": "2022-01-29",
        "article": "总体要求与分类整治",
        "excerpt": "坚持有口皆查、应查尽查，摸清入河入海排污口底数并建立台账。按照“依法取缔一批、清理合并一批、规范整治一批”原则，严禁在饮用水水源保护区内设置排污口，对非法设置的排污口坚决依法封堵取缔。",
    },
    "河长制": {
        "title": "关于全面推行河长制的意见",
        "docNo": "厅字〔2016〕42号",
        "issuer": "中共中央办公厅、国务院办公厅",
        "effectiveDate": "2016-12-11",
        "article": "主要任务",
        "excerpt": "全面建立省、市、县、乡四级河长体系，各级河长负责组织领导相应河湖的管理和保护工作，包括水资源保护、水域岸线管理、水污染防治、水环境治理等，牵头组织对侵占河道、围垦湖泊、非法排污等突出问题依法进行清理整治。",
    },
    "双人办案": {
        "title": "中华人民共和国行政处罚法 / 生态环境行政处罚办法",
        "docNo": "生态环境部令第30号",
        "issuer": "全国人大常委会 / 生态环境部",
        "effectiveDate": "2023-07-01",
        "article": "第四十二条 / 第二十一条",
        "excerpt": "行政处罚应当由具有行政执法资格的执法人员实施。执法人员不得少于两人，法律另有规定的除外。执法人员在调查或者进行检查时，应当主动向当事人或者有关人员出示执法证件。",
    },
    "面源污染": {
        "title": "农业面源污染治理与监督指导实施方案（试行）",
        "docNo": "环办土壤〔2021〕8号",
        "issuer": "生态环境部、农业农村部",
        "effectiveDate": "2021-03-19",
        "article": "重点任务",
        "excerpt": "加强饮用水水源保护区等重点流域区域农业面源污染防治，推进化肥农药减量增效、畜禽粪污资源化利用和农田退水生态拦截，防止分散式农业和农村生活污染影响水体环境质量。",
    },
}

CITATION_RE = re.compile(r"《([^》]{2,32})》")
DOCNO_RE = re.compile(r"([\u4e00-\u9fa5]{1,10}[〔\[]\d{4}[〕\]]\s*\d{1,4}\s*号)")

DEFINE_RE = re.compile(
    r"(?:本(?:通知|方案|意见|办法|细则)|该(?:通知|方案))?所称([\u4e00-\u9fa5A-Za-z]{2,12})[，,]?\s*是指([^。]{4,90})"
)
# 括号内释义：「集中式饮用水水源地（指……）」
PAREN_DEF_RE = re.compile(r"([\u4e00-\u9fa5]{3,12})[（(](?:即|指)([^）)]{4,80})[）)]")

MAX_TERMS_L1 = 6
MAX_TERMS_L2 = 6
MAX_TERMS = 10
MAX_TERMS_PER_PARA = 3
MAX_KEYPOINTS = 10
MAX_TASKS = 8
MAX_NUMBERS = 12


# ---------------- 工具 ----------------


def split_sentences(text: str) -> list[str]:
    """按中文句末标点切句，保留标点。不引分词库：公文句子边界很规整。"""
    out: list[str] = []
    buf = ""
    for ch in text:
        buf += ch
        if ch in _SENT_END:
            if buf.strip():
                out.append(buf.strip())
            buf = ""
    if buf.strip():
        out.append(buf.strip())
    return out


def make_anchor(p: int, text: str, quote: str, start: int | None = None) -> dict[str, Any] | None:
    """把「一句话」定位回段内偏移。定位不到就返回 None —— 宁可不展示，也不给假锚点。"""
    if not quote:
        return None
    at = -1
    if isinstance(start, int) and start >= 0 and text[start : start + len(quote)] == quote:
        at = start
    if at < 0:
        at = text.find(quote)
    if at < 0:
        # 原文里有换行/多余空白时，按压缩后的文本再找一次
        flat = re.sub(r"\s+", "", text)
        pos = flat.find(re.sub(r"\s+", "", quote))
        if pos >= 0:
            seen = 0
            for i, ch in enumerate(text):
                if ch.isspace():
                    continue
                if seen == pos:
                    at = i
                    break
                seen += 1
    if at < 0:
        return None
    return {"p": p, "start": at, "len": len(quote), "quote": quote}


def _clip(s: str, n: int) -> str:
    s = s.strip()
    return s if len(s) <= n else s[: n - 1] + "…"


def _norm_blocks(paragraphs: Iterable[Any]) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    for raw in paragraphs or []:
        if isinstance(raw, dict):
            k = str(raw.get("k") or raw.get("kind") or "body").strip() or "body"
            t = str(raw.get("t") or raw.get("text") or "").strip()
        else:
            k, t = "body", str(raw).strip()
        if t:
            out.append((k, t))
    return out


# ---------------- 各产物 ----------------


def build_outline(blocks: Sequence[tuple[str, str]]) -> list[dict[str, Any]]:
    """大纲树：标题 / 一级标题（一、）/ 二级条目（（一））。"""
    out: list[dict[str, Any]] = []
    for p, (k, t) in enumerate(blocks):
        level: int | None = None
        if k == "title":
            level, label = 0, t
        elif k == "h2":
            level, label = 1, t
        elif k == "item":
            m = re.match(r"^(（[一二三四五六七八九十]+）[^：:]{2,26})", t)
            level, label = 2, (m.group(1) if m else t)
        if level is None:
            continue
        out.append({"p": p, "level": level, "label": _clip(label, 34)})
    return out


def build_summary(blocks: Sequence[tuple[str, str]]) -> dict[str, Any]:
    """抽取式摘要：不生成新句子，只挑原文里的句子。

    `mode: extractive` 是给前端看的：摘要里的每一句都能在正文里找到，
    所以可以标「原文摘句」而不是「AI 概括」，可信度不同。
    """
    abstract: dict[str, Any] | None = None
    for p, (k, t) in enumerate(blocks):
        if k != "body":
            continue
        sents = split_sentences(t)
        if not sents:
            continue
        lead = "".join(sents[:2])
        abstract = {"text": _clip(lead, 140), "anchor": make_anchor(p, t, lead)}
        break

    sections: list[dict[str, Any]] = []
    for p, (k, t) in enumerate(blocks):
        if k != "h2":
            continue
        gist = ""
        gp = -1
        for q in range(p + 1, min(p + 4, len(blocks))):
            nk, nt = blocks[q]
            if nk == "h2":
                break
            sents = split_sentences(nt)
            if sents:
                gist, gp = _clip(sents[0], 72), q
                break
        entry: dict[str, Any] = {"p": p, "title": t, "gist": gist}
        if gp >= 0 and gist:
            entry["anchor"] = make_anchor(gp, blocks[gp][1], gist.rstrip("…"))
        sections.append(entry)
    return {"mode": "extractive", "abstract": abstract, "sections": sections}


def build_keypoints(blocks: Sequence[tuple[str, str]]) -> list[dict[str, Any]]:
    """要点：按「目标 / 任务 / 风险 / 时限」四类抽句，每类都带原文锚点。"""
    out: list[dict[str, Any]] = []
    for p, (k, t) in enumerate(blocks):
        # h2 是标题不是要点：「二、排查范围」被当成一条 task 会让整份清单失焦
        if k not in ("body", "item"):
            continue
        for sent in split_sentences(t):
            kind = ""
            if any(w in sent for w in RISK_WORDS):
                kind = "risk"
            elif any(w in sent for w in GOAL_WORDS) or NUM_RE.search(sent):
                kind = "goal"
            elif any(w in sent for w in TASK_VERBS):
                kind = "task"
            if not kind:
                continue
            anchor = make_anchor(p, t, sent)
            if not anchor:
                continue
            out.append({
                "id": f"kp{p}-{anchor['start']}",
                "type": kind,
                "text": _clip(sent, 96),
                "anchor": anchor,
            })
    # 同类只留前几条，避免一屏全是「严禁」
    seen: dict[str, int] = {}
    kept: list[dict[str, Any]] = []
    for item in out:
        n = seen.get(item["type"], 0)
        if n >= 4:
            continue
        seen[item["type"]] = n + 1
        kept.append(item)
        if len(kept) >= MAX_KEYPOINTS:
            break
    return kept


def build_tasks(blocks: Sequence[tuple[str, str]]) -> list[dict[str, Any]]:
    """任务表：动作 + 责任主体 + 时限。

    收两条通道，而不是见一条收一条：
      strong —— 主体与时限都有，能直接督办；
      weak   —— 只有其一，得先问清楚才能督办。
    名额先给 strong：演示时第一屏就是「谁办、几号前办完」，不用往下滚。
    若按原文顺序取，前几段的「阶段安排」会把名额吃光，真正能督办的反倒进不来。
    """
    strong: list[dict[str, Any]] = []
    weak: list[dict[str, Any]] = []
    for p, (k, t) in enumerate(blocks):
        if k not in ("item", "body"):
            continue
        for sent in split_sentences(t):
            # 太短的句子多半是「（二）严格信息报送。」这类小标题残句，不是可督办的任务
            if len(sent) < 12 or not any(v in sent for v in TASK_VERBS):
                continue
            # 主体只从本句找。退到整段去找，会把上一句的主语安到这句头上。
            orgs = [m.group(0) for m in ORG_RE.finditer(sent)]
            usable = [x for x in (_trim_org(o) for o in orgs) if _is_org(x)]
            owner = usable[0] if usable else ""
            dates = [m.group(0) for m in ABS_DATE.finditer(sent)]
            deadline = dates[0] if dates else ""
            if not owner and not deadline:
                continue
            anchor = make_anchor(p, t, sent)
            if not anchor:
                continue
            row = {
                "id": f"tk{p}-{anchor['start']}",
                "task": _clip(sent, 88),
                "owner": owner,
                "deadline": deadline,
                "anchor": anchor,
            }
            (strong if owner and deadline else weak).append(row)
            break  # 一段只出一条任务，否则同一段会重复三次
    out = strong[:MAX_TASKS]
    if len(out) < MAX_TASKS:
        out += weak[: MAX_TASKS - len(out)]
    return out



# 中文没有词边界，机构名最左端常粘着介词或谓语：
#   「档案由属地分局」→ 属地分局；「前报送市水源地保护办公室」→ 市水源地保护办公室
# 按这些虚词/动词一切，取最右一段 —— 机构名本身不会以它们开头。
_ORG_CUT = re.compile(r"[由报送经向至到在对于把从与和及应须请要据按将给让使被]")
_ORG_SUFFIX = ("分局", "局", "委员会", "办公室", "管理中心", "指挥部", "人民政府", "管理处", "集团", "公司")


def _trim_org(word: str) -> str:
    return _ORG_CUT.split(word)[-1]


def _is_org(name: str) -> bool:
    if not name or not name.endswith(_ORG_SUFFIX):
        return False
    if len(name) < 3 or len(name) > 14:
        return False
    return not any(bad in name for bad in NON_ORG)


def build_timeline(blocks: Sequence[tuple[str, str]]) -> list[dict[str, Any]]:
    """时间轴：绝对日期归一化成 YYYY-MM-DD，同一天的多条合并成一个节点。"""
    default_year = ""
    for _, t in blocks:
        m = ABS_DATE.search(t)
        if m:
            default_year = m.group(1)
            break

    nodes: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for p, (k, t) in enumerate(blocks):
        # 版头/发文字号/主送/落款/成文日期都不是「工作节点」：
        # 把成文日期排进时间轴，会让整条轴的第一个点变成「文件签发日」，语义就错了。
        if k in ("redhead", "docno", "addr", "sign", "date"):
            continue
        for m in ABS_DATE.finditer(t):
            y, mo, d = m.group(1), int(m.group(2)), int(m.group(3))
            key = f"{y}-{mo:02d}-{d:02d}"
            label = f"{y}年{mo}月{d}日"
            _push_node(nodes, order, key, label, p, t, m.group(0))
        # 不再「本段有绝对日期就跳过」。写着「8月1日至9月15日」的区间句，
        # 只记起点会把督查截止那天整条漏掉，而那往往正是最该演的那个点。
        # MONTH_DATE 的前置断言已经挡住「2026年6月20日」里重复的「6月20日」，不会重记。
        for m in MONTH_DATE.finditer(t):
            mo, d = int(m.group(1)), int(m.group(2))
            if not (1 <= mo <= 12 and 1 <= d <= 31):
                continue
            y = default_year or "2026"
            key = f"{y}-{mo:02d}-{d:02d}"
            _push_node(nodes, order, key, f"{y}年{mo}月{d}日", p, t, m.group(0))
        for m in MONTH_END.finditer(t):
            mo = int(m.group(1))
            if not (1 <= mo <= 12):
                continue
            y = default_year or "2026"
            key = f"{y}-{mo:02d}-99"  # 月底排在当月最后
            _push_node(nodes, order, key, f"{mo}月底前", p, t, m.group(0))

    out = [nodes[k] for k in sorted(order)]
    for i, node in enumerate(out):
        node["seq"] = i + 1
    return out


def _push_node(
    nodes: dict[str, dict[str, Any]],
    order: list[str],
    key: str,
    label: str,
    p: int,
    text: str,
    quote: str,
) -> None:
    anchor = make_anchor(p, text, quote)
    if not anchor:
        return
    node = nodes.get(key)
    if node is None:
        node = {"key": key, "label": label, "items": []}
        nodes[key] = node
        order.append(key)
    if any(it["anchor"]["p"] == p for it in node["items"]):
        return
    node["items"].append({"p": p, "text": _clip(text, 60), "anchor": anchor})


def _extract_metric_label(text: str, start: int, end: int, raw: str, unit: str) -> tuple[str, str]:
    """为数字抽取业务指标名称与类别，避免只展示光秃秃的数字。"""
    # 取数字所在分句
    left_sep = max(text.rfind(c, 0, start) for c in ("。", "；", "，", "：", "（", "("))
    right_sep_candidates = [text.find(c, end) for c in ("。", "；", "，", "）", ")")]
    right_pos = min((x for x in right_sep_candidates if x >= 0), default=len(text))
    clause = text[left_sep + 1 : right_pos].strip()

    prefix = text[left_sep + 1 : start].strip()
    suffix = text[end : right_pos].strip()
    # 剥掉前缀里的常见虚词/动词/量词前缀
    prefix = re.sub(r"^(?:其中|共|共计|合计|约|约达|达到|不少于|不超过|超过|至少|最多|力争|确保|完成|排查|整改|封堵|新增|累计|按|在)\s*", "", prefix)
    if len(prefix) > 14:
        prefix = prefix[-14:]
    if prefix and len(prefix) >= 2:
        metric = prefix
    elif suffix and len(suffix) >= 2:
        metric = re.sub(r"^[的了和与及]", "", suffix)[:12]
    else:
        metric = _clip(clause, 14) or raw

    if unit == "%" or any(w in clause for w in ("必须", "确保", "达标", "整改率", "严禁")):
        cat = "redline"
    elif unit in ("万元", "亿元"):
        cat = "budget"
    elif unit in ("小时", "分钟", "次"):
        cat = "duration"
    else:
        cat = "workload"

    return re.sub(r"(?:达到|为|达|占|约|共)$", "", metric.strip("的：: ")) or raw, cat


def build_numbers(blocks: Sequence[tuple[str, str]]) -> list[dict[str, Any]]:
    """指标台账：每个量化数字都附带指标名称、类别与原文分句，点一下定位文稿对应句子。"""
    buckets: list[list[dict[str, Any]]] = []
    seen: set[tuple[str, str]] = set()
    for p, (k, t) in enumerate(blocks):
        if k in ("redhead", "docno", "sign", "date"):
            continue
        row: list[dict[str, Any]] = []
        for m in NUM_RE.finditer(t):
            value, unit = m.group(1), m.group(2)
            if unit == "％":
                unit = "%"
            dedup = (value, unit)
            if dedup in seen:
                continue
            seen.add(dedup)
            anchor = make_anchor(p, t, m.group(0))
            if not anchor:
                continue
            metric, category = _extract_metric_label(t, m.start(), m.end(), m.group(0), unit)
            left_s = max(t.rfind(c, 0, m.start()) for c in _SENT_END)
            right_s = min((x for x in (t.find(c, m.end()) for c in _SENT_END) if x >= 0), default=len(t))
            context_sent = t[left_s + 1 : right_s].strip()
            row.append({
                "id": f"nb{p}-{anchor['start']}",
                "value": value,
                "unit": unit,
                "raw": m.group(0),
                "metric": metric,
                "category": category,
                "context": _clip(context_sent, 56),
                "anchor": anchor,
            })
        if row:
            buckets.append(row)

    groups = buckets
    if len(groups) > MAX_NUMBERS:
        step = (len(groups) - 1) / (MAX_NUMBERS - 1)
        groups = [buckets[min(len(buckets) - 1, round(i * step))] for i in range(MAX_NUMBERS)]
    picked: list[dict[str, Any]] = []
    for row in groups:
        pct = next((it for it in row if it["unit"] == "%"), None)
        picked.append(pct or row[0])

    # 段数不够（短公文）时按段补齐，仍守住总名额
    taken = {it["id"] for it in picked}
    for b in buckets:
        for it in b:
            if len(picked) >= MAX_NUMBERS:
                break
            if it["id"] not in taken:
                picked.append(it)
                taken.add(it["id"])
    picked.sort(key=lambda n: (n["anchor"]["p"], n["anchor"]["start"]))
    return picked



def build_terms(blocks: Sequence[tuple[str, str]]) -> list[dict[str, Any]]:
    """术语注释：文内显式定义优先，其次词典。

    source 决定 UI 上的可信度标签：
      defined  原文自己下的定义 —— 最高，可当权威
      glossary 内置词典     —— 中，标「释义」
      （将来接知识库后才有 authoritative 一档）

    密度是产品要求，不是技术限制：一条正文里处处是角标，正文就没法读了。
    所以这里做三件事：同段最多 2 个、L1/L2 分档限量、全篇封顶 10 个。
    """
    candidates: list[dict[str, Any]] = []
    used: set[str] = set()

    def push(
        p: int,
        term: str,
        gloss: str,
        level: str,
        source: str,
        start: int,
        policy_source: str = "",
    ) -> None:
        if term in used or len(gloss) < 6 or start is None or start < 0:
            return
        used.add(term)
        candidates.append({
            "term": term,
            "gloss": _clip(gloss, 100),
            "level": level,
            "source": source,
            "policySource": policy_source,
            "anchor": {"p": p, "start": start, "len": len(term), "quote": term},
        })

    # 1) 文内显式定义：「本通知所称××，是指……」「××（指……）」
    for p, (_, t) in enumerate(blocks):
        for m in DEFINE_RE.finditer(t):
            term, gloss = m.group(1).strip(), m.group(2).strip().rstrip("。")
            push(p, term, gloss, "L1", "defined", t.find(term), f"本文第 {p + 1} 段明确界定")
        for m in PAREN_DEF_RE.finditer(t):
            term, gloss = m.group(1).strip(), m.group(2).strip()
            push(p, term, gloss, "L1", "defined", t.find(term), f"本文第 {p + 1} 段原文注释")

    # 2) 政策词典命中：只取首次出现，附带政策依据/文号
    for term, gloss, level, policy_src in GLOSSARY:
        if term in used:
            continue
        for p, (_, t) in enumerate(blocks):
            at = t.find(term)
            if at < 0:
                continue
            push(p, term, gloss, level, "glossary", at, policy_src)
            break

    # 3) 选词：先 L1 后 L2，同段两个为限，封顶 10 个
    picked: list[dict[str, Any]] = []
    per_para: dict[int, int] = {}
    budget = {"L1": MAX_TERMS_L1, "L2": MAX_TERMS_L2}
    for level in ("L1", "L2"):
        for cand in sorted(candidates, key=lambda c: (c["anchor"]["p"], c["anchor"]["start"])):
            if len(picked) >= MAX_TERMS or budget[level] <= 0:
                break
            if cand["level"] != level:
                continue
            p = cand["anchor"]["p"]
            if per_para.get(p, 0) >= MAX_TERMS_PER_PARA:
                continue
            picked.append(cand)
            per_para[p] = per_para.get(p, 0) + 1
            budget[level] -= 1

    # 按正文顺序输出，角标才是顺着读下来的
    picked.sort(key=lambda x: (x["anchor"]["p"], x["anchor"]["start"]))
    for i, cand in enumerate(picked):
        cand.pop("_order", None)
        cand["id"] = f"tm{cand['anchor']['p']}-{cand['anchor']['start']}"
    return picked


# ---------------- 公文元数据 / 红线 / 法规 / 图表 ----------------


def build_meta(blocks: Sequence[tuple[str, str]]) -> dict[str, Any]:
    """公文基础头要素：文种、发文字号、发文单位、主送机关、成文日期。"""
    doc_type = ""
    doc_number = ""
    issuer = ""
    recipient = ""
    date_str = ""
    anchors: dict[str, Any] = {}

    for p, (k, t) in enumerate(blocks):
        if k == "redhead" and not issuer:
            issuer = t.strip()
            a = make_anchor(p, t, issuer)
            if a:
                anchors["issuer"] = a
        elif k == "docno" and not doc_number:
            doc_number = t.strip()
            a = make_anchor(p, t, doc_number)
            if a:
                anchors["docNumber"] = a
        elif k == "title" and not doc_type:
            for suffix in ("通知", "通报", "方案", "意见", "请示", "报告", "纪要", "办法", "细则", "决定", "公告"):
                if suffix in t:
                    doc_type = suffix
                    break
            a = make_anchor(p, t, t.strip())
            if a:
                anchors["title"] = a
        elif k == "to" and not recipient:
            recipient = t.strip().rstrip("：:")
            a = make_anchor(p, t, recipient)
            if a:
                anchors["recipient"] = a
        elif k == "sign" and not issuer:
            issuer = t.strip()
            a = make_anchor(p, t, issuer)
            if a:
                anchors["issuer"] = a
        elif k == "date" and not date_str:
            date_str = t.strip()
            a = make_anchor(p, t, date_str)
            if a:
                anchors["date"] = a

    if not doc_number:
        for p, (_, t) in enumerate(blocks[:6]):
            m = DOCNO_RE.search(t)
            if m:
                doc_number = m.group(1)
                a = make_anchor(p, t, doc_number)
                if a:
                    anchors["docNumber"] = a
                break

    if not date_str:
        for p in range(len(blocks) - 1, max(-1, len(blocks) - 6), -1):
            _, t = blocks[p]
            m = ABS_DATE.search(t)
            if m:
                date_str = m.group(0)
                a = make_anchor(p, t, date_str)
                if a:
                    anchors["date"] = a
                break

    return {
        "docType": doc_type or "公文",
        "docNumber": doc_number,
        "issuer": issuer,
        "recipient": recipient,
        "date": date_str,
        "anchors": anchors,
    }


def build_risks(blocks: Sequence[tuple[str, str]], limit: int = 10) -> list[dict[str, Any]]:
    """红线与问责条款清单：提取严禁/不得/追责/一票否决/挂牌督办等条款。"""
    out: list[dict[str, Any]] = []
    seen_p: set[int] = set()
    strong_words = ("严禁", "追责", "问责", "一票否决", "通报批评", "挂牌督办", "涉嫌犯罪", "弄虚作假")
    for p, (k, t) in enumerate(blocks):
        if k in ("redhead", "docno", "title", "to", "sign", "date", "h2"):
            continue
        if p in seen_p:
            continue
        for sent in split_sentences(t):
            hits = [w for w in RISK_WORDS if w in sent]
            if not hits and "挂牌督办" not in sent and "一票否决" not in sent:
                continue
            anchor = make_anchor(p, t, sent)
            if not anchor:
                continue
            seen_p.add(p)
            level = "high" if any(w in sent for w in strong_words) else "medium"
            out.append({
                "id": f"rk{p}-{anchor['start']}",
                "level": level,
                "keyword": hits[0] if hits else ("挂牌督办" if "挂牌督办" in sent else "红线"),
                "text": _clip(sent, 84),
                "anchor": anchor,
            })
            break
        if len(out) >= limit:
            break
    return out


def build_citations(blocks: Sequence[tuple[str, str]], limit: int = 10) -> list[dict[str, Any]]:
    """依据与引用法规清单：提取文中出现的《法规/文件》与文号。"""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for p, (k, t) in enumerate(blocks):
        if k in ("redhead", "docno", "sign", "date"):
            continue
        for m in CITATION_RE.finditer(t):
            title = m.group(1).strip()
            if title in seen or len(title) < 3:
                continue
            anchor = make_anchor(p, t, m.group(0))
            if not anchor:
                continue
            seen.add(title)
            out.append({
                "id": f"ct{p}-{anchor['start']}",
                "title": title,
                "kind": "law",
                "anchor": anchor,
            })
            if len(out) >= limit:
                return out
        for m in DOCNO_RE.finditer(t):
            code = m.group(1).strip()
            if code in seen:
                continue
            anchor = make_anchor(p, t, code)
            if not anchor:
                continue
            seen.add(code)
            out.append({
                "id": f"ct{p}-{anchor['start']}",
                "title": code,
                "kind": "docno",
                "anchor": anchor,
            })
            if len(out) >= limit:
                return out
    return out


def build_charts(
    blocks: Sequence[tuple[str, str]],
    tasks: Sequence[dict[str, Any]],
    timeline: Sequence[dict[str, Any]],
    numbers: Sequence[dict[str, Any]],
    chart_types: Sequence[str],
    mode: str = "auto",
) -> list[dict[str, Any]]:
    """按内容智能判断是否需要图表：绝不强行把不同量纲的数字拼成无意义图表。

    - 有模型且 mode != 'rule' 时，由模型结合正文判断是否适合出图及出什么图（可返回空列表）；
    - 无模型或回退规则时，仅当存在「同量纲 >= 3 项可比数值」或「>= 3 个明确责任主体」时才出图。
    """
    allowed = set(chart_types or ("bar", "pie"))

    if mode != "rule":
        llm_charts = _llm_plan_charts(blocks, tasks, numbers, allowed)
        if llm_charts is not None:
            return llm_charts

    charts: list[dict[str, Any]] = []

    # 1) 同量纲可比指标柱状图（禁止不同单位混排）
    if "bar" in allowed and numbers:
        by_unit: dict[str, list[dict[str, Any]]] = {}
        for nb in numbers:
            unit = nb.get("unit") or ""
            if unit:
                by_unit.setdefault(unit, []).append(nb)
        best_unit, best_rows = ("", [])
        for unit, rows in by_unit.items():
            if len(rows) > len(best_rows):
                best_unit, best_rows = unit, rows
        if len(best_rows) >= 3 and len({r["value"] for r in best_rows}) >= 2:
            bar_items: list[dict[str, Any]] = []
            for nb in best_rows[:8]:
                try:
                    val = float(nb["value"])
                except (TypeError, ValueError):
                    continue
                p = nb["anchor"]["p"]
                bar_items.append({
                    "name": f"第{p + 1}段",
                    "value": val,
                    "unit": best_unit,
                    "raw": nb["raw"],
                    "anchor": nb["anchor"],
                })
            if len(bar_items) >= 3:
                charts.append({
                    "id": "chart-numbers-bar",
                    "title": f"同量纲指标对比（{best_unit}）",
                    "subtitle": "点击柱条可定位至文稿对应段落",
                    "kind": "bar",
                    "items": bar_items,
                })

    # 2) 责任主体任务分布饼图（至少 3 个明确主体才成图）
    if "pie" in allowed and tasks:
        by_owner: dict[str, list[dict[str, Any]]] = {}
        for tk in tasks:
            owner = (tk.get("owner") or "").strip()
            if owner:
                by_owner.setdefault(owner, []).append(tk)
        if len(by_owner) >= 3:
            pie_items = [
                {
                    "name": owner,
                    "value": len(rows),
                    "unit": "项",
                    "raw": f"{len(rows)} 项任务",
                    "anchor": rows[0]["anchor"],
                }
                for owner, rows in sorted(by_owner.items(), key=lambda kv: -len(kv[1]))[:8]
            ]
            charts.append({
                "id": "chart-tasks-pie",
                "title": "责任主体任务分布",
                "subtitle": "按牵头/责任单位统计，点击扇区定位首条任务",
                "kind": "pie",
                "items": pie_items,
            })

    return charts


def _llm_plan_charts(
    blocks: Sequence[tuple[str, str]],
    tasks: Sequence[dict[str, Any]],
    numbers: Sequence[dict[str, Any]],
    allowed: set[str],
) -> list[dict[str, Any]] | None:
    """由模型判断本文是否适合生成图表；返回 None 表示不可用（回退规则），返回 [] 表示无需图表。"""
    provider, _ = create_provider()
    if provider is None:
        return None

    num_brief = [
        {"p": n["anchor"]["p"], "raw": n["raw"], "value": n["value"], "unit": n["unit"], "ctx": _clip(blocks[n["anchor"]["p"]][1], 50)}
        for n in numbers[:15]
    ]
    task_brief = [
        {"p": t["anchor"]["p"], "owner": t.get("owner", ""), "task": _clip(t.get("task", ""), 40)}
        for t in tasks[:15]
    ]
    sys_prompt = (
        "你是公文数据分析专家。请判断以下公文抽取的数值与任务是否适合用图表展示。\n"
        "重要原则：\n"
        "1. 不要强行画图！如果数值量纲杂乱不可比、或数据太少没有可视化价值，请直接返回 {\"charts\": []}；\n"
        "2. 同一个柱状图内的所有项必须量纲一致且具有对比意义（如各区域问题数、各阶段目标值）；\n"
        "3. 每个数据项的 quote 必须是原文第 p 段中逐字出现的数字或主体词；\n"
        "4. 只输出严格 JSON：\n"
        '{"charts": [{"title": "图表标题", "kind": "bar或pie", "items": [{"name": "短标签", "value": 10, "unit": "处", "p": 0, "quote": "原文片段"}]}]}'
    )
    try:
        res = provider.chat(
            [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": json.dumps({"numbers": num_brief, "tasks": task_brief}, ensure_ascii=False)},
            ],
            temperature=0.1,
            max_tokens=900,
        )
        raw = (res.content or "").strip()
        if raw.startswith("```"):
            raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.S).strip()
        parsed = json.loads(raw)
        raw_charts = parsed.get("charts")
        if not isinstance(raw_charts, list):
            return None
    except Exception:
        return None

    out: list[dict[str, Any]] = []
    for idx, ch in enumerate(raw_charts[:2]):
        if not isinstance(ch, dict):
            continue
        kind = str(ch.get("kind") or "bar").strip().lower()
        if kind not in ("bar", "pie") or kind not in allowed:
            continue
        title = str(ch.get("title") or "").strip()
        raw_items = ch.get("items")
        if not title or not isinstance(raw_items, list):
            continue
        items: list[dict[str, Any]] = []
        for it in raw_items[:10]:
            if not isinstance(it, dict):
                continue
            p = it.get("p")
            quote = str(it.get("quote") or "").strip()
            name = str(it.get("name") or "").strip()
            unit = str(it.get("unit") or "").strip()
            try:
                val = float(it.get("value"))
            except (TypeError, ValueError):
                continue
            if not name or not quote or not isinstance(p, int) or not (0 <= p < len(blocks)):
                continue
            anchor = make_anchor(p, blocks[p][1], quote)
            if not anchor:
                continue
            items.append({
                "name": name,
                "value": val,
                "unit": unit,
                "raw": f"{it.get('value')}{unit}",
                "anchor": anchor,
            })
        if len(items) >= 2:
            out.append({
                "id": f"chart-ai-{idx}",
                "title": _clip(title, 30),
                "subtitle": "点击图表可定位至文稿对应段落",
                "kind": kind,
                "items": items,
            })
    return out


def _llm_enrich_summary_and_terms(
    blocks: Sequence[tuple[str, str]],
    summary: dict[str, Any],
    terms: list[dict[str, Any]],
    max_terms: int,
    want_summary: bool,
    want_terms: bool,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """当后端已配置真实 LLM 时，补充 AI 摘要与语境术语注释；失败或未配置时静默回退规则结果。"""
    if not (want_summary or want_terms):
        return summary, terms
    provider, _ = create_provider()
    if provider is None:
        return summary, terms

    doc_text = "\n".join(f"[{i}] {t}" for i, (_, t) in enumerate(blocks[:45]))
    existing_terms = {x["term"] for x in terms}

    sys_prompt = (
        "你是政务公文解析专家。请基于提供的带段号公文原文，输出严格 JSON：\n"
        '{"abstract": "80字以内公文主旨概括", "terms": [{"p": 0, "term": "原文中精确出现的政策概念或专有名词", "gloss": "权威准确的释义与执行口径(25~80字)", "policySource": "对应的最新法规条款、政策文件或发布文号（如《水污染防治法》第六十三条、国办函〔2022〕17号等；若为本文自定则写本文第p+1段界定）", "level": "L1或L2"}]}\n'
        "要求：\n"
        "1. term 必须是原文中逐字出现过的词，不要造词；\n"
        "2. 只挑最需要政策依据与专业解释的词条（最多6个），不要选常识词；\n"
        "3. policySource 必须尽量给出真实准确的法规/政策文件名称或文号，无法确定时写「结合本文语境归纳」；\n"
        "4. 只输出 JSON，不要 Markdown 代码块。"
    )
    try:
        res = provider.chat(
            [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": doc_text[:6000]},
            ],
            temperature=0.2,
            max_tokens=900,
        )
        raw = (res.content or "").strip()
        if raw.startswith("```"):
            raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.S).strip()
        parsed = json.loads(raw)
    except Exception:
        return summary, terms

    if want_summary and isinstance(parsed.get("abstract"), str) and len(parsed["abstract"].strip()) >= 10:
        first_anchor = (summary.get("abstract") or {}).get("anchor")
        summary = {
            **summary,
            "mode": "llm",
            "abstract": {"text": _clip(parsed["abstract"].strip(), 110), "anchor": first_anchor},
        }

    if want_terms and isinstance(parsed.get("terms"), list) and len(terms) < max_terms:
        added = list(terms)
        for item in parsed["terms"]:
            if len(added) >= max_terms:
                break
            if not isinstance(item, dict):
                continue
            term = str(item.get("term") or "").strip()
            gloss = str(item.get("gloss") or "").strip()
            p = item.get("p")
            level = "L1" if item.get("level") == "L1" else "L2"
            if not term or len(term) < 2 or len(gloss) < 6 or term in existing_terms:
                continue
            anchor = None
            if isinstance(p, int) and 0 <= p < len(blocks):
                anchor = make_anchor(p, blocks[p][1], term)
            if not anchor:
                for idx, (_, txt) in enumerate(blocks):
                    anchor = make_anchor(idx, txt, term)
                    if anchor:
                        break
            if not anchor:
                continue
            existing_terms.add(term)
            policy_source = str(item.get("policySource") or "").strip() or "结合本文语境归纳"
            added.append({
                "id": f"tm{anchor['p']}-{anchor['start']}",
                "term": term,
                "gloss": _clip(gloss, 100),
                "level": level,
                "source": "llm",
                "policySource": _clip(policy_source, 80),
                "anchor": anchor,
            })
        added.sort(key=lambda x: (x["anchor"]["p"], x["anchor"]["start"]))
        terms = added

    return summary, terms


def _llm_explain_term(term: str, context: str) -> tuple[str, str]:
    provider, _ = create_provider()
    if provider is None:
        return "", ""
    try:
        res = provider.chat(
            [
                {
                    "role": "system",
                    "content": (
                        "你是政务公文阅读助手。请结合公文上下文解释用户选中的政策或专业词句，输出严格 JSON："
                        '{"gloss": "权威简洁的释义(30~90字)", "policySource": "对应的最新政策文件、法规条款或发布原文依据（无法确定时写结合本文语境）"}'
                    ),
                },
                {
                    "role": "user",
                    "content": f"选中词句：{term}\n所在上下文：{context[:400]}" if context else f"请解释公文词条：{term}",
                },
            ],
            temperature=0.2,
            max_tokens=260,
        )
        raw = (res.content or "").strip()
        if raw.startswith("```"):
            raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.S).strip()
        parsed = json.loads(raw)
        return _clip(str(parsed.get("gloss") or "").strip(), 140), _clip(str(parsed.get("policySource") or "").strip(), 80)
    except Exception:
        return "", ""


# ---------------- 汇总 ----------------


def build_artifacts(paragraphs: Iterable[Any], doc_id: str = "") -> dict[str, Any]:
    blocks = _norm_blocks(paragraphs)
    if not blocks:
        raise ValueError("文档为空：请提供 paragraphs")

    cfg = load_artifacts_config()
    enabled = cfg["enabled"]
    limits = cfg["limits"]
    mode = cfg["mode"]

    meta = build_meta(blocks) if enabled.get("meta", True) else {}
    outline = build_outline(blocks) if enabled.get("outline", True) else []
    summary = build_summary(blocks) if enabled.get("summary", True) else {"mode": "extractive", "abstract": None, "sections": []}
    keypoints = build_keypoints(blocks) if enabled.get("keypoints", True) else []

    raw_tasks = build_tasks(blocks) if enabled.get("tasks", True) else []
    tasks = raw_tasks[: limits["maxTasks"]]

    timeline = build_timeline(blocks) if enabled.get("timeline", True) else []

    raw_numbers = build_numbers(blocks) if enabled.get("numbers", True) else []
    numbers = raw_numbers[: limits["maxNumbers"]]

    risks = build_risks(blocks, limit=limits["maxRisks"]) if enabled.get("risks", True) else []
    citations = build_citations(blocks, limit=limits["maxCitations"]) if enabled.get("citations", True) else []

    raw_terms = build_terms(blocks) if enabled.get("terms", True) else []
    terms = raw_terms[: limits["maxTermsTotal"]]

    if mode != "rule":
        summary, terms = _llm_enrich_summary_and_terms(
            blocks,
            summary,
            terms,
            max_terms=limits["maxTermsTotal"],
            want_summary=bool(enabled.get("summary", True)),
            want_terms=bool(enabled.get("terms", True)),
        )

    charts = (
        build_charts(blocks, tasks, timeline, numbers, cfg["chartTypes"], mode=mode)
        if enabled.get("charts", True)
        else []
    )

    chars = sum(len(t) for _, t in blocks)
    return {
        "docId": doc_id,
        "config": cfg,
        "stats": {
            "paragraphs": len(blocks),
            "chars": chars,
            "outline": len(outline),
            "keypoints": len(keypoints),
            "tasks": len(tasks),
            "timeline": len(timeline),
            "numbers": len(numbers),
            "charts": len(charts),
            "risks": len(risks),
            "citations": len(citations),
            "terms": len(terms),
            "l1": sum(1 for x in terms if x["level"] == "L1"),
            "l2": sum(1 for x in terms if x["level"] == "L2"),
        },
        "meta": meta,
        "outline": outline,
        "summary": summary,
        "keypoints": keypoints,
        "tasks": tasks,
        "timeline": timeline,
        "numbers": numbers,
        "charts": charts,
        "risks": risks,
        "citations": citations,
        "terms": terms,
    }


# ---------------- 检索 ----------------


def search_document(
    paragraphs: Iterable[Any],
    q: str,
    scope: str = "doc",
    section: int | None = None,
    limit: int = 40,
) -> dict[str, Any]:
    """文内检索。scope=kb 时明确返回空并说明原因，不假装搜过。"""
    query = (q or "").strip()
    blocks = _norm_blocks(paragraphs)
    if scope == "kb":
        return {"hits": [], "total": 0, "note": "知识库尚未接入，当前只检索本文。"}
    if not query:
        return {"hits": [], "total": 0, "note": "请输入要查找的内容。"}

    lo, hi = 0, len(blocks)
    if scope == "section" and section is not None and 0 <= section < len(blocks):
        # 向上找最近的 h2，向下找到下一个 h2
        lo = section
        while lo > 0 and blocks[lo][0] != "h2":
            lo -= 1
        hi = lo + 1
        while hi < len(blocks) and blocks[hi][0] != "h2":
            hi += 1

    hits: list[dict[str, Any]] = []
    for p in range(lo, hi):
        _, t = blocks[p]
        start = 0
        while True:
            at = t.find(query, start)
            if at < 0:
                break
            before = t[max(0, at - 18) : at]
            after = t[at + len(query) : at + len(query) + 24]
            hits.append({
                "p": p,
                "start": at,
                "len": len(query),
                "quote": query,
                "before": before,
                "after": after,
            })
            start = at + len(query)
            if len(hits) >= limit:
                break
        if len(hits) >= limit:
            break
    return {"hits": hits, "total": len(hits), "note": ""}


def explain_term(paragraphs: Iterable[Any], term: str, context: str = "") -> dict[str, Any]:
    """划词解释：文内定义 > 词典 > 未收录。

    演示阶段不编释义：查不到就说查不到，并给出相近词。
    编一个似是而非的解释，会被业务方当成权威口径引用 —— 这是最坏的一种错。
    """
    word = (term or "").strip().strip("「」\"'“”")
    blocks = _norm_blocks(paragraphs)
    if not word:
        return {"ok": False, "term": word, "gloss": "", "source": "none", "note": "未选中文字。"}

    # 1) 文内定义
    for p, (_, t) in enumerate(blocks):
        for m in DEFINE_RE.finditer(t):
            if m.group(1).strip() == word:
                return {
                    "ok": True, "term": word, "gloss": m.group(2).strip().rstrip("。"),
                    "source": "defined", "policySource": f"本文第 {p + 1} 段明确界定",
                    "note": "本文对该词有明确定义。",
                }

    # 2) 政策词典。划选常常是一整句，所以按「词条出现在选中文字里」也认，
    #    但必须取最长匹配 —— 否则「集中式饮用水水源地」会先被「饮用水」这类短词抢走。
    folded = [(name, gloss, level, policy_src) for name, gloss, level, policy_src in GLOSSARY if name in word or word in name]
    if folded:
        folded.sort(key=lambda x: -len(x[0]))
        name, gloss, level, policy_src = folded[0]
        return {
            "ok": True, "term": name, "gloss": gloss, "source": "glossary",
            "policySource": policy_src,
            "level": level, "note": "政策词典释义。",
        }

    # 3) 已配置大模型时，结合上下文做语境释义并附政策来源
    llm_gloss, llm_src = _llm_explain_term(word, context)
    if llm_gloss:
        return {
            "ok": True, "term": word, "gloss": llm_gloss,
            "source": "llm", "level": "L2",
            "policySource": llm_src or "结合本文语境归纳",
            "note": "结合当前公文语境生成释义。",
        }

    # 4) 未收录：给相近词，不猜
    near = [name for name, _, _, _ in GLOSSARY if any(ch in name for ch in word)][:3]
    return {
        "ok": False, "term": word, "gloss": "", "source": "none",
        "near": near,
        "note": "词典未收录。配置模型或接入知识库后可查语境释义。" if not near else "词典未收录，可参考相近词条。",
    }


def get_policy_detail(
    term: str,
    policy_source: str = "",
    paragraphs: Iterable[Any] | None = None,
) -> dict[str, Any]:
    """返回注释所对应的政策原文件摘要与核心条款原文。"""
    word = (term or "").strip()
    src = (policy_source or "").strip()
    blocks = _norm_blocks(paragraphs or [])

    # 1) 本文明确界定：直接回查本文对应段落
    if src.startswith("本文第") and blocks:
        m = re.search(r"第\s*(\d+)\s*段", src)
        p_idx = int(m.group(1)) - 1 if m else -1
        if 0 <= p_idx < len(blocks):
            return {
                "ok": True,
                "kind": "internal",
                "term": word,
                "title": f"当前公文 · 第 {p_idx + 1} 段原文界定",
                "docNo": "当前审阅公文",
                "issuer": "发文机关",
                "effectiveDate": "",
                "article": f"第 {p_idx + 1} 段",
                "excerpt": blocks[p_idx][1],
                "p": p_idx,
            }

    # 2) 本地权威政策原文库命中
    for key, doc in POLICY_DOCS.items():
        if key == word or key in word or word in key or (src and doc["title"] in src):
            return {
                "ok": True,
                "kind": "policy",
                "term": word or key,
                **doc,
            }

    # 3) 已配置模型时，实时检索生成政策原文条款摘录
    provider, _ = create_provider()
    if provider is not None and (word or src):
        try:
            res = provider.chat(
                [
                    {
                        "role": "system",
                        "content": (
                            "你是政务法规检索助手。请根据提供的政策词条与来源线索，输出其所依据的真实公开政策文件信息与核心条款原文摘录，严格输出 JSON：\n"
                            '{"title": "文件或法律全称", "docNo": "发文字号或施行版本", "issuer": "发布机关", "effectiveDate": "施行或印发日期", "article": "相关条款或章节", "excerpt": "核心条款原文或权威要点摘录(80~180字)"}'
                        ),
                    },
                    {
                        "role": "user",
                        "content": f"词条：{word}\n来源线索：{src}",
                    },
                ],
                temperature=0.1,
                max_tokens=450,
            )
            raw = (res.content or "").strip()
            if raw.startswith("```"):
                raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.S).strip()
            parsed = json.loads(raw)
            if isinstance(parsed, dict) and parsed.get("excerpt"):
                return {
                    "ok": True,
                    "kind": "policy",
                    "term": word,
                    "title": str(parsed.get("title") or src or word),
                    "docNo": str(parsed.get("docNo") or "公开政策文件"),
                    "issuer": str(parsed.get("issuer") or "相关部门"),
                    "effectiveDate": str(parsed.get("effectiveDate") or ""),
                    "article": str(parsed.get("article") or "相关条款"),
                    "excerpt": str(parsed.get("excerpt") or ""),
                }
        except Exception:
            pass

    return {
        "ok": True,
        "kind": "hint",
        "term": word,
        "title": src or f"关于「{word}」的政策依据",
        "docNo": "暂无本地原文全文",
        "issuer": "待接入外部法规库",
        "effectiveDate": "",
        "article": "",
        "excerpt": f"当前标注来源为「{src or '语境归纳'}」。本地暂未缓存该文件的完整正文，可接入单位法规知识库或联网检索核对全文。",
    }
