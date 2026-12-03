"""剧本守护层：模型说的话，必须先过这一关才能上台。

模型（包括最强的模型）在「给文档配特效」这件事上会稳定地犯几类错：
- 编造不存在的 skill id；
- 给一个正文里根本没有的 target（凭空写一句「加强组织领导」）；
- **落点全对、段号全错**：把 p 写成幕的序号（0,1,2…）而不是原文段落号。
  这一类比第一眼看上去更常见（六段流水线实测 12/12 中招），而且旧逻辑会把
  一串本来正确的落点全判成「不存在」再清空——演出看着完整，其实一句都没落在该落的字上。
  处理方式是**可验证的纠正**：落点在全文里逐字找得到，就把幕挪到它真正所在的那一段；
- 强度 / 时长给到荒谬值（5000ms、强度 9），播放器不是抖出纸面就是拖成 PPT；
- 同一段落把同一处文字重复登记两遍，白占一幕；
- 幕数忽多忽少，总时长失控。

这些都不该靠「在提示词里求它别这样」解决。这里做的是**硬校验 + 可追溯修补**：
每条被改动的记录都写进 `fixes`，前端能看到「AI 原稿 → 最终上台」的差异，
既不掩盖模型的问题，也不让一次幻觉毁掉整场演出。

注意这里**不改模型选的技能**：选哪个特效是内容判断（这段文字在文中起什么作用），
只有「客户端画不出来」这一种情况才允许沿退化链换掉它。
早先按「同一技能全篇最多 3 次」「相邻两幕不许同技能」去轮换，是把内容判断
换成了配额分配——同类的段落本该同一种演法，被强行换开反而看不出层级。

"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from ..skills.registry import SKILL_MAP, extract_target
from ..pipeline.document import DocModel

if TYPE_CHECKING:
    from .capabilities import Negotiation

# 幕数与总时长按文档体量动态决定：短文档少幕且短，长文档多幕且长。
# 不再固定 8 幕 / 22 秒 —— 那会让 5 段短文和 17 段长文演出一模一样，看着像写死的。
# 上限从 14 抬到 22：实测一份 10 章 49 段的通知，模型给了 16~22 幕（一章一幕 + 关键点），
# 被 14 的硬顶裁掉两幕后，中间三章整章没演 —— 观众以为文件里没写那部分。
ABSOLUTE_MAX_SCENES = 22
ABSOLUTE_MAX_TOTAL_MS = 42_000
MS_PER_SCENE = 1_700          # 每幕基准时长，总时长下限 = 幕数 × 此值
MAX_TAG_LEN = 8

# 动静最大的五个手法：闪、抖、故障、色散、翻转。它们不是不能用，是不能铺满——
# 全篇都在闪，读者只会记得"一直在闪"，记不住任何一句。
HEAVY_SKILLS = ("blink", "shake", "glitch", "chroma", "rotate3d")

# 真正「签发盖章」的两个手法：stamp（印章落定）、gong（公章钤印）。
# seal4 是小「阅」章，语义只是「看过、认了」，注册表里明写了「不要在签发/生效处用它」——
# 但客户端画不出粒子层时，它是唯一还读得出「一方印落下了」的手法，所以留作收尾退化位。
# 判定「末幕盖过了没」必须带上它，否则会给一份已经盖过印的文件再补一枚，纸上出现两枚章。
SEAL_SKILLS = ("stamp", "gong")
SEAL_FALLBACK = "seal4"


def scene_bounds(doc: DocModel) -> tuple[int, int]:
    """按正文段落数与章节数给出 (最少幕数, 最多幕数)。

    章节数比段落数更能说明「该演几幕」：一个「一、二、三」级标题就是一节，
    每一节都该有幕落在它身上。所以章节多时上限随章节走（章数 + 6，留出拆幕余量），
    下限也随之抬到章节数——否则模型按 8 幕交卷，剩下的章只能靠规则幕兜。
    """
    n = len(doc.paragraphs)
    if n <= 5:
        lo, hi = 3, 6
    elif n <= 9:
        lo, hi = 4, 8
    elif n <= 14:
        lo, hi = 6, 11
    else:
        lo, hi = 8, ABSOLUTE_MAX_SCENES
    chapters = sum(
        1 for p in doc.paragraphs
        # 测试里会用轻量 dict 冒充段落，这里两种形状都认，别让校验脚本被类型绊倒
        if (getattr(p, "kind", "") or (p.get("kind", "") if isinstance(p, dict) else "")) == "h2"
    )
    if chapters >= 4:
        hi = min(ABSOLUTE_MAX_SCENES, max(hi, chapters + 6))
        lo = min(hi, max(lo, min(chapters, hi)))
    return lo, hi


def suggested_scenes(doc: DocModel) -> int:
    """按要素密度给出建议幕数：密集文档应演得更饱满，而非卡在最低线。

    4 数据 / 9 时限 / 7 主体 / 10 风险 = 30 要素 → 建议 12 幕；
    短文 3~4 要素 → 建议 4 幕。用于规则补幕的目标，不强制模型必须达到。
    """
    counts = doc.summary() if hasattr(doc, "summary") else {}
    elements = sum(int(counts.get(k, 0) or 0) for k in ("数据", "时限", "主体", "风险"))
    lo, hi = scene_bounds(doc)
    return max(lo, min(hi, 3 + elements // 3))


def _norm(text: str) -> str:
    """比较用的归一化：抹掉空白与全角差异，避免「1.2 万公里」和「1.2万公里」被判不存在。"""
    return re.sub(r"\s+", "", (text or "")).replace("％", "%").replace("：", ":")


@dataclass
class Fix:
    sceneIndex: int
    kind: str
    detail: str

    def to_public(self) -> dict:
        return {"sceneIndex": self.sceneIndex, "kind": self.kind, "detail": self.detail}


@dataclass
class Guarded:
    scenes: list[dict]
    fixes: list[Fix] = field(default_factory=list)
    rejected: list[dict] = field(default_factory=list)

    @property
    def total_ms(self) -> int:
        return sum(int(s.get("dur", 0)) + int(s.get("hold", 0)) for s in self.scenes)


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _coerce_int(value, default: int) -> int:
    try:
        return int(round(float(value)))
    except (TypeError, ValueError):
        return default


def _coerce_float(value, default: float) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _make_scene(doc: DocModel, p: int, skill_id: str, tag: str, target: str | None,
                text: str, why: str, source: str = "guard") -> dict:
    """按技能声明的默认量级造一幕（用于「模型漏了首/末幕」时补齐骨架）。"""
    skill = SKILL_MAP[skill_id]
    return {
        "id": "",
        "p": p,
        "tag": tag,
        "skill": skill_id,
        "target": target or None,
        "text": text,
        "why": why,
        "intensity": 1.0,
        "dur": skill.dur[0] if skill.dur[0] > 1000 else skill.dur[0] + 200,
        "hold": min(skill.hold[1], 600),
        "_priority": skill.priority,
        "_source": source,
    }


def _recast(scene: dict, skill_id: str) -> None:
    """把一幕换成另一种手法，参数一并夹到新技能的区间里（否则时长会越界）。"""
    skill = SKILL_MAP[skill_id]
    scene["skill"] = skill_id
    scene["_priority"] = skill.priority
    scene["intensity"] = max(skill.intensity[0], min(skill.intensity[1], scene.get("intensity", 1.0)))
    scene["dur"] = max(skill.dur[0], min(skill.dur[1], scene.get("dur", skill.dur[0])))
    scene["hold"] = max(skill.hold[0], min(skill.hold[1], scene.get("hold", skill.hold[0])))


def _paragraphs(doc: DocModel):
    """统一取 (下标, 类型, 文本)：校验脚本会用 dict 冒充段落，两种形状都要认。"""
    for i, p in enumerate(getattr(doc, "paragraphs", [])):
        if isinstance(p, dict):
            yield i, str(p.get("kind") or ""), str(p.get("text") or "")
        else:
            yield i, str(getattr(p, "kind", "") or ""), str(getattr(p, "text", "") or "")


# 红头 / 文号段不接落点：印章盖在版头上、数据落在发文字号上，都是错位。
_NO_TARGET_KINDS = ("redhead", "docno")


def _realign_target(doc: DocModel, target: str, claimed: int) -> int | None:
    """落点逐字在全文里存在、却不在它自称的那一段时，找出它真正所在的那一段。

    只在**全文搜得到**时给答案；搜不到返回 None，交给调用方清空或按段首句补。
    多处出现时取离原段号最近的：模型的段号虽然整体错位，但大致的先后顺序还对得上。
    """
    want = _norm(target)
    kinds = {i: kind for i, kind, _ in _paragraphs(doc)}
    hits = [i for i, _, text in _paragraphs(doc) if want in _norm(text)]
    if not hits:
        return None
    usable = [i for i in hits if kinds.get(i) not in _NO_TARGET_KINDS] or hits
    return min(usable, key=lambda i: abs(i - claimed))


def enforce_open_close(scenes: list[dict], doc: DocModel, fixes: list[Fix],
                        negotiation: "Negotiation | None" = None) -> list[dict]:
    """把「首幕标题揭示、末幕落款盖章」变成上台前的硬约定。

    只在**模型编排**这条路上调用（规则导演本来就按这个骨架排）：
    提示词里写了这条约定，但模型分批提交时经常先给一条「红头/文号」的轻入场，
    排序后就顶到第一位（实测三次调用都这样）。这是整场演出的骨架，不该靠模型每次记得。
    注意它只「补缺失 / 改首末」这两件事，不动中间幕，也不替模型做内容判断。
    """
    if not scenes:
        return scenes

    def ok_skill(skill_id: str) -> str:
        """按客户端能力协商过的技能来补幕：给个 C 端画不出来的 stamp 等于没补。

        stamp 依赖 particleLayer，能力受限时它的退化链会落到 reveal（标题揭示）——
        拿它去收尾很怪。所以优先退到 seal4（纯 opacity/scale/rotate，任何客户端都画得出），
        再不行才走通用退化链。
        """
        if negotiation is None or skill_id in negotiation.allowed:
            return skill_id
        if skill_id == "stamp" and "seal4" in negotiation.allowed:
            return "seal4"
        return negotiation.resolve(skill_id)

    paras = list(_paragraphs(doc))
    kinds = {i: kind for i, kind, _ in paras}
    # 红头 / 文号不单独成幕：提示词里写了，模型还是会给（它把「发文机关」当成一个信息点）。
    # 这是把一整个幕位浪费在抬头上的典型，直接摘掉，把名额还给正文。
    if len(scenes) > 6:
        kept = []
        for i, s in enumerate(scenes):
            if kinds.get(s["p"]) in ("redhead", "docno"):
                fixes.append(Fix(i, "drop-masthead",
                                 f"第 {i + 1} 幕演的是红头/文号（第 {s['p']} 段），不单独成幕，已摘掉"))
                continue
            kept.append(s)
        scenes = kept

    title = next(((i, kind, text) for i, kind, text in paras if kind == "title"), None)
    sign = next(((i, kind, text) for i, kind, text in reversed(paras) if kind in ("sign", "date")), None)
    # 落款是「机关 + 日期」两段连着的一小块，不是一个点：公文里章压在成文日期上（骑年盖月），
    # 模型却常把章点在机关名上。两边都算「盖在这一处」，否则会把同一处签发送成两枚章。
    sign_ps = {i for i, kind, _ in paras if kind in ("sign", "date")}
    title_p = title[0] if title else None
    sign_p = sign[0] if sign else None
    open_skill = ok_skill("reveal")
    close_skill = ok_skill("stamp")

    if title_p is not None:
        idx = next((i for i, s in enumerate(scenes) if s["p"] == title_p), None)
        if idx is None:
            scenes.insert(0, _make_scene(
                doc, title_p, open_skill, "立题",
                extract_target(open_skill, title[2]) or title[2][:20],
                "全文标题", "模型没有演标题；开场必须先立题，否则观众不知道在读什么。"))
            fixes.append(Fix(0, "prepend-title", "模型漏了标题幕，已补一幕标题揭示"))
        else:
            scene = scenes.pop(idx)
            # 只纠正「该立标题却用了轻入场」的情况；模型若刻意选了重手法（pen/marker…），
            # 那是它的内容判断，随它去。
            if scene["skill"] in ("slide", "glow", "blink", "typewriter") and scene["skill"] != open_skill:
                fixes.append(Fix(0, "first-scene-reveal",
                                 f"首幕应是标题揭示，{scene['skill']} → {open_skill}"))
                _recast(scene, open_skill)
            scenes.insert(0, scene)

    if sign_p is not None:
        # 先看有没有「已经盖过的那一枚」：模型常常把落款盖在 sign 段、又把 date 段当新的一处，
        # 无脑补一次就会出现两枚公章。有就把它移到收尾，没有才补。
        existing = next((i for i in range(len(scenes) - 1, -1, -1)
                         if scenes[i]["skill"] in SEAL_SKILLS), None)
        if existing is None:
            # 退化收尾：客户端没有粒子层时只有 seal4 画得出。这时只认「本来就落在落款那几段上」
            # 的那一枚，正文里的批阅章不能被当成落款搬去片尾（那会把一次签发送成一句读后感）。
            existing = next((i for i in range(len(scenes) - 1, -1, -1)
                             if scenes[i]["skill"] == SEAL_FALLBACK and scenes[i]["p"] in sign_ps), None)
        idx = next((i for i in range(len(scenes) - 1, -1, -1) if scenes[i]["p"] == sign_p), None)
        if existing is not None:
            scenes.append(scenes.pop(existing))
        elif idx is None:
            scenes.append(_make_scene(
                doc, sign_p, close_skill, "签发", None,
                (sign[2] if sign else "")[:40] or "落款签发",
                "文件以落款机关与日期生效；收尾不盖章，演出就没有落点。"))
            fixes.append(Fix(len(scenes) - 1, "append-sign", "模型漏了落款，已补一幕公章钤印"))
        else:
            scene = scenes.pop(idx)
            # 已经是公章（stamp/gong）就随它去；已经是退化位 seal4 而这次画得出真章，
            # 就升一档盖真的——这不算改模型的内容判断，是同一件事画得更像。
            if scene["skill"] not in SEAL_SKILLS and scene["skill"] != close_skill:
                fixes.append(Fix(len(scenes), "last-scene-stamp",
                                 f"末幕应是落款盖章，{scene['skill']} → {close_skill}"))
                _recast(scene, close_skill)
            scenes.append(scene)

    # 补幕可能把总数顶过上限：删掉中间优先级最低、且所在段还有别的幕的那几幕，
    # 首末两幕不动（它们就是刚补好的骨架）。
    _lo, hi = scene_bounds(doc)
    while len(scenes) > hi and len(scenes) > 3:
        middle = list(range(1, len(scenes) - 1))
        victim = min(
            middle,
            key=lambda i: (scenes[i]["_priority"],
                           -sum(1 for s in scenes if s["p"] == scenes[i]["p"])),
        )
        dropped = scenes.pop(victim)
        fixes.append(Fix(victim, "trim-after-anchor",
                         f"补齐首末幕后超过 {hi} 幕，删掉第 {victim + 1} 幕（{dropped['skill']}）"))
    return scenes


def guard_scenes(
    raw_scenes: list[dict],
    doc: DocModel,
    *,
    source: str = "llm",
    negotiation: "Negotiation | None" = None,
) -> Guarded:
    """校验 + 修补 + 排序。返回可以直接上台的幕列表。

    `negotiation` 是能力协商结果：这里做最后一道兜底降级，模型/规则导演漏过来的
    不可用技能在这里按退化链换掉。主裁剪发生在生成前（模型目录与规则候选集），
    这里保证「无论哪条路径，上台的每一幕都画得出来」。
    """
    fixes: list[Fix] = []
    rejected: list[dict] = []
    scenes: list[dict] = []

    for raw in raw_scenes:
        if not isinstance(raw, dict):
            rejected.append({"reason": "not-an-object", "raw": str(raw)[:120]})
            continue

        paragraph = _coerce_int(raw.get("p", raw.get("paragraph")), -1)
        if not (0 <= paragraph < len(doc.paragraphs)):
            rejected.append({"reason": "paragraph-out-of-range", "raw": raw})
            continue

        skill_id = str(raw.get("skill") or "").strip()
        skill = SKILL_MAP.get(skill_id)
        if skill is None:
            # 不猜、不映射：编造的技能一律退回，让调用方知道「模型选错了」
            rejected.append({"reason": "unknown-skill", "skill": skill_id, "raw": raw})
            continue

        index = len(scenes)

        # ---- 能力兜底：客户端画不了的技能，沿退化链换成画得出的 ----
        # 必须在 target 校验之前：换技能后落点 regex 也变了，要先定技能再抽 target。
        if negotiation is not None:
            mapped = negotiation.resolve(skill_id)
            if mapped != skill_id:
                fixes.append(
                    Fix(index, "capability-degrade",
                        f"{skill_id} 超出客户端能力，退化为 {mapped}"
                        f"（{next((d['reason'] for d in negotiation.drops if d['skill'] == skill_id), 'degraded')}）")
                )
                skill_id = mapped
                skill = SKILL_MAP[skill_id]

        source_text = doc.text_of(paragraph)

        # ---- target 必须真实存在于该段原文 ----
        target = str(raw.get("target") or "").strip()
        if target and _norm(target) not in _norm(source_text):
            # 落点逐字在全文里存在、只是段号给错了：把这一幕挪到它真正所在的那一段，
            # 而不是把正确的落点扔掉。这不是宽容，是纠正一个**可验证的**笔误——
            # 六段流水线实测 12/12 都栽在这里：perform 把 p 写成幕的序号（0,1,2…），
            # target 却句句都是原文，旧逻辑一路清空，成片 12 幕全无落点。
            landed = _realign_target(doc, target, paragraph)
            if landed is not None and landed != paragraph:
                fixes.append(
                    Fix(index, "paragraph-realign",
                        f"「{target[:16]}」不在第 {paragraph} 段，实际在第 {landed} 段，已把这一幕挪过去")
                )
                paragraph = landed
                source_text = doc.text_of(paragraph)

        if target and _norm(target) not in _norm(source_text):
            replacement = extract_target(skill_id, source_text)
            fixes.append(
                Fix(index, "target-not-in-text", f"「{target[:16]}」不在原文，改为「{replacement or '（清空）'}」")
            )
            target = replacement
        elif not target and skill.needs_target:
            replacement = extract_target(skill_id, source_text)
            if replacement:
                fixes.append(Fix(index, "target-filled", f"模型未给 target，按原文补「{replacement}」"))
            else:
                # 该技能吃不到 target：换一个不需要 target 的克制入场，别硬套
                fallback = "slide" if skill_id != "slide" else "glow"
                fixes.append(Fix(index, "skill-downgraded", f"{skill_id} 需要原文片段但抽不到，降级为 {fallback}"))
                skill_id = fallback
                skill = SKILL_MAP[skill_id]
            target = replacement

        # ---- 参数夹到技能声明的区间 ----
        intensity = _coerce_float(raw.get("intensity"), 1.0)
        # 降帧档位不允许高强度：强度越高重绘越频繁，这里和成本裁剪是同一条预算线。
        intensity_high = min(skill.intensity[1], negotiation.maxIntensity) if negotiation else skill.intensity[1]
        clamped_intensity = round(_clamp(intensity, skill.intensity[0], intensity_high), 2)
        if abs(clamped_intensity - intensity) > 1e-6:
            fixes.append(Fix(index, "clamp-intensity", f"{intensity} → {clamped_intensity}（{skill.id} 允许 {skill.intensity[0]}~{intensity_high}）"))

        dur = _coerce_int(raw.get("dur", raw.get("duration")), 1200)
        clamped_dur = int(_clamp(dur, *skill.dur))
        if clamped_dur != dur:
            fixes.append(Fix(index, "clamp-dur", f"{dur}ms → {clamped_dur}ms（{skill.id} 允许 {skill.dur[0]}~{skill.dur[1]}ms）"))

        hold = _coerce_int(raw.get("hold"), 500)
        clamped_hold = int(_clamp(hold, *skill.hold))
        if clamped_hold != hold:
            fixes.append(Fix(index, "clamp-hold", f"{hold}ms → {clamped_hold}ms（{skill.id} 允许 {skill.hold[0]}~{skill.hold[1]}ms）"))

        tag = str(raw.get("tag") or "").strip() or skill.cat
        if len(tag) > MAX_TAG_LEN:
            tag = tag[:MAX_TAG_LEN]
            fixes.append(Fix(index, "tag-truncated", f"标签超长，截为「{tag}」"))

        caption = str(raw.get("text") or "").strip() or source_text
        why = str(raw.get("why") or raw.get("reason") or "").strip()

        scenes.append(
            {
                "id": f"s{index + 1}",
                "p": paragraph,
                "tag": tag,
                "skill": skill_id,
                "target": target or None,
                "text": caption,
                "why": why or _auto_reason(skill_id, doc, paragraph),
                "intensity": clamped_intensity,
                "dur": clamped_dur,
                "hold": clamped_hold,
                "_priority": skill.priority,
                "_source": source,
            }
        )

    # ---- 同一段 + 同一技能 + 同一落点只留一次（保留强度更大的）----
    # 键必须带上 target：同一段里两个不同的重点（比如两个不同日期）用同一种手法，
    # 是内容需要的两次演出，不是重复；只合并「同一处文字演两遍」这种真正的冗余。
    seen: dict[tuple[int, str, str], int] = {}
    deduped: list[dict] = []
    for scene in scenes:
        key = (scene["p"], scene["skill"], scene["target"] or "")
        if key in seen:
            kept = deduped[seen[key]]
            if scene["intensity"] > kept["intensity"]:
                deduped[seen[key]] = scene
            fixes.append(
                Fix(len(deduped), "duplicate-scene",
                    f"第 {scene['p']} 段的「{(scene['target'] or '整段')[:12]}」重复登记 {scene['skill']}，已合并")
            )
            continue
        seen[key] = len(deduped)
        deduped.append(scene)
    scenes = deduped

    min_scenes, max_scenes = scene_bounds(doc)

    # ---- 重手法配额 ----
    # 模型是按批做决定的，它记不住「前面已经闪了三次」：实测一份 10 章通知里
    # blink / shake / glitch / rotate3d 一共上了 8 幕，观众只觉得吵，重点全被稀释。
    # 这里给一个硬上限，超出部分按优先级从低到高降为最克制的 slide，并逐条记账；
    # 这不是替模型做内容判断，是把「总量」这件它算不了的事兜住。
    heavy_cap = 4 if max_scenes >= 18 else 3
    heavy = [s for s in scenes if s["skill"] in HEAVY_SKILLS]
    # 规则导演的幕是确定性排出来的，本来就克制；对它按优先级降级会把「风险→glitch」
    # 变成「风险→slide」，语义反而丢了。配额只约束模型批次（它记不住自己用了几次）。
    if source != "rule" and len(heavy) > heavy_cap:
        light = SKILL_MAP["slide"]

        def keep_score(s: dict) -> tuple[int, int]:
            """先砍「非风险」的重手法：红线/追责那几幕用重手法是有理由的，
            拿它们开刀等于把警示换成一句轻飘的上浮。"""
            risk = bool(re.search(r"风险|红线|警示|追责|问责|禁止|严禁|瞒报", str(s.get("tag") or "")))
            return (1 if risk else 0, s["_priority"])

        for s in sorted(heavy, key=keep_score)[: len(heavy) - heavy_cap]:
            old = s["skill"]
            s["skill"] = light.id
            s["_priority"] = light.priority
            s["dur"] = min(s["dur"], light.dur[1])
            s["hold"] = min(s["hold"], light.hold[1])
            fixes.append(
                Fix(scenes.index(s), "heavy-quota",
                    f"重手法已满 {heavy_cap} 幕，第 {scenes.index(s) + 1} 幕 {old} → slide（同一处内容仍演，只是不再抢注意力）")
            )

    # ---- 按段落顺序稳定排序 ----
    # 批量提交之后模型还会补漏（第二轮 add_scenes），补出来的幕落在数组末尾，
    # 播放顺序就变成「演到第 47 段签完字，又倒回第 9 段」——实测里真的出现过。
    # 同段落内的先后保持模型给的顺序（一段拆几幕时那是叙事顺序）。
    if scenes:
        ordered = sorted(scenes, key=lambda s: s["p"])
        if any(a is not b for a, b in zip(scenes, ordered)):
            fixes.append(Fix(0, "reorder-by-paragraph", "补漏批次的幕落在了数组末尾，已按段落顺序重排播放顺序"))
        scenes = ordered

    # ---- 首末幕的硬约定由调用方（模型编排路径）补：见 enforce_open_close ----

    # ---- 幕数上下限（按文档体量）----
    if len(scenes) > max_scenes:
        head, tail = scenes[0], scenes[-1]
        budget = max_scenes - 2
        middle = scenes[1:-1]
        # 裁幕分两轮，顺序不能反：
        # 第一轮「每段先留一幕」——段落覆盖是阅读连续性，砍掉整段比少演一个重点更伤；
        # 只按技能优先级砍时，实测会把「五、职责分工」这种标题幕全砍掉，剩下七八个数据幕，
        # 观众看完以为这份文件只有数字。
        # 第二轮再用剩余名额补同段的第二幕（长段落确实可能有两处重点）。
        kept: list[dict] = []
        covered: set[int] = set()
        for s in sorted(middle, key=lambda s: s["_priority"], reverse=True):
            if s["p"] in covered:
                continue
            if len(kept) >= budget:
                break
            kept.append(s)
            covered.add(s["p"])
        if len(kept) < budget:
            chosen = {id(s) for s in kept}
            counts: dict[int, int] = {}
            for s in kept:
                counts[s["p"]] = counts.get(s["p"], 0) + 1
            rest = [s for s in middle if id(s) not in chosen]
            rest.sort(key=lambda s: s["_priority"], reverse=True)
            for s in rest:
                if len(kept) >= budget:
                    break
                if counts.get(s["p"], 0) >= 2:
                    continue
                kept.append(s)
                counts[s["p"]] = counts.get(s["p"], 0) + 1
        order = {id(s): i for i, s in enumerate(scenes)}
        kept.sort(key=lambda s: order[id(s)])
        dropped = len(scenes) - (len(kept) + 2)
        scenes = [head, *kept, tail]
        fixes.append(
            Fix(len(scenes) - 1, "trim-scenes", f"幕数超过 {max_scenes}（本文档上限），先保段落覆盖再裁掉 {dropped} 幕")
        )

    # ---- 总时长校准（下限随幕数走，不再固定 22 秒）----
    scenes = _fit_duration(scenes, doc, fixes, min_scenes)

    for i, scene in enumerate(scenes):
        scene["id"] = f"s{i + 1}"
    return Guarded(scenes=scenes, fixes=fixes, rejected=rejected)


def _fit_duration(scenes: list[dict], doc: DocModel, fixes: list[Fix], min_scenes: int = 3) -> list[dict]:
    if not scenes:
        return scenes
    # 下限 = 幕数 × 每幕基准；3 幕短文 ≈ 6.6s，8 幕长文 ≈ 17.6s，不再一律 22s。
    min_total = len(scenes) * MS_PER_SCENE
    total = sum(s["dur"] + s["hold"] for s in scenes)
    if total < min_total:
        # 第一步：按优先级加权补 hold（停留最不影响动效观感）
        deficit = min_total - total
        weights = [(s, max(1, s["_priority"])) for s in scenes]
        weight_sum = sum(w for _, w in weights)
        for scene, weight in weights:
            skill = SKILL_MAP[scene["skill"]]
            room = skill.hold[1] - scene["hold"]
            if room <= 0:
                continue
            scene["hold"] += max(0, min(room, int(deficit * weight / weight_sum)))

        # 第二步：hold 都顶到上限还不够，就把 dur 往上限推。
        # 不做这一步的话，模型只给 6~8 幕时总时长会一直卡在 15 秒左右，演出显得仓促。
        remaining = min_total - sum(s["dur"] + s["hold"] for s in scenes)
        if remaining > 0:
            for scene in sorted(scenes, key=lambda s: s["_priority"], reverse=True):
                if remaining <= 0:
                    break
                skill = SKILL_MAP[scene["skill"]]
                room = skill.dur[1] - scene["dur"]
                if room <= 0:
                    continue
                add = min(room, remaining)
                scene["dur"] += add
                remaining -= add

        new_total = sum(s["dur"] + s["hold"] for s in scenes)
        fixes.append(
            Fix(len(scenes) - 1, "extend-duration", f"总时长 {total}ms 偏短，补到 {new_total}ms")
        )
        return scenes

    if total <= ABSOLUTE_MAX_TOTAL_MS:
        return scenes

    # 超长：先削 hold，再缩 dur，仍超则按优先级砍中间幕（保首末、保下限幕数）
    for scene in scenes:
        skill = SKILL_MAP[scene["skill"]]
        scene["hold"] = max(skill.hold[0], int(scene["hold"] * 0.6))
    total = sum(s["dur"] + s["hold"] for s in scenes)
    if total > ABSOLUTE_MAX_TOTAL_MS:
        ratio = ABSOLUTE_MAX_TOTAL_MS / total
        for scene in scenes:
            skill = SKILL_MAP[scene["skill"]]
            scene["dur"] = max(skill.dur[0], int(scene["dur"] * ratio))
    while sum(s["dur"] + s["hold"] for s in scenes) > ABSOLUTE_MAX_TOTAL_MS and len(scenes) > min_scenes:
        if len(scenes) <= 3:
            break
        middle = scenes[1:-1]
        victim = min(middle, key=lambda s: s["_priority"])
        scenes.remove(victim)
    for i, scene in enumerate(scenes):
        scene["id"] = f"s{i + 1}"
    fixes.append(Fix(len(scenes) - 1, "shrink-duration", f"总时长超 {ABSOLUTE_MAX_TOTAL_MS}ms，压缩到 {sum(s['dur'] + s['hold'] for s in scenes)}ms"))
    return scenes


def _auto_reason(skill_id: str, doc: DocModel, paragraph: int) -> str:
    labels = doc.labels_of(paragraph)
    skill = SKILL_MAP.get(skill_id)
    if not skill:
        return ""
    basis = "、".join(labels) if labels else "正文语义"
    return f"命中「{basis}」，用{skill.name}（{skill.desc.split('，')[0]}）"
