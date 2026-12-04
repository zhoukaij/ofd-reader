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

import re
from typing import Any, Iterable, Sequence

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

# 术语词典：只收公文里查不到、但不懂就读不下去的词。
# level 是角标密度控制档位：L1 必注（机制/法定概念），L2 建议注（业务专名）。
GLOSSARY: tuple[tuple[str, str, str], ...] = (
    ("集中式饮用水水源地", "为城市或乡镇集中供水、取水量达到规定规模的水源地，须划定保护区并设置标志。", "L1"),
    ("一级保护区", "水源地保护层级中管控最严的一圈，一般禁止新建排污口、养殖场等与供水无关的建设项目。", "L1"),
    ("二级保护区", "一级保护区外围的管控区，限制可能污染水体的开发建设与养殖活动。", "L1"),
    ("一源一档", "以每一处水源地为单元建立的独立档案，归集区划、取水口、污染源、监测与整改记录。", "L1"),
    ("一患一策", "对每一处隐患单独制定整改措施，明确责任人、完成时限与验收标准。", "L1"),
    ("闭环管理", "从发现、交办、整改到销号形成完整链条，每一环都有记录可查、有责任人可追。", "L1"),
    ("销号", "整改完成并经验收确认后，从隐患台账中关闭该条记录。", "L2"),
    ("交办", "由上级或牵头单位把问题正式转交责任单位，限期办理并反馈结果。", "L2"),
    ("面源污染", "农业生产、畜禽养殖、生活污水等分散排放造成的污染，区别于有明确排口的点源。", "L2"),
    ("排污口", "向水体直接或间接排放污染物的口门，须依法设置并取得排污许可。", "L2"),
    ("挂牌督办", "对整改滞后或问题突出的单位，由上级挂牌列管、限期整改并公开进展。", "L2"),
    ("交叉督查", "由市局统一组织、各区县互查的检查方式，避免属地自查自纠走过场。", "L2"),
    ("备用水源", "主水源受污染或断供时启用的替代水源，须保证切换装置有效、管网连通。", "L2"),
    ("溯源", "从超标点位反向追查污染来源与扩散路径，确定责任主体。", "L2"),
    ("取水口", "水源地取水设施的直接进水位置，是保护区划定的核心参照点。", "L2"),
    ("双人办案", "执法过程须两名以上持证人员共同进行，保证程序合法、证据可采。", "L2"),
)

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


def build_numbers(blocks: Sequence[tuple[str, str]]) -> list[dict[str, Any]]:
    """数据卡：每个数据点都绑原文，点一下就跳回那句话。

    取样按「段落等距」而不是从头顺着取：一份公文的关键数字前几段就出现五六个，
    顺序取会把名额全花在第 1 页，后面的整改数据（5 处问题、1200 平方米）一个都进不来。
    先按有数字的段落等距挑 12 个段落，段内优先取百分比 —— 整改率、达标率是整份文件的
    分母，而它们常落在同段的第二、三个位置，会被「每段取一个」挤掉。
    """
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
            row.append({
                "id": f"nb{p}-{anchor['start']}",
                "value": value,
                "unit": unit,
                "raw": m.group(0),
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

    def push(p: int, term: str, gloss: str, level: str, source: str, start: int) -> None:
        if term in used or len(gloss) < 6 or start is None or start < 0:
            return
        used.add(term)
        candidates.append({
            "term": term,
            "gloss": _clip(gloss, 90),
            "level": level,
            "source": source,
            "anchor": {"p": p, "start": start, "len": len(term), "quote": term},
        })

    # 1) 文内显式定义：「本通知所称××，是指……」「××（指……）」
    for p, (_, t) in enumerate(blocks):
        for m in DEFINE_RE.finditer(t):
            term, gloss = m.group(1).strip(), m.group(2).strip().rstrip("。")
            push(p, term, gloss, "L1", "defined", t.find(term))
        for m in PAREN_DEF_RE.finditer(t):
            term, gloss = m.group(1).strip(), m.group(2).strip()
            push(p, term, gloss, "L1", "defined", t.find(term))

    # 2) 词典命中：只取首次出现
    for term, gloss, level in GLOSSARY:
        if term in used:
            continue
        for p, (_, t) in enumerate(blocks):
            at = t.find(term)
            if at < 0:
                continue
            push(p, term, gloss, level, "glossary", at)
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


# ---------------- 汇总 ----------------


def build_artifacts(paragraphs: Iterable[Any], doc_id: str = "") -> dict[str, Any]:
    blocks = _norm_blocks(paragraphs)
    if not blocks:
        raise ValueError("文档为空：请提供 paragraphs")

    outline = build_outline(blocks)
    summary = build_summary(blocks)
    keypoints = build_keypoints(blocks)
    tasks = build_tasks(blocks)
    timeline = build_timeline(blocks)
    numbers = build_numbers(blocks)
    terms = build_terms(blocks)

    chars = sum(len(t) for _, t in blocks)
    return {
        "docId": doc_id,
        "stats": {
            "paragraphs": len(blocks),
            "chars": chars,
            "outline": len(outline),
            "keypoints": len(keypoints),
            "tasks": len(tasks),
            "timeline": len(timeline),
            "numbers": len(numbers),
            "terms": len(terms),
            "l1": sum(1 for x in terms if x["level"] == "L1"),
            "l2": sum(1 for x in terms if x["level"] == "L2"),
        },
        "outline": outline,
        "summary": summary,
        "keypoints": keypoints,
        "tasks": tasks,
        "timeline": timeline,
        "numbers": numbers,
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
    for _, t in blocks:
        for m in DEFINE_RE.finditer(t):
            if m.group(1).strip() == word:
                return {
                    "ok": True, "term": word, "gloss": m.group(2).strip().rstrip("。"),
                    "source": "defined", "note": "本文对该词有明确定义。",
                }

    # 2) 词典。划选常常是一整句，所以按「词条出现在选中文字里」也认，
    #    但必须取最长匹配 —— 否则「集中式饮用水水源地」会先被「饮用水」这类短词抢走。
    folded = [(name, gloss, level) for name, gloss, level in GLOSSARY if name in word or word in name]
    if folded:
        folded.sort(key=lambda x: -len(x[0]))
        name, gloss, level = folded[0]
        return {
            "ok": True, "term": name, "gloss": gloss, "source": "glossary",
            "level": level, "note": "词典释义，非本文原文。",
        }

    # 3) 未收录：给相近词，不猜
    near = [name for name, _, _ in GLOSSARY if any(ch in name for ch in word)][:3]
    return {
        "ok": False, "term": word, "gloss": "", "source": "none",
        "near": near,
        "note": "词典未收录。接入知识库后可查权威释义。" if not near else "词典未收录，可参考相近词条。",
    }
