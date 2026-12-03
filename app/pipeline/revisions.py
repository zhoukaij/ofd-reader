"""修订层：连续对话 + 定向重试。

六段流水线负责「从零到一」；这一层负责「从一到好」。它回答两个入口问题：

1. 用户连续提要求（"这里太重了""再快一点""换回上一版"）——每次都记成一轮对话，
   下一轮带着历史继续改，而不是把前一轮的话忘掉重新猜。
2. 用户只对某一幕的某一个段落不满意——**只重写这一幕**，其余幕的产物逐字节不动，
   然后重新跑守护段刷新 XML。

设计原则（和流水线的「判断归模型，形状归代码」一致）：
- 改什么由用户说了算（scope），怎么改由模型判断，代码不按技能 id 或文种分支；
- 单幕重试时，模型只收到「这一幕 + 它所在的段落原文 + 相邻幕的一句话摘要 + 对话历史」，
  上下文窄，既省 token 也避免它顺手把别的幕改掉；
- 任何一轮失败都不写产物、不写历史成功状态，现场保持原样；
- 每轮改前的产物留快照，支持按 turnId 回滚（前端的"撤销"直接接这个）。

并发：同一 Job 的修订串行化。两个用户同时改同一幕时，后一个等前一个完成，
避免「都基于旧产物改，后写的把先写的吞掉」。
"""
from __future__ import annotations

import copy
import json
import re
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from .. import config
from ..llm.provider import LlmError, OpenAICompatibleProvider
from ..skills.registry import SKILL_MAP, catalog_text
from . import jobs
from .spec import KIND_LLM, load as load_definition

# 单幕重试时要求模型输出的对象形状（与 perform 段的 scene 同形）。
SCENE_SHAPE = (
    '{"p": 0, "skill": "技能id", "tag": "4字以内标签", '
    '"target": "原文4~20字或空", "text": "字幕", "why": "为什么这么演", '
    '"intensity": 1.0, "dur": 1200, "hold": 500}'
)

MAX_HISTORY_TURNS = 8
MAX_MESSAGE_LEN = 1200
MAX_DETAIL_CHARS = 4000

_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _lock_for(job_id: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(job_id, threading.Lock())


def _conv_path(job_id: str) -> Path:
    return jobs._job_dir(job_id) / "conversation.json"


def _snap_path(job_id: str, turn_id: str) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,40}", turn_id or ""):
        raise jobs.JobError("修订编号不合法", 422)
    return jobs._job_dir(job_id) / "revisions" / f"{turn_id}.json"


# ---------------- 对话历史 ----------------


def get_conversation(job_id: str) -> dict:
    jobs._load_job(job_id)
    data = jobs._read_json(_conv_path(job_id))
    if not isinstance(data, dict):
        data = {"turns": []}
    turns = data.get("turns") or []
    return {"jobId": job_id, "turns": turns, "count": len(turns)}


def clear_conversation(job_id: str) -> dict:
    """只清历史，不动产物与快照。用于「重新开始一轮讨论」。"""
    jobs._load_job(job_id)
    path = _conv_path(job_id)
    if path.exists():
        path.unlink()
    return {"jobId": job_id, "turns": [], "count": 0}


def _append_turn(job_id: str, turn: dict) -> dict:
    data = get_conversation(job_id)
    data["turns"].append(turn)
    data["updatedAt"] = _now()
    jobs._write_json(_conv_path(job_id), {"turns": data["turns"], "updatedAt": data["updatedAt"]})
    return turn


def _history_messages(turns: list[dict]) -> list[dict]:
    """把历史压成对话消息。

    只带「用户说了什么 + 这轮改了哪几个字段」，不回灌完整产物：
    连续改十几次时，完整产物会把上下文吃光，模型反而抓不住这次要改的那一段。
    """
    out: list[dict] = []
    for turn in turns[-MAX_HISTORY_TURNS:]:
        if turn.get("status") != "done":
            continue
        out.append({"role": "user", "content": f"（历史要求）{turn.get('message', '')}"})
        out.append({"role": "assistant", "content": f"（已照做）{turn.get('summary', '')}"})
    return out


# ---------------- 可修订单元 ----------------


