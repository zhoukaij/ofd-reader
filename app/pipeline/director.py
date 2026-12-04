"""编排调度：AI 只在「选哪个技能、给多大强度」上做判断，其余由代码兜住。

三条路径，优先级从高到低：

1. `llm-tools`  —— 模型通过 function calling 先 `analyze_document` 交理解，再用 `add_scenes`
   一次批量提交全部幕（`add_scene` 保留作补漏）。服务端对每次调用**立刻回执**
   （接受 / 拒绝 + 原因），模型可以在同一轮里自我纠正；
   这是「工具调用」相对「让模型吐一段 JSON」的核心优势，不是形式差异。
2. `llm-json`  —— 网关或模型不支持 tools 时，退回 JSON 文本协议，解析后同样过守护层。
3. `rule`      —— 无密钥 / 超时 / 解析失败 / 模型一幕后都没给出，用离线规则导演。
   回退原因写进 `meta.fallbackReason`，前端能看到「这次为什么没用模型」。

无论走哪条，最终都进 `guard_scenes`：模型只是提出方案，能不能上台由守护层决定。
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from .. import config, prompt_store
from ..llm.factory import create_provider
from ..llm.mock import build_mock_response
from ..llm.provider import LlmError, OpenAICompatibleProvider, ToolCall
from ..llm.transport import FakeTransport, HttpResponse
from ..skills.capabilities import Capabilities, Negotiation, negotiate
from ..skills.guard import (
    HEAVY_SKILLS,
    Fix,
    Guarded,
    enforce_open_close,
    guard_scenes,
    scene_bounds,
    suggested_scenes,
)
from ..skills.registry import SKILL_IDS, catalog_text
from .document import DocModel
from .rules import direct_by_rules

MAX_ROUNDS = 6  # 两阶段：1 轮分析 + 批量编排 + 至多两轮补漏（批量提交后通常 3 轮内收尾）
MAX_TEXT_PER_PARA = 180

ROLE_LABEL = {"leader": "决策者", "officer": "承办人", "public": "公众"}

# 事件出口：编排过程中真实发生的每一件事都从这里出去（SSE 推给前端）。
# 只报已经发生的事实（第几轮、调了什么工具、回执说了什么、守护裁了几处），
# 不推测模型心里在想什么 —— 那部分没法验证，写了就是编。
EventSink = Callable[[dict], None]


def _emit(sink: EventSink | None, kind: str, msg: str, **extra: Any) -> None:
    if sink is None:
        return
    try:
        sink({"t": kind, "msg": msg, **extra})
    except Exception:
        # 前端断开、队列满了都不该影响编排本身
        pass


def _brief_list(items: list[str], top: int = 3) -> str:
    items = [str(x) for x in items if str(x).strip()]
    if not items:
        return ""
    head = "、".join(items[:top])
    return head + (f" 等 {len(items)} 项" if len(items) > top else "")

# 提示词已外置到 prompts/*.txt，由 prompt_store 现取现用。
# 管理页保存后下一次编排即生效，不再需要改代码 / 重启。


def _tools_schema(allowed: set[str] | None = None) -> list[dict]:
    return [
        {
            "type": "function",
            "function": {
                "name": "analyze_document",
                "description": "阶段一：提交对文档的结构化理解（标题/主送/章节脉络/核心结论/局部文字锚点）。必须在任何 add_scene 之前先调用一次。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "docType": {"type": "string", "description": "文种，如 通知/方案/报告"},
                        "headline": {"type": "string", "description": "真正的标题，不是红头或文号"},
                        "addressee": {"type": "string", "description": "主送对象"},
                        "coreMessage": {"type": "string", "description": "一句话说清这份文件要读者做什么"},
                        "structure": {
                            "type": "array",
                            "description": "章节脉络，按文档顺序",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "heading": {"type": "string", "description": "小节标题"},
                                    "paragraph": {"type": "integer", "description": "段落号"},
                                    "gist": {"type": "string", "description": "这节讲了什么"},
                                    "role": {"type": "string", "description": "背景/目标/任务/时限/责任/红线/落款"},
                                },
                                "required": ["heading", "paragraph", "gist", "role"],
                            },
                        },
                        "anchors": {
                            "type": "array",
                            "description": "全文最值得演的局部文字锚点，8~16 个",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "paragraph": {"type": "integer", "description": "段落号"},
                                    "phrase": {"type": "string", "description": "原文里 4~20 字的连续局部片段，逐字来自原文，不是整段"},
                                    "kind": {"type": "string", "description": "数据/时限/主体/风险/目标/做法/对象"},
                                    "significance": {"type": "string", "description": "为什么这个局部值得读者记住"},
                                },
                                "required": ["paragraph", "phrase", "kind", "significance"],
                            },
                        },
                    },
                    "required": ["docType", "headline", "coreMessage", "structure", "anchors"],
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "add_scenes",
                # 批量提交是主线：单条 add_scene 一轮只能加 1~2 幕，轮次一用完就被规则幕兜底，
                # 观众看到的「一半幕是模板」就是这么来的。一次给全，模型才有机会把整篇演满。
                "description": "阶段二主入口：一次性提交全部幕（数组）。分析完成后优先用这个，把整篇的节与锚点一次演完。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "scenes": {
                            "type": "array",
                            "description": "幕数组，按播放顺序；建议一次性给出全部（通常 10~14 幕）",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "paragraph": {"type": "integer", "description": "段落序号，必须来自段落清单的方括号编号"},
                                    "skill": {
                                        "type": "string",
                                        "enum": sorted(allowed) if allowed is not None else list(SKILL_IDS),
                                        "description": "特效技能 id，只能取枚举值",
                                    },
                                    "tag": {"type": "string", "description": "短标签，2~4 字，如 关键数据 / 硬时限"},
                                    "target": {"type": "string", "description": "要施加特效的原文连续局部片段，4~20 字；不要整段"},
                                    "caption": {"type": "string", "description": "字幕文案，不要照抄整段"},
                                    "why": {"type": "string", "description": "为什么这么配，必须点名解析里的具体结论"},
                                    "intensity": {"type": "number", "description": "强度，0.8~1.3"},
                                    "dur": {"type": "integer", "description": "动效时长 ms，800~2000"},
                                    "hold": {"type": "integer", "description": "停留 ms，300~900"},
                                },
                                "required": ["paragraph", "skill", "tag", "caption", "why"],
                            },
                        }
                    },
                    "required": ["scenes"],
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "add_scene",
                "description": "登记单幕表演（补漏用）；整篇编排请用 add_scenes 一次提交",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "paragraph": {"type": "integer", "description": "段落序号，必须来自段落清单的方括号编号"},
                        "skill": {
                            "type": "string",
                            "enum": sorted(allowed) if allowed is not None else list(SKILL_IDS),
                            "description": "特效技能 id，只能取枚举值（已按客户端渲染能力裁剪）",
                        },
                        "tag": {"type": "string", "description": "这一幕的短标签，2~4 字，如 关键数据 / 硬时限 / 责任主体"},
                        "target": {"type": "string", "description": "要施加特效的原文连续片段；技能不需要落点时留空"},
                        "caption": {"type": "string", "description": "这一幕的字幕文案，不要照抄整段"},
                        "why": {"type": "string", "description": "为什么这么配，必须点名命中的要素"},
                        "intensity": {"type": "number", "description": "强度，0.8~1.3"},
                        "dur": {"type": "integer", "description": "动效时长 ms，800~2000"},
                        "hold": {"type": "integer", "description": "停留 ms，300~900"},
                    },
                    "required": ["paragraph", "skill", "tag", "caption", "why"],
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "finish",
                "description": "编排完成",
                "parameters": {
                    "type": "object",
                    "properties": {"summary": {"type": "string", "description": "本次编排的取舍说明"}},
                    "required": ["summary"],
                },
            },
        },
    ]


@dataclass
class DirectResult:
    scenes: list[dict]
    engine: str
    fixes: list[dict] = field(default_factory=list)
    rejected: list[dict] = field(default_factory=list)
    meta: dict = field(default_factory=dict)

    def to_public(self) -> dict:
        total = sum(s["dur"] + s["hold"] for s in self.scenes)
        return {
            "engine": self.engine,
            "scenes": self.scenes,
            "fixes": self.fixes,
            "rejected": self.rejected,
            "meta": {**self.meta, "totalMs": total, "sceneCount": len(self.scenes)},
        }


def _public_scene(scene: dict) -> dict:
    return {k: v for k, v in scene.items() if not k.startswith("_")}


def _digest(doc: DocModel) -> str:
    lines = []
    for p in doc.paragraphs:
        text = p.text if len(p.text) <= MAX_TEXT_PER_PARA else p.text[:MAX_TEXT_PER_PARA] + "…"
        labels = f"｜标签:{'/'.join(p.labels)}" if p.labels else ""
        lines.append(f"[{p.index}] ({p.kind}){labels} {text}")
    counts = doc.summary()
    head = (
        f"文种：{doc.doc_type}；段落 {counts['paragraphs']} 段；"
        f"数据 {counts['数据']} 项 / 时限 {counts['时限']} 项 / 主体 {counts['主体']} 项 / 风险 {counts['风险']} 项"
    )
    return head + "\n" + "\n".join(lines)


def _exec_add_scene(args: dict, doc: DocModel, collected: list[dict], rejected: list[dict]) -> dict:
    """工具执行体：只做轻校验并立刻回执，重校验统一交给守护层。

    轻校验放在这里，是为了让模型能**当场知道**自己错了（比如 id 拼错），
    而不是等整轮跑完才被静默丢掉。
    """
    try:
        paragraph = int(args.get("paragraph"))
    except (TypeError, ValueError):
        rejected.append({"reason": "paragraph-not-int", "raw": args})
        return {"ok": False, "error": "paragraph 必须是整数编号"}
    if not (0 <= paragraph < len(doc.paragraphs)):
        rejected.append({"reason": "paragraph-out-of-range", "raw": args})
        return {"ok": False, "error": f"paragraph 越界：文档只有 0~{len(doc.paragraphs) - 1} 段"}

    skill = str(args.get("skill") or "").strip()
    if skill not in SKILL_IDS:
        rejected.append({"reason": "unknown-skill", "skill": skill, "raw": args})
        return {"ok": False, "error": f"技能 {skill} 不在目录中", "allowed": list(SKILL_IDS)}

    collected.append(
        {
            "p": paragraph,
            "skill": skill,
            "tag": args.get("tag"),
            "target": args.get("target"),
            "text": args.get("caption") or args.get("text"),
            "why": args.get("why"),
            "intensity": args.get("intensity"),
            "dur": args.get("dur"),
            "hold": args.get("hold"),
        }
    )
    return {"ok": True, "accepted": len(collected)}


def _exec_analyze_document(args: dict, doc: DocModel) -> tuple[dict, dict | None]:
    """阶段一工具执行体：校验结构化理解，返回回执与规范化结果。

    关键校验：anchors 里的 phrase 必须逐字存在于其 paragraph 原文，
    否则阶段二的 target 会建在沙子上（守护层会再清一次，但那叫补救不叫理解）。
    """
    clean = {
        "docType": str(args.get("docType") or "").strip(),
        "headline": str(args.get("headline") or "").strip(),
        "addressee": str(args.get("addressee") or "").strip(),
        "coreMessage": str(args.get("coreMessage") or "").strip(),
        "structure": [],
        "anchors": [],
    }
    struct = args.get("structure")
    if isinstance(struct, list):
        for item in struct[:24]:
            if not isinstance(item, dict):
                continue
            try:
                p = int(item.get("paragraph", -1))
            except (TypeError, ValueError):
                continue
            if not (0 <= p < len(doc.paragraphs)):
                continue
            clean["structure"].append({
                "heading": str(item.get("heading") or "").strip()[:40],
                "paragraph": p,
                "gist": str(item.get("gist") or "").strip()[:160],
                "role": str(item.get("role") or "").strip()[:16],
            })
    anchors = args.get("anchors")
    kept, dropped = 0, 0
    if isinstance(anchors, list):
        for item in anchors[:32]:
            if not isinstance(item, dict):
                continue
            try:
                p = int(item.get("paragraph", -1))
            except (TypeError, ValueError):
                continue
            if not (0 <= p < len(doc.paragraphs)):
                dropped += 1
                continue
            phrase = str(item.get("phrase") or "").strip()
            # 逐字存在才算数：只归一空白，不允许概括性改写
            if not phrase or len(phrase) > 24 or "".join(phrase.split()) not in "".join(doc.text_of(p).split()):
                dropped += 1
                continue
            clean["anchors"].append({
                "paragraph": p,
                "phrase": phrase,
                "kind": str(item.get("kind") or "").strip()[:12],
                "significance": str(item.get("significance") or "").strip()[:160],
            })
            kept += 1

    ok = bool(clean["headline"] and clean["coreMessage"] and clean["structure"] and clean["anchors"])
    ack = {
        "ok": ok,
        "acceptedAnchors": kept,
        "droppedAnchors": dropped,
        "hint": "" if ok else "解析不完整：需要 headline / coreMessage / structure / 至少一个合法 anchor（phrase 必须逐字来自原文）",
    }
    return ack, (clean if ok else None)


def _format_analysis(analysis: dict, doc: DocModel | None = None) -> str:
    """把结构化理解格式化成可读文本，回注给模型做阶段二。

    章节与锚点都带编号（S1/A1）：阶段二的 why 要点名「覆盖 S3」，自查才可执行；
    没有编号时模型只能说「覆盖了各个章节」，等于没自查。
    """
    struct_lines = "\n".join(
        f"S{i} [{s['paragraph']}] {s['heading']}（{s['role']}）：{s['gist']}"
        for i, s in enumerate(analysis.get("structure", []), 1)
    ) or "（无）"
    anchor_lines = "\n".join(
        f"A{i} [{a['paragraph']}] {a['phrase']}｜{a['kind']}｜{a['significance']}"
        for i, a in enumerate(analysis.get("anchors", []), 1)
    ) or "（无）"
    # 幕数上限必须提前告知：模型不知道天花板就会一口气给 20 幕，
    # 多出来的被守护层裁掉——白烧 token，还可能把该演的裁了。
    if doc is not None:
        lo, hi = scene_bounds(doc)
        scene_hint = f"本文档 {len(doc.paragraphs)} 段，建议 {lo}~{hi} 幕，最多 {hi} 幕（超出的会被裁掉）"
    else:
        scene_hint = "幕数以覆盖各章节为准"
    return prompt_store.render(
        "analysis-template",
        docType=analysis.get("docType", ""),
        headline=analysis.get("headline", ""),
        addressee=analysis.get("addressee", ""),
        coreMessage=analysis.get("coreMessage", ""),
        structure=struct_lines,
        anchors=anchor_lines,
        sceneHint=scene_hint,
    )


def _budget_state(analysis: dict | None, collected: list[dict], doc: DocModel) -> dict:
    """每次工具回执里附一份「当前账目」。

    模型分两三批提交时，它看不见自己已经用掉多少额度：实测第二批又上了四个重手法、
    幕数冲到 35，最后被服务端裁到 22 —— 白烧 token，还把它精心排的章节幕裁掉。
    把「已用幕数 / 重手法已用 / 还没覆盖的节」直接摊在回执里，它下一批才会收敛。
    """
    _lo, hi = scene_bounds(doc)
    heavy_used = sum(1 for s in collected if s.get("skill") in HEAVY_SKILLS)
    heavy_cap = 4 if hi >= 18 else 3
    covered = {s.get("p") for s in collected}
    uncovered = [
        f"S{i}"
        for i, s in enumerate((analysis or {}).get("structure", []), 1)
        if s.get("paragraph") not in covered
    ]
    state = {
        "sceneCount": len(collected),
        "sceneBudget": hi,
        "heavyCap": heavy_cap,
        "heavyUsed": heavy_used,
        "heavyLeft": max(0, heavy_cap - heavy_used),
        "uncoveredSections": uncovered[:10],
    }
    hints = []
    if len(collected) > hi:
        hints.append(f"幕数已超预算 {hi}，后提交的会被裁掉；不要再加幕")
    elif len(collected) == hi:
        hints.append(f"幕数已到预算上限 {hi}；只能替换，不要再加")
    if heavy_used >= heavy_cap:
        hints.append(f"重手法（{'/'.join(HEAVY_SKILLS)}）已用满 {heavy_cap} 幕，后续一律换克制手法")
    if hints:
        state["hint"] = "；".join(hints)
    return state


def _missing_sections(analysis: dict | None, collected: list[dict]) -> list[str]:
    """还没被任何一幕覆盖的节（按 S 编号）。"""
    if not analysis:
        return []
    covered_p = {s.get("p") for s in collected}
    return [
        f"S{i} [{s['paragraph']}] {s['heading']}（{s['role']}）"
        for i, s in enumerate(analysis.get("structure", []), 1)
        if s.get("paragraph") not in covered_p
    ]


def _coverage_nudge(analysis: dict | None, collected: list[dict]) -> str:
    """把「还没演的节 / 锚点」摊成一条催办，替代空喊「继续」。

    空喊「继续」时模型只会换个技能把同一条要素再演一遍：幕数涨了，密度没涨，
    观众还是觉得「重点不突出」。这里直接把缺口点名，它才知道该往哪儿使力。
    """
    if not analysis:
        return ""
    covered_anchor = {
        (s.get("p"), (s.get("target") or "").strip()) for s in collected
    }
    miss_sections = _missing_sections(analysis, collected)
    miss_anchors = [
        f"A{i} [{a['paragraph']}]「{a['phrase']}」（{a['kind']}）"
        for i, a in enumerate(analysis.get("anchors", []), 1)
        if (a.get("paragraph"), (a.get("phrase") or "").strip()) not in covered_anchor
    ]
    if not miss_sections and not miss_anchors:
        return prompt_store.get("continue").strip()
    parts = ["还没演到的部分："]
    if miss_sections:
        parts.append("· 未覆盖的节：" + "；".join(miss_sections[:8]))
    if miss_anchors:
        parts.append("· 未落点的锚点：" + "；".join(miss_anchors[:10]))
    parts.append(
        "请用 add_scenes 一次性把这些补上（未覆盖的节必须演到，相邻同角色的小节可合并成一幕；"
        "锚点优先用它的 phrase 做 target），已有要素不要重复演。全都覆盖了再调用 finish。"
    )
    return "\n".join(parts)


def _extract_json(text: str) -> tuple[list[dict], dict | None] | None:
    """从模型文本里挖出 scenes 数组与 analysis；兼容 ```json 包裹与前后废话。"""
    body = (text or "").strip()
    if not body:
        return None
    body = body.removeprefix("```json").removeprefix("```").removesuffix("```").strip()
    start, end = body.find("{"), body.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        data = json.loads(body[start : end + 1])
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    scenes = data.get("scenes")
    if not isinstance(scenes, list):
        return None
    analysis = data.get("analysis") if isinstance(data.get("analysis"), dict) else None
    return [s for s in scenes if isinstance(s, dict)], analysis


