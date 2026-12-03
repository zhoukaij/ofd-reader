"""能力协商：客户端画不了的幕，在**生成时**就换掉，而不是上台后静默丢失。

文档 `docs/skill-decision-table.md` 第五节列了 7 步裁剪表，这里把它落成代码。
协商发生在编排阶段（模型选技能之前、XML 产出之前），所以：

- 模型的工具 enum 与提示词只包含**可演技能** —— 它不会被诱导去选一个画不出来的 id；
- 规则导演的候选集同样收敛；
- 守护层最后再兜一次底，任何漏网的不可用幕按退化链降级并写入 `fixes`。

和「运行时丢弃」的区别很关键：运行时丢弃会让幕与幕之间留下空洞、首末幕错位、
总时长不足；生成时裁剪则能在裁剪后重新排节奏。

缺省 `Capabilities()` 是**全能力**，与旧行为完全一致 —— 不传 capabilities 的老客户端
拿到的剧本不会有任何变化。
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace

from .registry import RENDER_SPEC, SKILL_IDS, SKILL_MAP, degrade_chain

CAPABILITY_FIELDS = (
    "glyphBoxes", "textInterp", "clipRegion", "layerBlend",
    "particleLayer", "pageDim", "fullRepaint",
)

# 帧间隔超过这个值就认为掉帧，先裁高成本项（文档第五节第 6 步）
SLOW_FRAME_MS = 33

# 最低配四件套（文档第五节第 7 步）
CORE_FOUR = ("reveal", "slide", "glow", "blink")


@dataclass(frozen=True)
class Capabilities:
    """一份来自 C 端 / HTML 验证器的渲染能力声明。

    `glyphBoxes` 等七个布尔量对应 RENDER_SPEC 的 `requires`；
    `minFrameMs` 与 `lowEnd` 用于帧预算不足时的两级降级。
    """

    glyphBoxes: bool = True
    textInterp: bool = True
    clipRegion: bool = True
    layerBlend: bool = True
    particleLayer: bool = True
    pageDim: bool = True
    fullRepaint: bool = True
    minFrameMs: int = 16
    lowEnd: bool = False

    @classmethod
    def from_payload(cls, raw: dict | None) -> "Capabilities":
        if not raw:
            return cls()
        if not isinstance(raw, dict):
            raise ValueError("capabilities 必须是对象")
        values: dict = {}
        for name in CAPABILITY_FIELDS:
            if name in raw:
                value = raw[name]
                if not isinstance(value, bool):
                    raise ValueError(f"capabilities.{name} 必须是布尔值")
                values[name] = value
        if "minFrameMs" in raw:
            try:
                values["minFrameMs"] = int(raw["minFrameMs"])
            except (TypeError, ValueError) as exc:
                raise ValueError("capabilities.minFrameMs 必须是整数") from exc
            if values["minFrameMs"] < 0:
                raise ValueError("capabilities.minFrameMs 不能为负数")
        if "lowEnd" in raw:
            if not isinstance(raw["lowEnd"], bool):
                raise ValueError("capabilities.lowEnd 必须是布尔值")
            values["lowEnd"] = raw["lowEnd"]
        return cls(**values)

    def to_public(self) -> dict:
        return {
            **{name: getattr(self, name) for name in CAPABILITY_FIELDS},
            "minFrameMs": self.minFrameMs,
            "lowEnd": self.lowEnd,
        }

    def missing_for(self, skill_id: str) -> tuple[str, ...]:
        return tuple(req for req in RENDER_SPEC[skill_id]["requires"] if not getattr(self, req))


@dataclass
class Negotiation:
    """协商结果：给模型看的可用集 + 给 C 端看的降级账本。"""

    declared: dict = field(default_factory=dict)
    allowed: list[str] = field(default_factory=list)
    mapping: dict[str, str] = field(default_factory=dict)
    drops: list[dict] = field(default_factory=list)
    profile: str = "full"
    maxIntensity: float = 1.3

    def to_public(self) -> dict:
        return {
            "declared": self.declared,
            "allowed": self.allowed,
            "mapping": self.mapping,
            "drops": self.drops,
            "profile": self.profile,
            "maxIntensity": self.maxIntensity,
        }

    def resolve(self, skill_id: str) -> str:
        return self.mapping.get(skill_id, skill_id)


def _satisfies(skill_id: str, caps: Capabilities) -> bool:
    if caps.missing_for(skill_id):
        return False
    cost = RENDER_SPEC[skill_id]["cost"]
    if cost == "high" and caps.minFrameMs > SLOW_FRAME_MS:
        return False
    if caps.lowEnd and skill_id not in CORE_FOUR:
        return False
    return True


def resolve_skill(skill_id: str, caps: Capabilities) -> str:
    """沿退化链找第一个当前能力画得出的技能；全军覆没则落 slide。"""
    if skill_id not in SKILL_MAP:
        return "slide"
    for candidate in degrade_chain(skill_id):
        if _satisfies(candidate, caps):
            return candidate
    return "slide"  # slide 无 requires、非 high、在四件套里，理论上不会走到这


def _drop_reason(skill_id: str, caps: Capabilities, target: str) -> str:
    if skill_id == target and caps.lowEnd:
        return "low-end-profile"
    cost = RENDER_SPEC[skill_id]["cost"]
    if cost == "high" and caps.minFrameMs > SLOW_FRAME_MS:
        return "frame-budget"
    missing = caps.missing_for(skill_id)
    if missing:
        return "missing-" + "+".join(missing)
    return "degraded"


def negotiate(caps: Capabilities | None = None) -> Negotiation:
    """按「贵 → 便宜」的顺序算出可演技能集与降级映射。

    顺序本身不决定结果（resolve 走的是退化链），但决定 `drops` 里记账的先后，
    让 C 端能看出「先裁 chroma，再裁 stamp」这条主线。
    """
    caps = caps or Capabilities()
    order = sorted(
        SKILL_IDS,
        key=lambda sid: ({"high": 0, "mid": 1, "low": 2}[RENDER_SPEC[sid]["cost"]], sid),
    )
    result = Negotiation(declared=caps.to_public())
    for skill_id in order:
        target = resolve_skill(skill_id, caps)
        if target == skill_id:
            continue
        result.mapping[skill_id] = target
        result.drops.append({
            "skill": skill_id,
            "to": target,
            "reason": _drop_reason(skill_id, caps, target),
            "chain": degrade_chain(skill_id),
        })

    result.allowed = [sid for sid in SKILL_IDS if sid not in result.mapping]
    if caps.lowEnd:
        result.profile = "minimal"
    elif caps.minFrameMs > SLOW_FRAME_MS:
        result.profile = "reduced"
    else:
        result.profile = "full"
    result.maxIntensity = 1.0 if result.profile != "full" else 1.3
    return result


def core_profile() -> Capabilities:
    """C 端当前实际能力（按源码核查）：无 glyphBoxes bbox / 无合成层 / 整页重绘。

    给接入方一个可直接复制的起点，避免每人都手写一遍七个布尔量。
    textInterp 与 clipRegion 是真有的（`CTextInfo::SetNewText`、`CTextInfo::m_iTextCilp`）。
    """
    return Capabilities(
        glyphBoxes=False,
        textInterp=True,
        clipRegion=True,
        layerBlend=False,
        particleLayer=False,
        pageDim=False,
        fullRepaint=False,
    )