def list_units(job_id: str) -> dict:
    """给前端的「可点选清单」：哪一幕、哪一段、现在是什么特效。

    ref 是本次产物里的稳定句柄（s1 / s1.seg1），只用于回传定位，不是数据库主键。
    流程重跑导致幕序变化时，前端应重新拉这个接口刷新 ref；同时返回 paragraph/target
    供前端做语义校验。
    """
    detail = jobs.get_job(job_id)
    perform = detail["artifacts"].get("perform") or {}
    scenes = perform.get("scenes") or []
    if not isinstance(scenes, list):
        scenes = []
    plan = detail["artifacts"].get("plan") or {}
    plan_scenes = plan.get("scenes") or []
    units = []
    for i, scene in enumerate(scenes):
        if not isinstance(scene, dict):
            continue
        planned = plan_scenes[i] if i < len(plan_scenes) and isinstance(plan_scenes[i], dict) else {}
        segments = scene.get("segments")
        if not isinstance(segments, list) or not segments:
            segments = [{
                "kind": "scene", "paragraph": scene.get("p"),
                "target": scene.get("target", ""), "skill": scene.get("skill", ""),
                "text": scene.get("text", ""), "why": scene.get("why", ""),
                "intensity": scene.get("intensity", 1.0),
                "dur": scene.get("dur", 0), "hold": scene.get("hold", 0),
            }]
        seg_units = []
        for j, seg in enumerate(segments):
            if not isinstance(seg, dict):
                continue
            seg_units.append({
                "index": j,
                "ref": f"s{i + 1}.seg{j + 1}",
                "kind": seg.get("kind") or "scene",
                "paragraph": seg.get("paragraph", scene.get("p")),
                "target": seg.get("target", ""),
                "skill": seg.get("skill", scene.get("skill", "")),
                "caption": seg.get("text", scene.get("text", "")),
                "intensity": seg.get("intensity", 1.0),
                "dur": seg.get("dur", 0),
                "hold": seg.get("hold", 0),
            })
        units.append({
            "index": i,
            "ref": f"s{i + 1}",
            "paragraph": scene.get("p"),
            "page": planned.get("page") or 1,
            "role": planned.get("role") or "",
            "skill": scene.get("skill", ""),
            "tag": scene.get("tag", ""),
            "target": scene.get("target", ""),
            "caption": scene.get("text", ""),
            "why": scene.get("why", ""),
            "segments": seg_units,
        })
    return {
        "jobId": job_id,
        "count": len(units),
        "units": units,
        "hint": "scene 参数可传 0 基下标或 ref（s1）；segment 同理（s1.seg1）。",
    }


def _resolve_scene(job_id: str, scene: Any) -> tuple[int, dict]:
    perform = jobs.get_artifact(job_id, "perform") or {}
    scenes = perform.get("scenes") or []
    if not isinstance(scenes, list) or not scenes:
        raise jobs.JobError("还没有逐幕编排的产物：先跑 perform 那一步", 409)
    idx = -1
    if isinstance(scene, str):
        m = re.fullmatch(r"s(\d+)", scene.strip(), re.I)
        if m:
            idx = int(m.group(1)) - 1
    elif isinstance(scene, int) and not isinstance(scene, bool):
        idx = scene
    elif scene is None:
        idx = 0
    if idx < 0 or idx >= len(scenes) or not isinstance(scenes[idx], dict):
        raise jobs.JobError(f"幕序号不合法：可用范围是 0~{len(scenes) - 1} 或 s1~s{len(scenes)}", 422)
    return idx, scenes[idx]


def _resolve_segment(scene_obj: dict, segment: Any) -> int:
    segs = scene_obj.get("segments")
    n = len(segs) if isinstance(segs, list) and segs else 1
    idx = 0
    if isinstance(segment, str):
        m = re.search(r"seg(\d+)", segment, re.I)
        if m:
            idx = int(m.group(1)) - 1
    elif isinstance(segment, int) and not isinstance(segment, bool):
        idx = segment
    if idx < 0 or idx >= n:
        raise jobs.JobError(f"段序号不合法：这一幕可用范围是 0~{n - 1}", 422)
    return idx


# ---------------- 模型调用 ----------------


def _mock_revision(stage_id: str, scene_obj: dict | None, message: str, doc: Any) -> dict:
    """离线假模型：场景级把技能改成 blink；阶段级给出该步形状正确的产物。

    只用于验证链路与页面，不评估编排质量。
    """
    if scene_obj is not None:
        out = copy.deepcopy(scene_obj)
        out["skill"] = "blink"
        out["target"] = scene_obj.get("target", "")
        out["text"] = f"[已重试] {scene_obj.get('text', '')}"[:120]
        out["why"] = f"按用户要求重试：{message[:60]}"
        return out
    from .stage_mock import mock_payload
    out = mock_payload(stage_id, doc)
    if "theme" in out:
        out["theme"] = f"{out['theme']}（按本轮要求：{message[:20]}）"
    return out


# ---------------- 定向重编：提示词与校验 ----------------
#
# 设计要点（都是实测踩出来的）：
# 1. **必须带技能目录。** 不给目录时模型会自信地编 `highlight` 这种不存在的 id，
#    守护层退不回、前端渲染不出，用户看到的就是「选了没反应」。
# 2. **必须带同层级的既有手法。** 单改一幕时模型只看得到这一幕，很容易给出一个
#    和前后文完全不同体系的手法；观众的感觉是「这段被外人插了一刀」。
# 3. **必须自带校验。** 模型给的 target 不逐字存在、强度越界、把 p 改掉，
#    都要在写回产物之前拦下来，否则脏数据会直接进 perform 产物、被前端读到。

REV_SHAPE_SCENE = (
    '{"skill": "技能id（只能取目录里的）", "tag": "4字以内标签", '
    '"target": "原文4~20字连续片段", "text": "字幕一句话", "why": "为什么这么改", '
    '"intensity": 1.0, "dur": 1200, "hold": 500}'
)
REV_SHAPE_PARA = '{"scenes": [{"skill": "技能id", "tag": "4字标签", "target": "原文4~20字", "text": "字幕", "why": "为什么", "intensity": 1.0, "dur": 1200, "hold": 500}]}'

