"""离线规则导演：没有密钥也要能演，而且演得像回事。

它不是「模型不可用时的占位动画」，而是一条**独立可用的编排路径**：
按段落顺序扫描，用技能自带的 cue 正则 + 段落标签给每个技能打分，
选出「这一段最值得强调的那个点」，再按阅读角色调整权重。

这么设计的好处：
- 结果可解释（每一幕的 why 都能追到命中的标签）；
- 模型抽风或超时时，切换过来不会出现「风格断崖」；
- 它产出的 raw scenes 与模型产出**同构**，都要过 guard 层，所以两条路的质量下限一致。
"""
from __future__ import annotations

from ..skills.registry import SKILL_MAP, cue_score, extract_target
from .document import DocModel, Paragraph

ROLE_LABEL_WEIGHTS: dict[str, dict[str, int]] = {
    # 决策者：先看目标与结论，分工细节往后放
    "leader": {"目标": 26, "落款": 0, "任务": -8, "责任主体": -6},
    # 承办人：任务、时限、责任主体是最高频动作依据
    "officer": {"任务": 18, "时间节点": 16, "责任主体": 14, "目标": 6},
    # 公众：只关心风险与「找谁」，弱化内部分工
    "public": {"风险": 22, "责任主体": -4, "任务": -8, "目标": 6},
}

# 每个段落在规则导演里的候选技能（收敛范围，避免出现「正文用故障闪断」这种噪音）
# h2 小节标题不出独立一幕：它只有六七个字，压不住 1.2 秒的特效，接了整份剧本会变碎
CANDIDATES_BY_KIND: dict[str, tuple[str, ...]] = {
    "title": ("reveal",),
    "addr": ("typewriter",),
    "h2": (),
    "item": ("marker", "scan", "glitch", "countup"),
    "body": ("countup", "blink", "glow", "shake", "glitch", "rotate3d", "marker", "spotlight", "slide", "typewriter"),
    "sign": ("stamp",),
    "date": ("stamp",),
}
DEFAULT_CANDIDATES = ("slide", "marker", "countup", "glow", "rotate3d")

# 标签 → 优先技能（先手给分，避免同一段被通用技能抢走）
LABEL_BOOST: dict[str, tuple[str, ...]] = {
    "关键数据": ("countup",),
    "时间节点": ("blink",),
    "责任主体": ("rotate3d",),
    "风险": ("shake", "glitch"),
    "目标": ("glow", "spotlight"),
    "任务": ("marker",),
    "落款": ("stamp",),
}


def _score(skill_id: str, doc: DocModel, paragraph: Paragraph, role: str) -> float:
    skill = SKILL_MAP[skill_id]
    text = paragraph.text
    score = 0.0
    score += cue_score(skill_id, text) * 2.0
    score += 5.0 * len(set(skill.tags) & set(paragraph.labels))
    # 标签直指技能：权重高于「标签与 tags 偶然重合」，否则「职责分工」段里的一个「隐患」
    # 会把整段判成故障闪断，而它真正要强调的是责任主体
    for label in paragraph.labels:
        if skill_id in LABEL_BOOST.get(label, ()):
            score += 6.0
        score += ROLE_LABEL_WEIGHTS.get(role, {}).get(label, 0) / 6.0
    target = extract_target(skill_id, text)
    if skill.needs_target:
        if target:
            score += 3.0
        else:
            score -= 12.0  # 抽不到目标的技能在这段没有落点，必须明显输给能抽到的候选
    if len(text) < 8 and skill.level == "text":
        score -= 3.0  # 太短的段落撑不起整段特效
    return score


def _pick(skill_ids: tuple[str, ...], doc: DocModel, paragraph: Paragraph, role: str) -> str | None:
    best_id, best_score = None, 0.0
    for skill_id in skill_ids:
        value = _score(skill_id, doc, paragraph, role)
        if value > best_score:
            best_id, best_score = skill_id, value
    return best_id


def _beat(doc: DocModel, paragraph: Paragraph, skill_id: str, role: str, tag: str | None = None) -> dict:
    skill = SKILL_MAP[skill_id]
    target = extract_target(skill_id, paragraph.text)
    # 标签要跟技能对得上：标签写「风险」但技能是荧光划线，观众会觉得配错了
    matched_tag = next((t for t in skill.tags if t in paragraph.labels), None)
    return {
        "p": paragraph.index,
        "tag": tag or matched_tag or skill.tags[0] or skill.cat,
        "skill": skill_id,
        "target": target or None,
        "text": _caption_for(doc, paragraph, skill_id, target),
        "why": _why_for(paragraph, skill_id),
        # 只有警示类才抬高强度；标题、正文一律 1.0，避免整篇都在喊
        "intensity": 1.15 if skill_id in ("shake", "glitch") else 1.0,
        "dur": 1300 if skill.level == "char" else 1200,
        "hold": 550,
    }


