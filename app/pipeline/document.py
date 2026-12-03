"""版式文档模型：文种判定 + 要素抽取 + 段落打标。

这里刻意做成**确定性规则**（不调模型），原因有三：
1. 前端日志里那句「要素抽取 6 项数据 / 3 项时限」必须是真的，而不是模型顺口编的数字；
2. 模型只负责「怎么演」，不该负责「文里有什么」—— 事实归规则，表达归模型；
3. 没有密钥时整条链路仍然可用，演示不会因为没配 Key 就瘫掉。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

DATA_RE = re.compile(
    # 只认带明确量纲的数字：「3 个月」是时限不是数据，「5 项工作」也不是。
    # 之前把 个/项/人/台/套 也算进来，导致背景段的「为期 3 个月」被数字滚动抓走。
    r"\d+(?:\.\d+)?\s*(?:万公里|公里|万元|亿元|万人次|平方米|%|％|处|家|户)"
)
DEADLINE_RES = (
    re.compile(r"\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日\s*前?"),
    re.compile(r"每(?:周|月|季)[一二三四五六日天]?\s*\d{0,2}\s*[:：]?\s*\d{0,2}\s*前"),
    re.compile(r"为期\s*\d+\s*个?月"),
    re.compile(r"\d{1,2}\s*月\s*\d{1,2}\s*日\s*前"),
)
ORG_RE = re.compile(r"(?:各[\u4e00-\u9fa5]{1,4}(?:政府|区|县|市))|(?:市[\u4e00-\u9fa5]{2,10}(?:局|委|办|中心|委员会))|(?:[\u4e00-\u9fa5]{2,12}(?:管理中心|人民政府|委员会))")
RISK_WORDS = ("严禁", "禁止", "不得", "追责", "问责", "处罚", "隐患", "瞒报", "漏报", "事故", "违规", "一经发现")
GOAL_WORDS = ("总体目标", "工作目标", "必须达到", "确保", "总体要求")
TASK_WORDS = ("重点任务", "建立", "开展", "落实", "推进", "排查")
SIGN_HINTS = ("sign", "date")

DOC_TYPES = (
    ("通知", re.compile(r"通知")),
    ("请示", re.compile(r"请示")),
    ("报告", re.compile(r"报告")),
    ("方案", re.compile(r"方案|实施意见")),
    ("会议纪要", re.compile(r"纪要")),
    ("函", re.compile(r"复函|函$")),
)


@dataclass
class Paragraph:
    index: int
    kind: str
    text: str
    labels: list[str] = field(default_factory=list)


@dataclass
class Entity:
    type: str  # 数据 / 时限 / 主体 / 风险
    text: str
    paragraph: int


@dataclass
class TextObject:
    """OFD 版式层里的一个文本对象，C 端挂特效要的就是它的 id。

    `para` 用 0 基下标对应 paragraphs；C 端若暂时给不出段落归属，可以不传，
    后端会在全部文本对象里按文本匹配（要求 target 在文档中唯一）。
    """

    id: str
    text: str
    page: int = 1
    para: int | None = None

    def to_public(self) -> dict:
        return {"id": self.id, "text": self.text, "page": self.page, "para": self.para}


def _find_ignoring_space(haystack: str, needle: str) -> tuple[int, int] | None:
    """忽略空白做子串查找，返回原文里的 [start, end)，供跨文本对象定位。"""
    compact = re.sub(r"\s+", "", needle)
    if not compact:
        return None
    pos = re.sub(r"\s+", "", haystack).find(compact)
    if pos < 0:
        return None
    start = end = -1
    seen = 0
    for i, ch in enumerate(haystack):
        if ch.isspace():
            continue
        if seen == pos:
            start = i
        if seen == pos + len(compact) - 1:
            end = i + 1
            break
        seen += 1
    return (start, end) if start >= 0 and end > start else None


@dataclass
class DocModel:
    doc_id: str
    doc_type: str
    paragraphs: list[Paragraph]
    entities: list[Entity]
    text_objects: list[TextObject] = field(default_factory=list)

    # ---- 派生视图 ----

    def text_ids_for(self, paragraph: int, target: str) -> list[str]:
        """把「段落里的目标片段」换算成 OFD 文本对象 id 列表。

        优先精确匹配单个对象；匹配不到再把该段的对象按序拼接做跨对象定位
        —— OFD 里一句话常被切成多个 TextObject，只给单对象 id 会漏掉半句特效。
        """
        if not target or not self.text_objects:
            return []
        scope = [o for o in self.text_objects if o.para == paragraph]
        if not scope:
            scope = [o for o in self.text_objects if o.para is None]
        if not scope:
            return []
        for obj in scope:
            if obj.text == target:
                return [obj.id]
        joined = "".join(o.text for o in scope)
        span = (joined.find(target), joined.find(target) + len(target))
        if span[0] < 0:
            found = _find_ignoring_space(joined, target)
            if found is None:
                return []
            span = found
        start, end = span
        ids: list[str] = []
        cursor = 0
        for obj in scope:
            nxt = cursor + len(obj.text)
            if cursor < end and nxt > start:
                ids.append(obj.id)
            cursor = nxt
        return ids
    def text_of(self, index: int) -> str:
        if 0 <= index < len(self.paragraphs):
            return self.paragraphs[index].text
        return ""

    def labels_of(self, index: int) -> list[str]:
        if 0 <= index < len(self.paragraphs):
            return self.paragraphs[index].labels
        return []

    def first_index(self, kinds: tuple[str, ...]) -> int | None:
        for p in self.paragraphs:
            if p.kind in kinds:
                return p.index
        return None

    def last_index(self, kinds: tuple[str, ...]) -> int | None:
        for p in reversed(self.paragraphs):
            if p.kind in kinds:
                return p.index
        return None

    def indices_with_label(self, label: str) -> list[int]:
        return [p.index for p in self.paragraphs if label in p.labels]

    def counts(self) -> dict:
        counter = {"数据": 0, "时限": 0, "主体": 0, "风险": 0}
        for entity in self.entities:
            counter[entity.type] = counter.get(entity.type, 0) + 1
        return counter

    def summary(self) -> dict:
        return {
            "paragraphs": len(self.paragraphs),
            **self.counts(),
        }

    def to_public(self) -> dict:
        return {
            "docId": self.doc_id,
            "docType": self.doc_type,
            "paragraphs": [
                {"index": p.index, "kind": p.kind, "text": p.text, "labels": p.labels} for p in self.paragraphs
            ],
            "entities": [{"type": e.type, "text": e.text, "paragraph": e.paragraph} for e in self.entities],
            "textObjects": [o.to_public() for o in self.text_objects],
            "counts": self.summary(),
        }


def _labels_for(kind: str, text: str) -> list[str]:
    labels: list[str] = []
    if kind in SIGN_HINTS:
        labels.append("落款")
    if DATA_RE.search(text):
        labels.append("关键数据")
    if any(r.search(text) for r in DEADLINE_RES):
        labels.append("时间节点")
    if ORG_RE.search(text):
        labels.append("责任主体")
    if any(w in text for w in RISK_WORDS):
        labels.append("风险")
    if any(w in text for w in GOAL_WORDS):
        labels.append("目标")
    if any(w in text for w in TASK_WORDS):
        labels.append("任务")
    return labels


def _entities_for(index: int, text: str) -> list[Entity]:
    found: list[Entity] = []
    for match in DATA_RE.finditer(text):
        found.append(Entity("数据", match.group(0).strip(), index))
    for pattern in DEADLINE_RES:
        for match in pattern.finditer(text):
            found.append(Entity("时限", match.group(0).strip(), index))
    for match in ORG_RE.finditer(text):
        found.append(Entity("主体", match.group(0).strip(), index))
    for word in RISK_WORDS:
        if word in text:
            found.append(Entity("风险", word, index))
    return found


def guess_doc_type(title: str) -> str:
    for name, pattern in DOC_TYPES:
        if pattern.search(title):
            return name
    return "通用文书"


def build_document(
    paragraphs: list[dict] | None,
    raw_text: str = "",
    doc_id: str = "doc-001",
    declared_type: str = "",
    text_objects: list[dict] | None = None,
) -> DocModel:
    """把前端传来的段落数组（或纯文本）整理成 DocModel。

    paragraphs 每项形如 {"k": "title"|"body"|"h2"|"item"|"sign"|"date"|..., "t": "..."}。
    只认 k 与 t 两个字段，多传的字段忽略 —— 契约尽量窄，接 OFD 解析器时替换成本最低。
    """
    items: list[tuple[str, str]] = []
    if paragraphs:
        for raw in paragraphs:
            if not isinstance(raw, dict):
                continue
            kind = str(raw.get("k") or raw.get("kind") or "body").strip() or "body"
            text = str(raw.get("t") or raw.get("text") or "").strip()
            if text:
                items.append((kind, text))
    if not items and raw_text.strip():
        for line in raw_text.splitlines():
            text = line.strip()
            if text:
                items.append(("body", text))
    if not items:
        raise ValueError("文档为空：请提供 paragraphs 或 text")

    built = [
        Paragraph(index=i, kind=kind, text=text, labels=_labels_for(kind, text))
        for i, (kind, text) in enumerate(items)
    ]
    doc_type = declared_type.strip() or guess_doc_type(
        next((p.text for p in built if p.kind == "title"), built[0].text)
    )
    entities: list[Entity] = []
    for paragraph in built:
        entities.extend(_entities_for(paragraph.index, paragraph.text))

    objects: list[TextObject] = []
    for i, raw in enumerate(text_objects or []):
        if not isinstance(raw, dict):
            continue
        text = str(raw.get("text") or raw.get("t") or "").strip()
        if not text:
            continue
        try:
            page = int(raw.get("page", 1))
        except (TypeError, ValueError):
            page = 1
        para_raw = raw.get("para", raw.get("paragraph"))
        try:
            para = int(para_raw) if para_raw is not None else None
        except (TypeError, ValueError):
            para = None
        objects.append(TextObject(id=str(raw.get("id") or f"t{i + 1}"), text=text, page=page, para=para))

    return DocModel(
        doc_id=doc_id, doc_type=doc_type, paragraphs=built,
        entities=entities, text_objects=objects,
    )