_HEAVY = ("blink", "shake", "glitch", "chroma", "rotate3d")


def _style_digest(scenes: list[dict]) -> str:
    """把「这场演出已经形成的层级」压成几行，供定向重编沿用。"""
    if not scenes:
        return "（还没有其它幕）"

    def pick(pred) -> str:
        hit = next((s for s in scenes if pred(s)), None)
        return f"{hit.get('skill')}" if hit else "（未形成）"

    counts: dict[str, int] = {}
    for s in scenes:
        counts[s.get("skill", "")] = counts.get(s.get("skill", ""), 0) + 1
    dist = "、".join(f"{k}×{v}" for k, v in sorted(counts.items(), key=lambda kv: -kv[1])[:6])
    lines = [
        f"手法分布：{dist}",
        "标题幕：" + pick(lambda s: s.get("p") is not None and re.search(r"标题|立题|开篇", str(s.get("tag") or ""))),
        "数据幕：" + pick(lambda s: s.get("skill") in ("countup", "marker", "scan")),
        "警示幕：" + pick(lambda s: s.get("skill") in ("shake", "glitch", "pen", "chroma")),
        "落款幕：" + pick(lambda s: s.get("skill") in ("stamp", "gong")),
    ]
    heavy = sum(1 for s in scenes if s.get("skill") in _HEAVY)
    lines.append(f"重手法（blink/shake/glitch/chroma/rotate3d）已用 {heavy} 幕")
    return "\n".join(lines)


def _rev_system(doc_type: str, scenes: list[dict]) -> str:
    body = (
        "你在给一场公文沉浸式表演做**定向重编**：用户只点了一处，你只改这一处。\n"
        f"文种：{doc_type or '公文'}。\n\n"
        "【技能目录】（skill 只能取下面这些 id，编造一个目录里没有的词会被整幕退回）\n"
        f"{catalog_text(None)}\n\n"
        "【这场演出已经形成的层级】（同类内容沿用同一种手法，别让这一段看起来像外人插进来的）\n"
        f"{_style_digest(scenes)}\n\n"
        "【硬性要求】\n"
        "1. target 必须是该段原文里逐字存在的连续片段，4~20 字；段落超过 24 字时不许拿整段当 target。\n"
        "2. 除了 stamp / gong / seal4（整段技能），每幕都要给 target。\n"
        "3. 不改段落归属（p），不改动其它幕；只输出被点名的那一处。\n"
        "4. 用户说太重/太吵就换更克制的手法并降强度；说看不清就加强对比或换落点。\n"
        "5. why 写清「为什么这么改」，要点到用户的要求或这一段在文中的作用。\n"
        "6. 重手法（blink / shake / glitch / chroma / rotate3d）一场演出里越少越好：\n"
        "   改的若是单幕，先看这场演出已经用了几幕；改的若是一段，这一段最多用一幕重手法，相邻幕不要连用。\n"
        "7. 字幕只概括原文已有的事实，不要添加原文没有的要求、数字、期限或承诺（那会让读者以为文件里真写了）。\n"
        "8. 用户的要求若和这一段无关，就在这一段里挑最接近的重点重排，并在 why 里说明「这一段里最接近的是……」；\n"
        "   不要跳到别的段去改。\n"
    )
    return body


def _clamp_scene(data: dict, para_text: str, fallback_skill: str = "",
                 fallback_target: str = "") -> tuple[dict, list[str]]:
    """把模型给的一幕夹到可上台的形状；返回 (干净数据, 问题列表)。

    问题列表非空时调用方应当再问一次模型（带着问题），而不是直接写回。
    这是单幕重编最容易漏的一步：模型编了 skill 或 target 不存在，脏数据会进产物。

    `fallback_*` 是「改前那一幕」的现状：定向重编是合并语义，模型只说「换手法」时
    应当沿用原来的落点与段落，而不是因为没重抄 target 就被判不合格。
    """
    problems: list[str] = []
    out = dict(data)

    skill_id = str(out.get("skill") or "").strip()
    if skill_id not in SKILL_MAP:
        problems.append(f"skill「{skill_id}」不在技能目录里")
        skill_id = fallback_skill or ""
    skill = SKILL_MAP.get(skill_id)

    target = str(out.get("target") or "").strip()
    if not target and fallback_target and _norm(fallback_target) in _norm(para_text):
        target = fallback_target.strip()
    if target and _norm(target) not in _norm(para_text):
        problems.append(f"target「{target[:16]}」不是该段原文里的连续片段")
    if not target and skill is not None and skill.needs_target:
        problems.append("这一幕缺少 target")

    if problems or skill is None:
        return out, problems

    out["skill"] = skill_id
    out["target"] = target or None
    try:
        out["intensity"] = round(max(skill.intensity[0], min(skill.intensity[1], float(out.get("intensity", 1.0)))), 2)
    except (TypeError, ValueError):
        out["intensity"] = 1.0
    for key, rng, default in (("dur", skill.dur, 1200), ("hold", skill.hold, 500)):
        try:
            v = int(float(out.get(key, default)))
        except (TypeError, ValueError):
            v = default
        out[key] = int(max(rng[0], min(rng[1], v)))
    return out, []