class Director:
    def __init__(self, provider: OpenAICompatibleProvider | None = None, model: str = "") -> None:
        self._provider = provider
        self._model = model
        self._provider_reason = ""
        if provider is None:
            provider, reason = create_provider()
            self._provider = provider
            self._provider_reason = reason

    # ---- 对外主入口 ----
    def direct(
        self,
        doc: DocModel,
        role: str = "officer",
        engine: str = "auto",
        capabilities: Capabilities | None = None,
        on_event: EventSink | None = None,
    ) -> DirectResult:
        started = time.perf_counter()
        role = role if role in ROLE_LABEL else "officer"
        # 能力协商必须在任何编排路径之前完成：模型工具 enum、提示词目录、规则候选集
        # 都只拿到可演技能，避免「先编排再丢弃」留下空洞。
        negotiation = negotiate(capabilities)
        _emit(
            on_event, "phase",
            f"能力协商：{len(negotiation.allowed)} 种技能可演"
            + (f"，裁掉 {len(negotiation.drops)} 处客户端画不出的" if negotiation.drops else "，无需裁剪"),
            ms=int((time.perf_counter() - started) * 1000),
        )

        if engine == "rule":
            _emit(on_event, "fallback", "按请求强制走规则导演（不调模型）")
            return self._rule_result(doc, role, started, note="按请求强制使用规则导演", negotiation=negotiation)

        provider = self._provider
        reason = self._provider_reason

        if config.MOCK_LLM:
            provider = OpenAICompatibleProvider(
                provider_id="mock",
                base_url="http://mock.local/v1",
                api_key="mock-key",
                default_model="mock-director",
                transport=FakeTransport([HttpResponse(200, build_mock_response(doc))]),
            )
            reason = ""
            engine = "llm-tools"

        if provider is None:
            _emit(on_event, "fallback", f"模型未就绪，改走规则导演：{reason or '无可用密钥'}")
            return self._rule_result(doc, role, started, note=reason or "模型未就绪", negotiation=negotiation)

        try:
            if engine == "llm-json":
                _emit(on_event, "round", "模型不支持工具调用，改走 JSON 文本协议")
                raw, meta = self._run_json(provider, doc, role, negotiation)
                used_engine = "llm-json"
            else:
                raw, meta = self._run_tools(provider, doc, role, negotiation, on_event)
                used_engine = "llm-tools" if meta.get("toolCalls") else "llm-json"
        except LlmError as exc:
            _emit(on_event, "fallback", f"模型调用失败（{exc.category}），改走规则导演")
            return self._rule_result(doc, role, started, note=f"{exc.category}：{exc.message}", negotiation=negotiation)
        except Exception as exc:  # 模型侧任何意外都不该让演示挂掉
            _emit(on_event, "fallback", f"模型调用异常，改走规则导演：{exc}")
            return self._rule_result(doc, role, started, note=f"模型调用异常：{exc}", negotiation=negotiation)

        if not raw:
            _emit(on_event, "fallback", "模型没有给出任何可用幕，改走规则导演")
            return self._rule_result(doc, role, started, note="模型没有给出任何可用幕，回退规则导演", negotiation=negotiation)

        _emit(on_event, "phase", f"守护层校验：模型提交 {len(raw)} 幕，逐条查技能、段落范围与落点",
              ms=int((time.perf_counter() - started) * 1000))
        guarded = guard_scenes(raw, doc, source=used_engine, negotiation=negotiation)
        guarded = self._augment_if_short(guarded, doc, role, negotiation)
        # 首末幕的骨架放在最后一步做：补幕会按段落序插入，可能把「红头/文号」的轻入场
        # 顶到第一位；这一步把标题揭示提到开局、落款盖章压到收尾（只补缺与改首末）。
        guarded.scenes = enforce_open_close(guarded.scenes, doc, guarded.fixes, negotiation)
        cut = len(raw) - len(guarded.scenes)
        _emit(
            on_event, "guard",
            f"通过 {len(guarded.scenes)} 幕"
            + (f"（提交 {len(raw)} 幕，超预算裁掉 {cut} 幕）" if cut > 0 else "")
            + f" · 自查改 {len(guarded.fixes)} 处 · 退回 {len(guarded.rejected)} 条",
            ms=int((time.perf_counter() - started) * 1000),
        )

        meta = {
            **meta,
            # 本次实际使用的提示词指纹：管理页改完提示词后，
            # 对比这个值就能确认编排真的用了新版本，而不是嘴上说生效。
            "promptHash": prompt_store.fingerprint(prompt_store.get("system")),
            "model": self._model or (provider.default_model if provider else ""),
            "latencyMs": round((time.perf_counter() - started) * 1000),
            "docType": doc.doc_type,
            "negotiation": negotiation.to_public(),
        }
        # 工具层的拒绝（编造技能 / 段落越界）必须并进最终报告，否则被拒的调用就"消失"了，
        # 排查时只能看到「剧本少了一幕」，看不到「为什么少」
        tool_rejected = meta.get("rejectedByTool") or []
        return DirectResult(
            scenes=[_public_scene(s) for s in guarded.scenes],
            engine=used_engine,
            fixes=[f.to_public() for f in guarded.fixes],
            rejected=[*tool_rejected, *guarded.rejected],
            meta=meta,
        )

    # ---- 三条路径 ----
    def _run_tools(
        self,
        provider: OpenAICompatibleProvider,
        doc: DocModel,
        role: str,
        negotiation: Negotiation,
        on_event: EventSink | None = None,
    ) -> tuple[list[dict], dict]:
        messages: list[dict] = [
            {"role": "system", "content": prompt_store.get("system")},
            {
                "role": "user",
                "content": prompt_store.render(
                    "user-frame",
                    role=ROLE_LABEL[role],
                    catalog=catalog_text(set(negotiation.allowed)),
                    digest=_digest(doc),
                    extra=prompt_store.get("analysis-instruction") + "\n\n" + prompt_store.get("tools-extra"),
                ),
            },
        ]
        tools = _tools_schema(set(negotiation.allowed))
        collected: list[dict] = []
        rejected: list[dict] = []
        rounds = 0
        tool_calls_seen = 0
        usage_total = {"promptTokens": 0, "completionTokens": 0, "totalTokens": 0}
        finished = False
        analysis: dict | None = None  # 阶段一的文档理解，阶段二据此编排

        for _ in range(MAX_ROUNDS):
            _emit(on_event, "round", f"第 {rounds + 1} 轮：把原文摘要与可演技能目录发给模型", n=rounds + 1)
            t_round = time.perf_counter()
            result = provider.chat(messages, tools=tools, tool_choice="auto")
            rounds += 1
            tool_calls_seen += len(result.tool_calls)
            for key in usage_total:
                usage_total[key] += result.usage.get(key, 0)
            took = time.perf_counter() - t_round
            _emit(
                on_event, "reply",
                f"模型返回：{len(result.tool_calls)} 个工具调用 · {took:.1f}s"
                + (f" · {result.usage.get('totalTokens')} tokens" if result.usage.get("totalTokens") else ""),
                ms=int(took * 1000),
            )

            if not result.tool_calls:
                _emit(on_event, "reply", "模型没有再调工具，改为一次性交出 JSON")
                parsed = _extract_json(result.content)
                if parsed:
                    json_scenes, json_analysis = parsed
                    collected.extend(json_scenes)
                    if analysis is None and json_analysis:
                        analysis = json_analysis
                break

            messages.append(
                {
                    "role": "assistant",
                    "content": result.content or None,
                    "tool_calls": [
                        {"id": c.id, "type": "function", "function": {"name": c.name, "arguments": c.arguments}}
                        for c in result.tool_calls
                    ],
                }
            )

            for call in result.tool_calls:
                if call.name == "finish":
                    # 还没做阶段一就不许收尾：逼模型先交文档理解
                    if analysis is None:
                        _emit(on_event, "tool", "模型想直接收尾，被拒：还没交文档理解")
                        messages.append({
                            "role": "tool",
                            "tool_call_id": call.id,
                            "content": json.dumps(
                                {"ok": False, "error": "请先调用 analyze_document 提交文档理解，再 finish"},
                                ensure_ascii=False),
                        })
                        continue
                    finished = True
                    _emit(on_event, "tool", f"模型宣布收尾，累计提交 {len(collected)} 幕")
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": call.id,
                            "content": json.dumps({"ok": True, "accepted": len(collected)}, ensure_ascii=False),
                        }
                    )
                    continue
                if call.name == "analyze_document":
                    ack, parsed_analysis = _exec_analyze_document(call.parsed(), doc)
                    if parsed_analysis is not None:
                        secs = parsed_analysis.get("structure") or []
                        anchors = parsed_analysis.get("anchors") or []
                        _emit(
                            on_event, "tool",
                            f"analyze_document → 认定「{parsed_analysis.get('docType') or ack.get('docType') or doc.doc_type}」，"
                            f"切出 {len(secs)} 节、{len(anchors)} 个文字锚点"
                            + (f"（{_brief_list([s.get('heading', '') for s in secs])}）" if secs else ""),
                        )
                    else:
                        _emit(on_event, "tool", f"analyze_document → 被拒：{ack.get('error') or '结构不合法'}")
                    messages.append({
                        "role": "tool",
                        "tool_call_id": call.id,
                        "content": json.dumps(ack, ensure_ascii=False),
                    })
                    if parsed_analysis is not None:
                        analysis = parsed_analysis
                        # 把理解回注成一条 user 消息，并附上阶段二指令；
                        # 模型下一轮就能「看着自己的解析」来编排，理由也才有依据。
                        messages.append({"role": "user", "content": _format_analysis(analysis, doc)})
                    continue
                if call.name not in ("add_scene", "add_scenes"):
                    _emit(on_event, "tool", f"{call.name} → 被拒：未知工具")
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": call.id,
                            "content": json.dumps({"ok": False, "error": f"未知工具 {call.name}"}, ensure_ascii=False),
                        }
                    )
                    continue
                if analysis is None:
                    # 未分析先编排：拒绝并要它先做阶段一，保证「读懂再演」
                    _emit(on_event, "tool", "模型想跳过理解直接编排，被拒：要求先交 analyze_document")
                    rejected.append({"reason": "analysis-first", "raw": call.parsed()})
                    messages.append({
                        "role": "tool",
                        "tool_call_id": call.id,
                        "content": json.dumps(
                            {"ok": False, "error": "请先调用 analyze_document 提交文档理解，再编排"},
                            ensure_ascii=False),
                    })
                    continue
                if call.name == "add_scenes":
                    batch = call.parsed().get("scenes")
                    if not isinstance(batch, list) or not batch:
                        _emit(on_event, "tool", "add_scenes → 被拒：scenes 不是非空数组")
                        ack = {"ok": False, "error": "scenes 必须是非空数组，每项一条幕"}
                    else:
                        accepted, errors = 0, []
                        for item in batch:
                            if not isinstance(item, dict):
                                errors.append("该项不是对象")
                                continue
                            one = _exec_add_scene(item, doc, collected, rejected)
                            if one.get("ok"):
                                accepted += 1
                            else:
                                errors.append(one.get("error") or "未知错误")
                        ack = {"ok": accepted > 0, "accepted": accepted, "total": len(collected)}
                        if errors:
                            ack["errors"] = errors[:5]
                        _emit(
                            on_event, "tool",
                            f"add_scenes → 提交 {len(batch)} 幕，接受 {accepted} 幕，累计 {len(collected)} 幕"
                            + (f"；退回 {len(errors)} 条（{errors[0]}）" if errors else ""),
                        )
                else:
                    ack = _exec_add_scene(call.parsed(), doc, collected, rejected)
                    _emit(
                        on_event, "tool",
                        "add_scene → " + (
                            f"接受这一幕（第 {collected[-1]['p'] + 1} 段），累计 {len(collected)} 幕"
                            if ack.get("ok") and collected else f"被拒：{ack.get('error') or '不合规'}"),
                    )
                # 账目随回执一起给：幕数用到哪儿、重手法剩几次、还有哪几节没演
                ack.update(_budget_state(analysis, collected, doc))
                msgs_budget = ack.get("sceneCount")
                if msgs_budget is not None:
                    gap = ack.get("uncoveredSections") or []
                    _emit(
                        on_event, "budget",
                        f"回执给模型：幕数 {msgs_budget}/{ack.get('sceneBudget')}"
                        f" · 重手法剩 {ack.get('heavyLeft')} 个"
                        + (f" · 未覆盖 {_brief_list(gap)}" if gap else " · 各节已覆盖"),
                    )
                messages.append(
                    {"role": "tool", "tool_call_id": call.id, "content": json.dumps(ack, ensure_ascii=False)}
                )

            # 已收到 finish 就收手；模型主动 finish 说明它认为要素演完了，不再催它凑幕。
            if finished:
                break
            budget = scene_bounds(doc)[1]
            missing = _missing_sections(analysis, collected)
            if len(collected) >= budget:
                # 幕数已到顶但还有节没演：给它一次「换而不是加」的机会。
                # 直接 break 的话，被漏掉的那几章只能靠规则幕兜，观众就是「整章没演」。
                if not missing or rounds >= MAX_ROUNDS:
                    break
                _emit(on_event, "nudge", f"幕数已到上限 {budget}，但还有 {len(missing)} 节没演到，要求换成这些节")
                messages.append({
                    "role": "user",
                    "content": (
                        f"幕数已到上限 {budget}，但还有节没演到：\n· "
                        + "；".join(missing[:8])
                        + "\n请用 add_scenes 提交这些节的幕（每节至少一幕，落点用原文 4~20 字片段）；"
                        "服务端会按段落覆盖保留它们，把同段重复登记、或同一处演两遍的幕裁掉。不要再加新重点。"
                    ),
                })
                continue
            # 催它补齐时不空喊「继续」：把还没演的节/锚点摊开给它看，
            # 否则模型只会把同一条要素换个技能再演一次（重复但不加密度）。
            nudge = _coverage_nudge(analysis, collected) or prompt_store.get("continue").strip()
            if nudge:
                gap = _missing_sections(analysis, collected)
                if gap:
                    _emit(on_event, "nudge", f"催办：还有 {len(gap)} 节没演到（{_brief_list(gap, 2)}），把缺口摊给模型")
                messages.append({"role": "user", "content": nudge})

        return collected, {
            "toolRounds": rounds,
            "toolCalls": tool_calls_seen,
            "usage": usage_total,
            "finished": finished,
            "rejectedByTool": rejected,
            "analysis": analysis,  # 阶段一的语义理解，供前端展示「它先读懂了什么」
        }

    def _run_json(
        self,
        provider: OpenAICompatibleProvider,
        doc: DocModel,
        role: str,
        negotiation: Negotiation,
    ) -> tuple[list[dict], dict]:
        schema = prompt_store.get("json-schema")
        messages = [
            {"role": "system", "content": prompt_store.render(
                "system-json", system=prompt_store.get("system"))},
            {
                "role": "user",
                "content": prompt_store.render(
                    "user-frame",
                    role=ROLE_LABEL[role],
                    catalog=catalog_text(set(negotiation.allowed)),
                    digest=_digest(doc),
                    extra=prompt_store.render("json-extra", schema=schema),
                ),
            },
        ]
        result = provider.chat(messages, temperature=0.3)
        parsed = _extract_json(result.content)
        scenes, analysis = parsed if parsed else ([], None)
        return scenes, {
            "toolRounds": 0,
            "usage": result.usage,
            "finished": bool(scenes),
            "rejectedByTool": [],
            "analysis": analysis,
        }

    def _rule_result(
        self,
        doc: DocModel,
        role: str,
        started: float,
        note: str,
        negotiation: Negotiation | None = None,
    ) -> DirectResult:
        raw = direct_by_rules(doc, role, set(negotiation.allowed) if negotiation else None)
        guarded = guard_scenes(raw, doc, source="rule", negotiation=negotiation)
        return DirectResult(
            scenes=[_public_scene(s) for s in guarded.scenes],
            engine="rule",
            fixes=[f.to_public() for f in guarded.fixes],
            rejected=guarded.rejected,
            meta={
                "model": "",
                "latencyMs": round((time.perf_counter() - started) * 1000),
                "docType": doc.doc_type,
                "fallbackReason": note,
                "negotiation": negotiation.to_public() if negotiation else None,
                "usage": {},
            },
        )

    def _augment_if_short(
        self,
        guarded: Guarded,
        doc: DocModel,
        role: str,
        negotiation: Negotiation | None = None,
    ) -> Guarded:
        """模型给得太少 → 用规则幕兜到「下限」，仅防退化成三幕草台。

        曾经补到按要素密度算的建议值（30 要素→12 幕），结果模型只交 6 幕时，
        剩下 7 幕全是规则模板：幕数看着够了，但一半不是模型演的，落点还停在整段。
        现在规则只保底，想演满得靠模型自己用 add_scenes 批量补齐（阶段二会点名缺口）。
        """
        target = scene_bounds(doc)[0]
        if len(guarded.scenes) >= target:
            return guarded

        existing = {(s["p"], s["skill"]) for s in guarded.scenes}
        additions = [
            r for r in direct_by_rules(doc, role, set(negotiation.allowed) if negotiation else None)
            if (r["p"], r["skill"]) not in existing
        ]
        if not additions:
            return guarded

        merged_raw = [
            {k: v for k, v in s.items() if not k.startswith("_")} for s in guarded.scenes
        ]
        tail = [s for s in merged_raw if s["skill"] == "stamp"]
        merged_raw = [s for s in merged_raw if s["skill"] != "stamp"]
        need = target - len(merged_raw) - len(tail)

        # 补齐的幕按「段落先后」插进已有序列，而不是一股脑追加到末尾：
        # 追加会让第 12 段的幕跑到第 4 段后面，观众看着就是乱序跳读。
        for addition in additions[: max(0, need)]:
            position = next((i for i, s in enumerate(merged_raw) if s["p"] > addition["p"]), len(merged_raw))
            merged_raw.insert(position, addition)
        merged_raw = merged_raw + tail

        reguarded = guard_scenes(merged_raw, doc, source="llm-rule-mix", negotiation=negotiation)
        reguarded.fixes = (
            guarded.fixes
            + reguarded.fixes
            + [
                Fix(
                    max(0, len(reguarded.scenes) - 1),
                    "augment-from-rules",
                    f"模型只给了 {len(guarded.scenes)} 幕，低于下限 {target} 幕，用规则兜底补齐",
                )
            ]
        )
        reguarded.rejected = guarded.rejected + reguarded.rejected
        return reguarded
