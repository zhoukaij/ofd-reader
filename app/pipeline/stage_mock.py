"""离线假模型：只跑形状，不跑真实判断。

`XIYUE_MOCK_LLM=1` 时用。它的用途是让「流程定义 → 逐段执行 → 守护 → XML」这条链路
在没有任何密钥的机器上也能跑通、能把管理页点亮，**不是**用来评估编排质量的。

所以它按阶段 id 给出形状正确、内容粗糙的结果：段落当节、标签当关键点、标签当手法。
真模型接上之后，这几段返回长什么样完全由提示词决定，与这里无关。
"""
from __future__ import annotations

from .document import DocModel

_ENTITY_SKILL = {
    "关键数据": "countup",
    "时间节点": "blink",
    "责任主体": "rotate3d",
    "风险": "glitch",
    "目标": "glow",
    "任务": "marker",
    "落款": "stamp",
}
_KIND_SKILL = {"title": "reveal", "addr": "typewriter", "sign": "stamp", "date": "stamp"}


def _shorten(text: str, size: int = 16) -> str:
    clean = " ".join(text.split())
    return clean if len(clean) <= size else clean[:size]


def mock_payload(stage_id: str, doc: DocModel) -> dict:
    paragraphs = doc.paragraphs
    if stage_id == "classify":
        title = next((p.text for p in paragraphs if p.kind == "title"), paragraphs[0].text)
        return {
            "docType": doc.doc_type,
            "confidence": 0.5,
            "genre": "离线假模型：按标题字面推断，未做结构判断",
            "theme": _shorten(title, 30),
            "audience": "承办人",
            "purpose": "按文件要求执行",
            "tone": "庄重",
            "pitfalls": "假模型不判断文种，仅用于跑通链路",
        }
    if stage_id == "outline":
        return {
            "sections": [
                {
                    "p": [p.index],
                    "heading": _shorten(p.text, 12),
                    "gist": _shorten(p.text, 40),
                    "role": "任务" if p.kind in ("body", "item") else "落款",
                    "keypoints": [
                        {
                            "phrase": _shorten(p.text, 16),
                            "kind": label,
                            "weight": 0.8,
                            "why": f"段落带「{label}」标记",
                        }
                        for label in (p.labels[:2] or [])
                    ],
                }
                for p in paragraphs[:12]
            ]
        }
    if stage_id == "plan":
        scenes = []
        for i, p in enumerate(paragraphs[:10]):
            scenes.append(
                {
                    "i": i + 1,
                    "page": 1,
                    "paragraphs": [p.index],
                    "role": "标题" if p.kind == "title" else "正文",
                    "goal": f"让读者看到第 {p.index} 段的重点",
                    "must": i < 3,
                    "ms": 2000,
                }
            )
        return {
            "sceneCount": len(scenes),
            "reasoning": "假模型按段落顺序一幕一段，不做取舍",
            "takeaways": [_shorten(p.text, 20) for p in paragraphs[:3]],
            "scenes": scenes,
        }
    if stage_id == "perform":
        scenes = []
        for p in paragraphs[:10]:
            skill = next((_ENTITY_SKILL[l] for l in p.labels if l in _ENTITY_SKILL), None)
            skill = skill or _KIND_SKILL.get(p.kind, "slide")
            scenes.append(
                {
                    "p": p.index,
                    "skill": skill,
                    "tag": (p.labels or ["正文"])[0][:4],
                    "target": _shorten(p.text, 14),
                    "text": _shorten(p.text, 40),
                    "why": f"段落标记为「{'/'.join(p.labels) or '正文'}」，按标记取手法",
                    "intensity": 1.0,
                    "dur": 1200,
                    "hold": 500,
                }
            )
        return {"scenes": scenes}
    return {"ok": True}