def _norm(text: str) -> str:
    return re.sub(r"\s+", "", (text or "").replace("％", "%").replace("：", ":"))


def _public_view(scene: dict) -> dict:
    """给模型看的字段：去掉 _priority / _source 这类内部字段，省 token 也不泄露实现。"""
    return {k: v for k, v in scene.items() if not k.startswith("_")}


def _call_targeted(system: str, history: list[dict], user: str, validate) -> tuple[dict, dict]:
    """定向重编的模型调用：校验不过就带着问题再问一次，仍不过就报错。

    `validate(data) -> (clean, problems)`，problems 为空才算通过。
    """
    messages = [{"role": "system", "content": system}] + history + [{"role": "user", "content": user}]
    usage_total = {"promptTokens": 0, "completionTokens": 0, "totalTokens": 0}
    last_text = ""
    note = ""
    provider: OpenAICompatibleProvider | None = None
    for attempt in range(2):
        if attempt:
            messages = messages + [
                {"role": "assistant", "content": last_text[:3000]},
                {"role": "user", "content": note + "\n只输出那个 JSON 对象本身。"},
            ]
        if config.MOCK_LLM:
            data = _mock_targeted_payload(system, user)
            result_content, model_used, usage = json.dumps(data, ensure_ascii=False), "mock", {}
        else:
            if provider is None:
                provider, reason = jobs.create_provider()
                if provider is None:
                    raise jobs.JobError(f"模型未就绪：{reason}", 503)
            result = provider.chat(messages, temperature=0.3)
            result_content, model_used, usage = result.content, result.model, result.usage
            for key in usage_total:
                usage_total[key] += int(usage.get(key, 0) or 0)
        last_text = result_content or ""
        data = jobs.extract_json_object(last_text)
        if data is None:
            note = "上一轮返回的不是合法 JSON 对象。只输出 JSON 对象，不要 markdown，不要解释。"
            continue
        clean, problems = validate(data)
        if problems:
            note = "上一轮不合格：" + "；".join(problems[:4]) + "。请按目录重挑 skill、按原文重取 target 后重新输出。"
            continue
        return clean, {"usage": usage_total, "model": model_used, "attempts": attempt + 1, "raw": last_text}
    raise jobs.JobError(f"这次重编没有给出可用的结果：{note or '解析失败'}", 502)


def _mock_targeted_payload(system: str, user: str) -> dict:
    """离线假模型：单幕就「换个更亮的手法」，段落就拆成一幕。

    形状要和真实模型一致（尤其 target 要来自原文），否则校验脚本验的不是真链路。
    """
    m = re.search(r"【[^】]*原文[^】]*】\n(.+?)\n\n", user, re.S)
    body = re.sub(r"\s+", "", m.group(1)) if m else "示例文字"
    if "scenes 数组" in user:
        return {"scenes": [{"skill": "blink", "tag": "重编", "target": body[:10],
                            "text": "[假模型] 这一段重排", "why": "离线假模型不评估质量",
                            "intensity": 1.0, "dur": 1200, "hold": 500}]}
    cur = re.search(r"【这一幕现状】\n(\{.+?\})\n\n", user, re.S)
    old: dict = {}
    if cur:
        try:
            old = json.loads(cur.group(1))
        except Exception:
            old = {}
    return {
        "skill": "blink",
        "tag": old.get("tag") or "重编",
        "target": (old.get("target") or body[:10]),
        "text": f"[已重试] {old.get('text', '')}"[:120],
        "why": "离线假模型：按用户要求换成闪烁",
        "intensity": old.get("intensity", 1.0),
        "dur": old.get("dur", 1200),
        "hold": old.get("hold", 500),
    }


def _call_revision_model(
    stage: dict,
    system: str,
    history: list[dict],
    user: str,
    scene_obj: dict | None,
    message: str,
    doc: Any,
) -> tuple[dict, dict]:
    messages = [{"role": "system", "content": system}] + history + [{"role": "user", "content": user}]
    usage_total = {"promptTokens": 0, "completionTokens": 0, "totalTokens": 0}
    last_text = ""
    note = ""
    provider: OpenAICompatibleProvider | None = None
    for attempt in range(2):
        if attempt:
            messages = messages + [
                {"role": "assistant", "content": last_text[:3000]},
                {"role": "user", "content": note + "\n只输出那个 JSON 对象本身。"},
            ]
        if config.MOCK_LLM:
            raw = json.dumps(
                _mock_revision(stage["id"], scene_obj, message, doc),
                ensure_ascii=False,
            )
            result_content, model_used, usage = raw, "mock", {}
        else:
            if provider is None:
                provider, reason = jobs.create_provider()
                if provider is None:
                    raise jobs.JobError(f"模型未就绪：{reason}", 503)
                if stage.get("model"):
                    provider.default_model = stage["model"]
            result = provider.chat(messages, model=stage.get("model") or None,
                                   temperature=stage.get("temperature"))
            result_content, model_used, usage = result.content, result.model, result.usage
            for key in usage_total:
                usage_total[key] += int(usage.get(key, 0) or 0)
        last_text = result_content or ""
        data = jobs.extract_json_object(last_text)
        if data is None:
            note = "上一轮返回的不是合法 JSON 对象。只输出 JSON 对象，不要 markdown，不要解释。"
            continue
        # 单幕重试：至少要给出一个可识别的技能；其余字段缺失时由代码保留旧值。
        if scene_obj is not None and not str(data.get("skill") or "").strip():
            note = "缺少 skill 字段。请输出完整的那一幕对象，至少包含 skill。"
            continue
        problem = jobs._check_shape(stage, data) if scene_obj is None else ""
        if problem:
            note = problem
            continue
        return data, {"usage": usage_total, "model": model_used, "attempts": attempt + 1, "raw": last_text}
    raise jobs.JobError(f"这次修订没有给出可用的 JSON：{note or '解析失败'}", 502)