def _caption_for(doc: DocModel, paragraph: Paragraph, skill_id: str, target: str) -> str:
    """字幕：不复述整段，只把这一幕的看点说出来。"""
    labels = paragraph.labels
    if skill_id in ("reveal", "typewriter"):
        return paragraph.text
    if skill_id == "stamp":
        return f"{paragraph.text} · 签发落定"
    if skill_id == "countup" and target:
        return f"关键数据：{target}"
    if skill_id == "blink" and target:
        return f"硬时限：{target}"
    if skill_id == "glow" and target:
        return f"强制指标：{target}"
    if skill_id == "shake" and target:
        return f"红线：{target}"
    if skill_id == "glitch" and target:
        return f"风险点：{target}"
    if skill_id == "rotate3d" and target:
        return f"责任主体：{target}"
    if skill_id == "spotlight":
        return f"{paragraph.text[:34]}…" if len(paragraph.text) > 34 else paragraph.text
    if labels:
        head = paragraph.text[:30] + ("…" if len(paragraph.text) > 30 else "")
        return f"{labels[0]}：{head}"
    return paragraph.text


def _why_for(paragraph: Paragraph, skill_id: str) -> str:
    skill = SKILL_MAP[skill_id]
    labels = "、".join(paragraph.labels) if paragraph.labels else "正文语义"
    target = extract_target(skill_id, paragraph.text)
    if target:
        return f"命中「{labels}」，取原文「{target}」作为落点，用{skill.name}（{skill.desc}）"
    return f"命中「{labels}」，用{skill.name}建立节奏（{skill.desc}）"


def direct_by_rules(doc: DocModel, role: str = "officer", allowed: set[str] | None = None) -> list[dict]:
    """`allowed` 是能力协商后的可用技能集；规则导演只在这集里选。

    不传时行为与旧版完全一致（全 16 个技能）。
    """
    role = role if role in ROLE_LABEL_WEIGHTS else "officer"

    def can(skill_id: str) -> bool:
        return allowed is None or skill_id in allowed
    scenes: list[dict] = []
    used: set[int] = set()

    # ---- 开场：标题揭示 ----
    title_index = doc.first_index(("title",))
    if title_index is None:
        title_index = 0
    title_para = doc.paragraphs[title_index]
    opening = "reveal" if can("reveal") else "slide"
    scenes.append(_beat(doc, title_para, opening, role, tag="标题"))
    used.add(title_index)

    # ---- 主送对象：逐字打印 ----
    addr_index = doc.first_index(("addr",))
    if addr_index is not None and can("typewriter"):
        scenes.append(_beat(doc, doc.paragraphs[addr_index], "typewriter", role, tag="对象"))
        used.add(addr_index)

    # ---- 正文逐段 ----
    goal_beats: list[dict] = []
    for paragraph in doc.paragraphs:
        if paragraph.index in used or paragraph.kind in ("redhead", "docno", "sign", "date", "title", "addr", "h2"):
            continue
        candidates = tuple(s for s in CANDIDATES_BY_KIND.get(paragraph.kind, DEFAULT_CANDIDATES) if can(s))
        if not candidates:
            continue
        primary = _pick(candidates, doc, paragraph, role)
        if primary is None:
            continue

        beats = [_beat(doc, paragraph, primary, role)]
        # 硬时限与关键数据即使不是主技能也要补一幕：公文里这两类信息最该被点出来
        if "时间节点" in paragraph.labels and primary != "blink" and can("blink") and extract_target("blink", paragraph.text):
            beats.append(_beat(doc, paragraph, "blink", role))
        if "关键数据" in paragraph.labels and primary != "countup" and can("countup") and extract_target("countup", paragraph.text):
            beats.append(_beat(doc, paragraph, "countup", role))

        scenes.extend(beats[:2])  # 一段最多两幕，再多整份剧本就碎了
        if "目标" in paragraph.labels:
            goal_beats.append(beats[0])

    # ---- 角色差异 ----
    if role == "leader" and goal_beats:
        # 决策者：把「总体目标」整段（同段的多幕）提到主送之后，做结论优先
        goal_paragraph = goal_beats[0]["p"]
        block = [s for s in scenes if s["p"] == goal_paragraph]
        for scene in block:
            scenes.remove(scene)
        scenes[2:2] = block
    if role == "officer":
        # 承办人：报送节点是他最高频要查的一条，把该幕标签改成「报送」（不额外加幕，避免碎）
        for scene in scenes:
            if scene["skill"] == "blink" and "报送" in doc.text_of(scene["p"]):
                scene["tag"] = "报送"
                scene["why"] = f"{scene['why']}；承办人视角：报送节点是最高频动作"
                break

    # ---- 收束：落款 + 印章 ----
    sign_index = doc.last_index(("sign",))
    if sign_index is None:
        sign_index = doc.last_index(("date",))
    if sign_index is not None and sign_index not in used:
        closing = "stamp" if can("stamp") else "reveal"
        scenes.append(_beat(doc, doc.paragraphs[sign_index], closing, role, tag="签发"))
        used.add(sign_index)

    # ---- 幕数不够 8 时，用克制的入场把结构补全（不硬凑特效） ----
    if len(scenes) < 8 and can("slide"):
        for paragraph in doc.paragraphs:
            if len(scenes) >= 8:
                break
            if paragraph.index in used or paragraph.kind in ("redhead", "docno", "sign", "date"):
                continue
            if _score("slide", doc, paragraph, role) > -5:
                scenes.append(_beat(doc, paragraph, "slide", role, tag="过渡"))
                used.add(paragraph.index)

    return scenes
