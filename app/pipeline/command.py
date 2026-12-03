"""自然语言微调：把「让第三段闪烁起来」翻译成一次剧本修改。

命令理解放在服务端而不是前端，是因为它要用到**技能别名表**与**文档原文**：
- 别名表（闪烁/闪一下 → blink）随技能库一起演进，不该在前端再抄一份；
- 改一幕需要重算 target 与字幕，原文只有服务端有完整版。

解析失败时不静默吞掉，返回 `matched.reason` 说明「认出了段落但没认出效果」这种半懂状态，
前端可以据此给出**可操作**的提示，而不是一句「没听懂」。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from ..skills.registry import SKILLS, SKILL_MAP, extract_target
from .document import DocModel

CN_NUM = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
          "十一": 11, "十二": 12, "十三": 13, "十四": 14, "十五": 15, "十六": 16, "十七": 17, "十八": 18}

# 效果别名：口语 → 技能 id。命中即认为用户要的是这个效果。
SKILL_ALIASES: dict[str, str] = {
    "揭示": "reveal", "标题出现": "reveal", "开场": "reveal",
    "上浮": "slide", "淡入": "slide", "出现": "slide",
    "旋转": "rotate3d", "立起来": "rotate3d", "翻转": "rotate3d", "转起来": "rotate3d",
    "闪烁": "blink", "闪一下": "blink", "闪": "blink", "闪动": "blink",
    "荧光": "glow", "呼吸": "glow", "发光": "glow", "亮起来": "glow",
    "打字": "typewriter", "逐字": "typewriter", "打印": "typewriter",
    "扫描": "scan", "扫过": "scan", "光束": "scan",
    "划线": "marker", "荧光笔": "marker", "标注": "marker", "高亮": "marker",
    "数字": "countup", "滚动": "countup", "数数": "countup",
    "乱码": "decode", "解译": "decode", "破解": "decode",
    "印章": "stamp", "盖章": "stamp", "落款": "stamp",
    "波浪": "wave", "起伏": "wave",
    "故障": "glitch", "闪断": "glitch", "失真": "glitch",
    "震动": "shake", "抖": "shake", "告警": "shake",
    "聚光": "spotlight", "聚焦": "spotlight", "只留": "spotlight",
    "色散": "chroma", "重影": "chroma", "赛博": "chroma",
}

BUMP_UP = re.compile(r"更炫|炫酷|炸裂|强烈|夸张|加点料|用力|猛一点")
BUMP_DOWN = re.compile(r"克制|低调|收敛|简单点|素一点|不要太|安静")
REMOVE = re.compile(r"删掉|去掉|删除|取消")
REORCHESTRATE = re.compile(r"重新编排|重排|再来一遍|重新表演|重做")
EXPORT = re.compile(r"导出|生成xml|下载")


@dataclass
class CommandResult:
    intent: str  # set-skill / remove / bump / reorchestrate / export / unknown
    scenes: list[dict] = field(default_factory=list)
    paragraph: int | None = None
    skill: str | None = None
    factor: float = 1.0
    message: str = ""
    reason: str = ""

    def to_public(self) -> dict:
        return {
            "intent": self.intent,
            "scenes": self.scenes,
            "matched": {"paragraph": self.paragraph, "skill": self.skill, "factor": self.factor},
            "message": self.message,
            "reason": self.reason,
        }


def _match_paragraph(text: str, doc: DocModel) -> int | None:
    # 「第三段」「第 3 段」「段落 3」
    match = re.search(r"第\s*([一二三四五六七八九十\d]+)\s*(?:段|句|块|条)", text)
    if match:
        token = match.group(1)
        if token.isdigit():
            index = int(token) - 1
        else:
            index = CN_NUM.get(token, 0) - 1
        if 0 <= index < len(doc.paragraphs):
            return index
        return None
    if re.search(r"标题|开头", text):
        return doc.first_index(("title",)) or 0
    if re.search(r"落款|最后一段|结尾|印章", text):
        last = doc.last_index(("sign",))
        return last if last is not None else len(doc.paragraphs) - 1
    if re.search(r"主送|抬头", text):
        return doc.first_index(("addr",))
    return None


def _match_skill(text: str) -> str | None:
    # 长别名优先：避免「数字滚动」被「滚动」抢先之外，也避免「闪烁」被「闪」截断
    for alias in sorted(SKILL_ALIASES, key=len, reverse=True):
        if alias in text:
            return SKILL_ALIASES[alias]
    for skill in SKILLS:
        if skill.name in text or skill.id in text.lower():
            return skill.id
    return None


def apply_command(command: str, scenes: list[dict], doc: DocModel) -> CommandResult:
    text = (command or "").strip()
    if not text:
        return CommandResult(intent="unknown", scenes=scenes, reason="空指令")

    if EXPORT.match(text):
        return CommandResult(intent="export", scenes=scenes, message="导出表演场景 XML")
    if REORCHESTRATE.search(text):
        return CommandResult(intent="reorchestrate", scenes=scenes, message="重新编排整份剧本")

    if BUMP_UP.search(text):
        return CommandResult(intent="bump", scenes=_bump(scenes, 1.28), factor=1.28, message="整体强度 ↑ 28%")
    if BUMP_DOWN.search(text):
        return CommandResult(intent="bump", scenes=_bump(scenes, 0.74), factor=0.74, message="整体强度 ↓ 26%，保留必要强调")

    skill_id = _match_skill(text)
    paragraph = _match_paragraph(text, doc)

    if skill_id and paragraph is not None:
        return _set_skill(scenes, doc, paragraph, skill_id, text)
    if skill_id and paragraph is None:
        return CommandResult(
            intent="unknown",
            scenes=scenes,
            skill=skill_id,
            reason=f"认出效果「{SKILL_MAP[skill_id].name}」，但没认出要作用于哪一段；可以说「第三段」或「标题」",
        )
    if paragraph is not None and REMOVE.search(text):
        return _remove(scenes, paragraph)
    if paragraph is not None:
        return CommandResult(
            intent="unknown",
            scenes=scenes,
            paragraph=paragraph,
            reason="认出了段落，但没认出效果名；可用：旋转 / 闪烁 / 数字滚动 / 荧光 / 划线 / 印章",
        )
    return CommandResult(intent="unknown", scenes=scenes, reason="没听懂；试试「让第三段闪烁起来」「整体更炫一点」「去掉第五段」")


def _bump(scenes: list[dict], factor: float) -> list[dict]:
    from ..skills.guard import _clamp  # 复用同一套夹取逻辑，避免两处口径不一致

    out = []
    for scene in scenes:
        skill = SKILL_MAP.get(scene.get("skill", ""))
        item = dict(scene)
        if skill:
            item["intensity"] = round(_clamp(float(item.get("intensity", 1.0)) * factor, *skill.intensity), 2)
            item["dur"] = int(_clamp(int(item.get("dur", 1200)) * (1 + (factor - 1) * 0.4), *skill.dur))
            item["hold"] = int(_clamp(int(item.get("hold", 500)) * factor, *skill.hold))
        out.append(item)
    return out


def _set_skill(scenes: list[dict], doc: DocModel, paragraph: int, skill_id: str, raw: str) -> CommandResult:
    skill = SKILL_MAP[skill_id]
    source_text = doc.text_of(paragraph)
    target = extract_target(skill_id, source_text)
    existing = next((s for s in scenes if s.get("p") == paragraph), None)

    if existing:
        existing["skill"] = skill_id
        existing["tag"] = "手动"
        existing["why"] = f"自然语言微调：{raw}"
        existing["target"] = target or existing.get("target")
        existing["dur"] = int(_clamp_default(skill.dur, existing.get("dur", 1200)))
        existing["hold"] = int(_clamp_default(skill.hold, existing.get("hold", 500)))
        return CommandResult(
            intent="set-skill",
            scenes=scenes,
            paragraph=paragraph,
            skill=skill_id,
            message=f"第 {paragraph + 1} 段：已换成「{skill.name}」",
        )

    caption = source_text if len(source_text) <= 40 else source_text[:38] + "…"
    scenes.append(
        {
            "id": f"m{len(scenes) + 1}",
            "p": paragraph,
            "tag": "手动",
            "skill": skill_id,
            "target": target or None,
            "text": caption,
            "why": f"自然语言微调：{raw}",
            "intensity": 1.0,
            "dur": int(_clamp_default(skill.dur, 1300)),
            "hold": int(_clamp_default(skill.hold, 500)),
        }
    )
    return CommandResult(
        intent="set-skill",
        scenes=scenes,
        paragraph=paragraph,
        skill=skill_id,
        message=f"已新增一幕：第 {paragraph + 1} 段「{skill.name}」",
    )


def _remove(scenes: list[dict], paragraph: int) -> CommandResult:
    kept = [s for s in scenes if s.get("p") != paragraph]
    if len(kept) == len(scenes):
        return CommandResult(intent="unknown", scenes=scenes, paragraph=paragraph, reason="这一段本来就没有排表演")
    return CommandResult(
        intent="remove",
        scenes=kept,
        paragraph=paragraph,
        message=f"已去掉第 {paragraph + 1} 段的表演（{len(scenes) - len(kept)} 幕）",
    )


def _clamp_default(bounds: tuple[int, int], value) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        number = float(bounds[0])
    return max(bounds[0], min(bounds[1], number))