def _diff(before: Any, after: Any, prefix: str = "") -> list[dict]:
    out: list[dict] = []
    if isinstance(before, dict) and isinstance(after, dict):
        for key in sorted(set(before) | set(after)):
            out.extend(_diff(before.get(key), after.get(key), f"{prefix}.{key}" if prefix else key))
    elif isinstance(before, list) and isinstance(after, list) and len(before) == len(after):
        for i, (b, a) in enumerate(zip(before, after)):
            out.extend(_diff(b, a, f"{prefix}[{i}]"))
    elif before != after:
        def short(v: Any) -> Any:
            s = json.dumps(v, ensure_ascii=False) if isinstance(v, (dict, list)) else str(v)
            return s[:180] + ("…" if len(s) > 180 else "")
        out.append({"path": prefix or "value", "before": short(before), "after": short(after)})
    return out


def _summary_of(changes: list[dict], scope: dict) -> str:
    if not changes:
        return "模型已重新判断，产物无实质变化"
    names = {"skill": "手法", "target": "落点", "text": "字幕", "dur": "时长", "hold": "停顿",
             "intensity": "强度", "p": "段落", "tag": "标签", "why": "理由"}
    bits = []
    for c in changes[:4]:
        leaf = c["path"].split(".")[-1]
        label = names.get(leaf, leaf)
        bits.append(f"{label}：{c['before']} → {c['after']}")
    where = f"第 {scope.get('sceneIndex', 0) + 1} 幕" if scope.get("sceneIndex") is not None else "整段流程"
    return f"{where}" + "；".join([""] + bits)


# ---------------- 对外入口 ----------------


def revise_paragraph(job_id: str, paragraph: Any, message: str) -> dict:
    """按段落重编：只重排「这一段」的幕，其它段的幕逐字节不动。

    为什么要有这一级：一幕往往只盖住长段落里的一小句，用户真正想改的常常是
    「第三段整体太平了」——按幕改解决不了，按整篇改又会把别处演好的地方重洗一遍。
    段落是原文里天然存在的边界，也是用户能指着说的边界（「这一段」）。

    重编结果允许 1~3 幕（一段里本来就可能有两三个重点），但**不许删光**：
    一段一幕都没有，纸面读到那里就断了。
    """
    message = (message or "").strip()
    if not message:
        raise jobs.JobError("修改要求不能为空", 422)
    if len(message) > MAX_MESSAGE_LEN:
        raise jobs.JobError(f"修改要求太长（上限 {MAX_MESSAGE_LEN} 字）", 422)
    try:
        p_index = int(paragraph)
    except (TypeError, ValueError):
        raise jobs.JobError("段落号必须是整数", 422)

    with _lock_for(job_id):
        job = jobs._load_job(job_id)
        artifact = jobs.get_artifact(job_id, "perform") or {}
        scenes = artifact.get("scenes")
        if not isinstance(scenes, list) or not scenes:
            raise jobs.JobError("还没有逐幕编排的产物：先跑一次编排", 409)
        doc = jobs.rebuild_doc(job)
        if not (0 <= p_index < len(doc.paragraphs)):
            raise jobs.JobError(f"段落号越界：这份文档只有 0~{len(doc.paragraphs) - 1} 段", 422)

        para_text = doc.text_of(p_index)
        here = [(i, s) for i, s in enumerate(scenes) if isinstance(s, dict) and s.get("p") == p_index]
        others = [s for s in scenes if isinstance(s, dict) and s.get("p") != p_index]
        near = []
        for p in (p_index - 1, p_index + 1):
            for s in scenes:
                if isinstance(s, dict) and s.get("p") == p:
                    near.append(f"- 第{p}段：{s.get('skill', '')} / {s.get('target', '')}")

        system = _rev_system(doc.doc_type, [s for s in scenes if isinstance(s, dict)]) + (
            f"\n【本次范围】只重排第 {p_index} 段，输出 1~3 幕（不够重要就 1 幕，别硬拆）。\n"
            f"不许改其它段，不许把 target 落到别的段。\n"
            f"【输出】只输出 JSON 对象，不要 markdown 不要解释：\n{REV_SHAPE_PARA}"
        )
        user = (
            f"【用户要求】{message}\n\n"
            f"【第 {p_index} 段原文】\n{para_text[:2000]}\n\n"
            f"【这一段现在的幕（共 {len(here)} 幕，可整组替换）】\n"
            f"{json.dumps([_public_view(s) for _, s in here], ensure_ascii=False, indent=1)[:MAX_DETAIL_CHARS]}\n\n"
            f"【相邻段的幕（只作背景，不要改它们）】\n" + ("\n".join(near) or "（无）") + "\n\n"
            f"输出这一段重排后的 scenes 数组（1~3 幕，p 一律为 {p_index}）。"
        )

        def _validate(d: dict) -> tuple[dict, list[str]]:
            items = d.get("scenes")
            if not isinstance(items, list) or not items:
                return d, ["scenes 必须是非空数组（这一段至少留一幕）"]
            if len(items) > 3:
                return d, [f"这一段最多 3 幕，你给了 {len(items)} 幕"]
            clean: list[dict] = []
            problems: list[str] = []
            for item in items:
                if not isinstance(item, dict):
                    problems.append("数组里有一项不是对象")
                    continue
                one, probs = _clamp_scene(item, para_text)
                if probs:
                    problems.extend(probs)
                    continue
                one["p"] = p_index
                clean.append(one)
            return {"scenes": clean}, problems

        started = time.perf_counter()
        turn_id = "r" + datetime.now().strftime("%m%d%H%M%S") + uuid.uuid4().hex[:4]
        scope = {"stage": "perform", "paragraph": p_index, "mode": "paragraph",
                 "replaced": len(here), "sceneIndex": here[0][0] if here else None}
        turn: dict = {
            "id": turn_id, "at": _now(), "mode": "paragraph", "message": message,
            "scope": scope, "status": "error", "summary": "", "changes": [],
            "usage": {}, "model": "", "attempts": 0, "latencyMs": 0, "raw": "",
            "snapshot": f"revisions/{turn_id}.json",
        }
        before_artifact = copy.deepcopy(artifact)
        before_guard = copy.deepcopy(jobs.get_artifact(job_id, "guard") or {})
        try:
            data, meta = _call_targeted(system, _history_messages(get_conversation(job_id)["turns"]), user, _validate)
            fresh = data["scenes"]
            # 按段落号插回去，而不是按「原来第几幕」：这一段原先可能一幕都没有（0 幕 → 2 幕），
            # 直接追加到数组末尾会让播放顺序变成「演到片尾又倒回第 28 段」。
            merged = [s for s in scenes if not (isinstance(s, dict) and s.get("p") == p_index)]
            insert_at = next(
                (i for i, s in enumerate(merged)
                 if isinstance(s, dict) and isinstance(s.get("p"), int) and s["p"] > p_index),
                len(merged),
            )
            merged[insert_at:insert_at] = fresh
            updated = {**copy.deepcopy(artifact), "scenes": merged}
            changes = _diff([_public_view(s) for _, s in here], fresh, f"p{p_index}")

            _write_snapshot(job_id, turn_id, {"stage": "perform", "artifact": before_artifact,
                                              "guard": before_guard, "downstream": {}})
            jobs.set_artifact(job_id, "perform", updated)
            jobs.run_stage(job_id, "guard", force=True)
            final_job = jobs.get_job(job_id)
            turn.update({
                "status": "done",
                "summary": f"第 {p_index} 段重排：{len(here)} 幕 → {len(fresh)} 幕"
                           + ("；" + "、".join(f"{s['skill']}={s.get('target') or '整段'}" for s in fresh[:3])),
                "changes": changes,
                "usage": meta.get("usage") or {},
                "model": meta.get("model", ""),
                "attempts": meta.get("attempts", 0),
                "latencyMs": round((time.perf_counter() - started) * 1000),
                "raw": (meta.get("raw") or "")[:8000],
            })
        except (jobs.JobError, LlmError) as exc:
            turn["error"] = getattr(exc, "message", str(exc))
            turn["latencyMs"] = round((time.perf_counter() - started) * 1000)
            _append_turn(job_id, turn)
            if isinstance(exc, jobs.JobError):
                raise
            raise jobs.JobError(f"模型调用失败：{exc}", 502) from exc

        _append_turn(job_id, turn)
        return {"ok": True, "turn": turn, "job": final_job, "usable": True,
                "hint": f"只重排了第 {p_index} 段的 {len(fresh)} 幕，其它段的幕没有动；守护段与 XML 已刷新。"}


def revise(
    job_id: str,
    message: str,
    *,
    stage_id: str | None = None,
    scene: Any = None,
    segment: Any = None,
    propagate: bool = False,
) -> dict:
    """执行一次修订。

    - scene/segment 都不传 → 阶段级对话（默认改 perform，可用 stage_id 指定）；
    - 传 scene → 单幕/单段定向重试，只改这一幕，随后自动刷新守护段与 XML。
    """
    message = (message or "").strip()
    if not message:
        raise jobs.JobError("修改要求不能为空", 422)
    if len(message) > MAX_MESSAGE_LEN:
        raise jobs.JobError(f"修改要求太长（上限 {MAX_MESSAGE_LEN} 字）", 422)

    with _lock_for(job_id):
        job = jobs._load_job(job_id)
        definition = load_definition()
        stages = definition["stages"]
        llm_ids = [s["id"] for s in stages if s["kind"] == KIND_LLM]
        if not llm_ids:
            raise jobs.JobError("当前流程没有模型步骤，无法修订", 409)

        targeted = scene is not None or segment is not None
        if targeted:
            stage_id = "perform" if "perform" in llm_ids else llm_ids[-1]
            if stage_id not in llm_ids:
                raise jobs.JobError("定向重试需要流程里有逐幕编排步骤", 409)
            idx, scene_obj = _resolve_scene(job_id, scene)
            seg_idx = _resolve_segment(scene_obj, segment)
        else:
            stage_id = stage_id or ("perform" if "perform" in llm_ids else llm_ids[-1])
            if stage_id not in llm_ids:
                raise jobs.JobError(f"「{stage_id}」不是模型步骤，改不了", 422)

        stage = next(s for s in stages if s["id"] == stage_id)
        artifact = jobs.get_artifact(job_id, stage_id)
        if not artifact:
            raise jobs.JobError(f"「{stage['name']}」还没有产物，先跑这一步", 409)

        history = get_conversation(job_id)["turns"]
        doc = jobs.rebuild_doc(job)
        before_artifact = copy.deepcopy(artifact)
        before_guard = copy.deepcopy(jobs.get_artifact(job_id, "guard") or {})
        scope = {
            "stage": stage_id,
            "sceneIndex": idx if targeted else None,
            "segmentIndex": seg_idx if targeted else None,
            "sceneRef": (f"s{idx + 1}" if targeted else None),
            "segmentRef": (f"s{idx + 1}.seg{seg_idx + 1}" if targeted else None),
        }
        started = time.perf_counter()
        turn_id = "r" + datetime.now().strftime("%m%d%H%M%S") + uuid.uuid4().hex[:4]
        turn: dict = {
            "id": turn_id, "at": _now(), "mode": "scene" if targeted else "stage",
            "message": message, "scope": scope, "status": "error",
            "summary": "", "changes": [], "usage": {}, "model": "", "attempts": 0,
            "latencyMs": 0, "raw": "", "snapshot": f"revisions/{turn_id}.json",
        }

        try:
            if targeted:
                try:
                    p_index = int(scene_obj.get("p", -1))
                except (TypeError, ValueError):
                    p_index = -1
                para_text = doc.text_of(p_index)
                raw_scenes = artifact.get("scenes") or []
                siblings = [
                    f"- 第{j + 1}幕（同段）：{s.get('skill', '')} / {s.get('target', '')}"
                    for j, s in enumerate(raw_scenes)
                    if j != idx and isinstance(s, dict) and s.get("p") == p_index
                ]
                neighbors = []
                for k in (idx - 1, idx + 1):
                    if 0 <= k < len(raw_scenes) and isinstance(raw_scenes[k], dict):
                        neighbors.append(f"- 第{k + 1}幕：{raw_scenes[k].get('skill', '')} / {raw_scenes[k].get('target', '')}")
                system = _rev_system(doc.doc_type, [s for s in raw_scenes if isinstance(s, dict)]) + \
                    f"\n【输出】只输出 JSON 对象，不要 markdown 不要解释：\n{REV_SHAPE_SCENE}"
                user = (
                    f"【用户要求】{message}\n\n"
                    f"【这一幕原文段落（第 {p_index} 段）】\n{para_text[:2000]}\n\n"
                    f"【这一幕现状】\n{json.dumps(_public_view(scene_obj), ensure_ascii=False, indent=1)[:MAX_DETAIL_CHARS]}\n\n"
                    + (f"【同一段落里的其它幕（不要和它们撞同一个落点）】\n" + "\n".join(siblings) + "\n\n" if siblings else "")
                    + f"【相邻幕（只作背景，不要改它们）】\n" + ("\n".join(neighbors) or "（无）") + "\n\n"
                    f"输出修订后的**完整一幕对象**。不要输出数组，不要改 p，不要改其它幕。"
                )

                def _validate(d: dict) -> tuple[dict, list[str]]:
                    return _clamp_scene(
                        d, para_text,
                        fallback_skill=str(scene_obj.get("skill") or ""),
                        fallback_target=str(scene_obj.get("target") or ""),
                    )

                data, meta = _call_targeted(system, _history_messages(history), user, _validate)

                # 合并而不是替换：模型漏给的字段保留原值，才叫「只改这一幕里的这一点」。
                updated_scene = {**scene_obj, **data, "p": p_index}
                segs = scene_obj.get("segments")
                if isinstance(segs, list) and segs and seg_idx < len(segs):
                    segs = copy.deepcopy(segs)
                    segs[seg_idx] = {**(segs[seg_idx] if isinstance(segs[seg_idx], dict) else {}), **data}
                    updated_scene["segments"] = segs
                updated = copy.deepcopy(artifact)
                updated["scenes"][idx] = updated_scene
                changes = _diff(scene_obj, updated_scene, f"scenes[{idx}]")
            else:
                system = (
                    f"{stage['prompt']}\n\n"
                    f"用户正在逐轮修改同一份编排。你是接着上一轮改，不是从头开始。\n"
                    f"只输出 JSON 对象，不要 markdown，不要解释：\n{stage.get('output') or '{}'}"
                )
                user = (
                    f"【本轮修改要求】{message}\n\n"
                    f"【当前产物（在此基础上改，保留未被要求改的部分）】\n"
                    f"{json.dumps(before_artifact, ensure_ascii=False, indent=1)[:MAX_DETAIL_CHARS]}\n\n"
                    f"输出修订后的完整 JSON 对象。"
                )
                data, meta = _call_revision_model(stage, system, _history_messages(history), user, None, message, doc)
                updated = data
                changes = _diff(before_artifact, updated)

            # 快照必须先落盘再改产物：回滚要能拿到改前的现场。
            snap = {"stage": stage_id, "artifact": before_artifact, "guard": before_guard,
                    "downstream": {}}
            if propagate and not targeted:
                for nxt in stages[stages.index(stage) + 1:]:
                    if nxt["enabled"]:
                        old = jobs.get_artifact(job_id, nxt["id"])
                        if old is not None:
                            snap["downstream"][nxt["id"]] = copy.deepcopy(old)
            _write_snapshot(job_id, turn_id, snap)

            jobs.set_artifact(job_id, stage_id, updated)
            final_job = jobs.get_job(job_id)
            if targeted:
                jobs.run_stage(job_id, "guard", force=True)
            elif propagate:
                for nxt in stages[stages.index(stage) + 1:]:
                    if nxt["enabled"]:
                        jobs.run_stage(job_id, nxt["id"], force=True)
            final_job = jobs.get_job(job_id)

            turn.update({
                "status": "done",
                "summary": _summary_of(changes, scope),
                "changes": changes,
                "usage": meta.get("usage") or {},
                "model": meta.get("model", ""),
                "attempts": meta.get("attempts", 0),
                "latencyMs": round((time.perf_counter() - started) * 1000),
                "raw": (meta.get("raw") or "")[:8000],
            })
        except (jobs.JobError, LlmError) as exc:
            turn["error"] = getattr(exc, "message", str(exc))
            turn["latencyMs"] = round((time.perf_counter() - started) * 1000)
            _append_turn(job_id, turn)
            if isinstance(exc, jobs.JobError):
                raise
            raise jobs.JobError(f"模型调用失败：{exc}", 502) from exc

        _append_turn(job_id, turn)
        return {
            "ok": True,
            "turn": turn,
            "job": final_job,
            "usable": True,
            "hint": "单幕/单段修订已自动刷新守护段与 XML；阶段级修订若未 propagate，请按需重跑下游步骤。",
        }


def _write_snapshot(job_id: str, turn_id: str, snap: dict) -> None:
    path = _snap_path(job_id, turn_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    jobs._write_json(path, snap)


def revert(job_id: str, turn_id: str) -> dict:
    """把某一轮修订的产物恢复回去，并同步回滚守护段 / XML。

    注意：回滚的是「产物」，不删除对话记录；历史里会追加一条 mode=revert 的轮次，
    这样前端时间线仍能解释「为什么产物又变回去了」。
    """
    with _lock_for(job_id):
        jobs._load_job(job_id)
        data = get_conversation(job_id)
        target = next((t for t in data["turns"] if t.get("id") == turn_id), None)
        if not target:
            raise jobs.JobError("找不到这一轮修订", 404)
        if target.get("status") != "done":
            raise jobs.JobError("这一轮没有成功改过产物，无需回滚", 409)
        if target.get("reverted"):
            raise jobs.JobError("这一轮已经回滚过", 409)
        snap = jobs._read_json(_snap_path(job_id, turn_id))
        if not snap:
            raise jobs.JobError("这一轮的包没找到，无法回滚", 409)

        stage_id = snap.get("stage") or "perform"
        if jobs.get_artifact(job_id, stage_id) is not None:
            jobs.set_artifact(job_id, stage_id, snap.get("artifact") or {})
        for sid, old in (snap.get("downstream") or {}).items():
            if jobs.get_artifact(job_id, sid) is not None:
                jobs.set_artifact(job_id, sid, old)
        if snap.get("guard"):
            jobs.set_artifact(job_id, "guard", snap["guard"])
            # set_artifact 只改产物不重写 XML，这里主动把改前那版 XML 落回去。
            xml = (snap["guard"].get("xml") or "")
            if xml:
                out = jobs._job_dir(job_id) / "output" / "scene.xml"
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_text(xml, encoding="utf-8")
        else:
            jobs.run_stage(job_id, "guard", force=True)

        target["reverted"] = True
        target["revertedAt"] = _now()
        jobs._write_json(_conv_path(job_id), {"turns": data["turns"], "updatedAt": _now()})
        note = {
            "id": "r" + datetime.now().strftime("%m%d%H%M%S") + uuid.uuid4().hex[:4],
            "at": _now(), "mode": "revert", "message": f"回滚 {turn_id}",
            "scope": target.get("scope") or {}, "status": "done",
            "summary": f"已撤销第 {turn_id} 轮的改动", "changes": [], "reverts": turn_id,
        }
        _append_turn(job_id, note)
        return {"ok": True, "job": jobs.get_job(job_id), "turn": note}
