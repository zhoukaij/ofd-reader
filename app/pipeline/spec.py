"""编排流程定义：把「AI 怎么一步步想」写成可编辑的数据，而不是写死在代码里。

一条原则贯穿始终：**判断归模型，形状归代码**。
代码只负责三件事 —— 把上一段的产物交给下一段、校验返回的形状、把结果落盘；
「这份文件是什么、该演几幕、每幕演哪几个字」全部由模型在对应阶段决定。

所以这里没有任何按文种、按段落类型写死的分支：
新增一步 = 在 stages 里加一条（名字 + 提示词 + 输出形状），下一段自然就拿到它的产物。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
from datetime import datetime
from pathlib import Path

from .. import config

DEF_DIR = config.ROOT / "pipelines"
DEF_FILE = DEF_DIR / "performance.json"
MAX_PROMPT_LEN = 20_000
MAX_STAGES = 12
ID_RE = re.compile(r"^[a-z][a-z0-9_-]{1,23}$")

KIND_CODE = "code"
KIND_LLM = "llm"

# 每一步能拿到哪些上下文，用名字声明而不是按 id 写死：
# doc = 全文段落与页码；artifacts = 前面每一步的产物；catalog = 技能目录。
# 想给某一步加料（比如把成果物回灌），改这个列表即可，不用动代码。
CONTEXT_TOKENS = ("doc", "artifacts", "catalog")


# ---------------- 默认流程 ----------------
#
# 每一步只解决一个问题，而且给模型留足判断空间：
# 不预设文种清单、不预设幕数公式、不预设"某类内容必须用某个特效"。
# 前一步的结论作为后一步的上下文，模型看到的是自己上一次的判断，而不是一堆规则。

CLASSIFY_PROMPT = """你在读一份中文版式公文。这一步只判断「这是什么文件、它要谁做什么」，不要想特效，也不要复述原文。

按这个顺序想：
1. 文种：看标题、红头、开头与结尾的固定说法（通知、通报、公告、请示、批复、报告、方案、纪要、函、规定……）。标题与实际结构对不上时，以结构为准，并把这件事写进 pitfalls。
2. 体裁：这类文件按什么惯例组织（部署类、告知类、追责类、请示答复类……）。它决定了后面该演哪几段、哪几段可以一句带过。
3. 主题：一句话说清这份文件在讲什么事。不要写成「关于……的通知」，那是复述标题。
4. 读者与目的：谁必须读、读完要做什么。
5. 语气：庄重 / 紧迫 / 警示 / 平稳。这是整场演出的基调。

依据只能来自原文。拿不准就给出候选并说明分歧点，不要为了显得确定而硬套一个文种。

只输出 JSON 对象，不要 markdown，不要解释：
{output}"""

OUTLINE_PROMPT = """把这份文件拆成读者能记住的几块，并标出其中真正改变文件效力的短语。

怎么拆由内容决定，不要按「一段一节」。判断标准只有一条：这一段是否在推进一件独立的事（背景、目标、任务分工、时限要求、责任归属、红线禁令、落款签发）。同一件事跨多段就并成一节；一段里讲了两件事就拆开。
不推进任何事的段落（纯过渡、称呼、程式化铺垫）可以并入相邻节，并在 gist 里说明它只是铺垫。

keypoints 只收两类：
- 删掉它，这份文件的性质或效力会变（硬时限、金额或指标、责任主体、禁止与追责、核心结论）；
- 读者扫过这一句必须停一下的地方。
套话、程序性表述、背景交代，一个都不收。宁可一节 1 个关键点，也不要把整段切成五个短语。

phrase 必须是原文里**逐字存在**的连续片段（4~20 字），不是概括、不是改写。weight 取 0~1，表示它在这份文件里的分量：同一量级的点给同一个数量级，不要全写 0.9。

只输出 JSON 对象，不要 markdown，不要解释：
{output}"""

PLAN_PROMPT = """按结构决定这场演出分几幕、每幕演什么。幕数是判断出来的，不是固定值。

先数章节：正文里每个「一、二、三……」级标题都是一节。**每一节至少安排一幕**——漏掉一整章，观众看完就以为这份文件没写那部分。一节一幕是基准，一节里同时有数据、时限、红线才拆成两幕。

再想清三件事：
- 这份文件有几件事必须让读者记住？
- 它们分布在哪些页、哪些段落？同一页的内容尽量连着演，别让观众来回跳页。
- 读者看完这一遍，应该带走哪 3~5 句？

一条工作原则：幕是「注意力单位」，不是段落单位。一件事可以只演一幕；同一节里有两个必须分开看的重手法，也可以拆两幕。纯过渡、称呼、程式化铺垫不要单独开幕，并到相邻幕里带过。
首幕是标题立题，末幕是落款签发，其余按章节顺序推进，不要跳章。

每幕写清：演哪些段落（paragraphs）、这一幕覆盖哪一节（role / goal 里点名「第几节」）、是否必演（must：章节幕一律 must=true）、给多少时间（ms）。**不要在这里指定特效**，那是下一步的事。
paragraphs 里写的是【文档】每行开头方括号里的段落号（看到 `[7]` 就写 7），不是幕的序号、不是节号。

只输出 JSON 对象，不要 markdown，不要解释：
{output}"""

PERFORM_PROMPT = """按幕规划逐幕决定「怎么演」。演什么、演多久已经定了，这里只解决手法与落点。

**逐幕一一对应**：规划里有几幕，就输出几幕，顺序、段落归属都不许改。漏一幕等于那一章没演。

段落号 p 只有一种合法来源：【文档】每行开头方括号里的编号 `[7]`，或规划里这一幕的 paragraphs。
它不是幕的序号、不是第几节、不是第几页。**别自己数 0、1、2、3**——这是这一步最容易整体错位的地方：
落点句句都对，p 全是序号，整场演出就全落在错的行上。

每一幕做完三件事，然后当场自查：
1. 落点 target：这一幕最该被看见的那几个字，必须是原文里逐字存在的连续片段（4~20 字）。段落很长时不要拿整段当落点——那只是高亮，不是表演；同一段有多处重点，就靠规划拆成多幕，各取一小段。除 stamp / gong / seal4 这类整段技能外，每幕都要给 target。
   自查：把 target 拿回**你写的那个 p 段**里搜一遍，搜不到就是 p 错了，先把 p 改对再往下写。
2. 手法 skill：读者扫到这几个字，该记住什么、被推到什么情绪上？挑最贴的那个。技能目录里的是可选范围，不是必须铺满的清单；同类内容用同一种手法是正常的，别为了「换一个」而挑不贴的。
3. 字幕 text：一句话点出这一幕的看点，不要照抄原文整段。

层级要成套：章节标题全篇同一种手法；数据全篇同款；红线与追责用同一类警示手法；落款只盖一次印。
重手法（blink / shake / glitch / chroma / rotate3d）全篇合计不超过 3 幕且不连排——满篇都在闪、都在抖，读者只觉得吵。
pen / seal4 / ring / beam / gong / ink 是留在纸上的痕迹，只用于「被批阅、被圈定、被签发」的语义，不当普通强调用。

强度与时长沿用规划给的时间预算；规划没给的，按技能的默认量级给，不要动辄几千毫秒。
why 要写清「为什么是这几个字、为什么用这个手法」，能追溯到前面判定出的体裁、这一节的作用，或某个关键点的分量。

只输出 JSON 对象，不要 markdown，不要解释：
{output}"""

DEFAULT_STAGES: list[dict] = [
    {
        "id": "ingest",
        "name": "载入文档",
        "kind": KIND_CODE,
        "enabled": True,
        "desc": "把段落、页码、文本对象整理成后续每一步都能直接用的形状。这一步不调用模型，结果只来自原文。",
        "prompt": "",
        "output": "",
        "required": [],
    },
    {
        "id": "classify",
        "name": "判类型 · 定主题",
        "kind": KIND_LLM,
        "enabled": True,
        "desc": "先回答「这是什么文件」：文种、体裁惯例、主题、读者与目的、语气基调。后面的每一步都建立在这个判断上。",
        "prompt": CLASSIFY_PROMPT,
        "output": (
            '{"docType": "文种", "confidence": 0.0, "genre": "体裁惯例一句话", '
            '"theme": "一句话主题，不要复述标题", "audience": "谁必须读", '
            '"purpose": "读完要做什么", "tone": "庄重/紧迫/警示/平稳", '
            '"pitfalls": "这份文件最容易演砸或误读的地方"}'
        ),
        "required": ["docType", "theme", "purpose"],
        "context": ["doc"],
    },
    {
        "id": "outline",
        "name": "拆结构 · 定关键点",
        "kind": KIND_LLM,
        "enabled": True,
        "desc": "把文件拆成读者能记住的几块，并挑出每块里真正改变文件效力的短语（逐字来自原文，带权重与理由）。",
        "prompt": OUTLINE_PROMPT,
        "output": (
            '{"sections": [{"p": [0], "heading": "这一节叫什么", "gist": "讲了什么", '
            '"role": "背景/目标/任务/时限/责任/红线/落款", '
            '"keypoints": [{"phrase": "原文4~20字", "kind": "数据/时限/主体/风险/结论/做法", '
            '"weight": 0.0, "why": "为什么这个点在这份文件里重要"}]}]}'
        ),
        "required": ["sections"],
        "context": ["doc", "artifacts"],
    },
    {
        "id": "plan",
        "name": "定幕数 · 定每幕演什么",
        "kind": KIND_LLM,
        "enabled": True,
        "desc": "决定这场演出分几幕、每幕覆盖哪些段落、要读者带走什么、给多少时间。到这里还不选特效。",
        "prompt": PLAN_PROMPT,
        "output": (
            '{"sceneCount": 0, "reasoning": "为什么是这个幕数", '
            '"takeaways": ["读者该带走的3~5句"], '
            '"scenes": [{"i": 1, "page": 1, "paragraphs": [0], "role": "这一幕在讲哪件事", '
            '"goal": "这一幕要让读者记住什么", "must": true, "ms": 2000}]}'
        ),
        "required": ["scenes"],
        "context": ["doc", "artifacts"],
    },
    {
        "id": "perform",
        "name": "逐幕编排",
        "kind": KIND_LLM,
        "enabled": True,
        "desc": "按规划逐幕决定手法与落点：用哪个特效、作用在原文哪几个字上、字幕说什么、为什么。",
        "prompt": PERFORM_PROMPT,
        "output": (
            '{"scenes": [{"p": 0, "skill": "技能id", "tag": "4字以内标签", '
            '"target": "原文4~20字或空", "text": "字幕", "why": "为什么这么演", '
            '"intensity": 1.0, "dur": 1200, "hold": 500}]}'
        ),
        "required": ["scenes"],
        "context": ["doc", "artifacts", "catalog"],
    },
    {
        "id": "guard",
        "name": "守护与交付",
        "kind": KIND_CODE,
        "enabled": True,
        "desc": "校验技能与落点、按客户端渲染能力裁剪、生成场景 XML。这一步是代码，不是模型——上台前必须有一个人说不行。",
        "prompt": "",
        "output": "",
        "required": [],
    },
]

DEFAULT_PIPELINE = {
    "id": "performance",
    "name": "公文表演编排",
    "note": "每一步只解决一个问题：判类型 → 定关键点 → 定幕数 → 逐幕编排 → 守护交付。",
    "stages": DEFAULT_STAGES,
}

_lock = threading.RLock()
_cache: dict[str, tuple[int, dict]] = {}


# ---------------- 校验 ----------------


class PipelineError(ValueError):
    """定义不合法。前端拿到的是人话，不是 traceback。"""


def _clean_stage(raw: dict, index: int) -> dict:
    if not isinstance(raw, dict):
        raise PipelineError(f"第 {index + 1} 步不是一个对象")
    sid = str(raw.get("id") or "").strip()
    if not ID_RE.match(sid):
        raise PipelineError(f"第 {index + 1} 步的 id「{sid}」不合法：小写字母开头，只用小写字母、数字、下划线、短横线，2~24 位")
    kind = str(raw.get("kind") or KIND_LLM).strip()
    if kind not in (KIND_CODE, KIND_LLM):
        raise PipelineError(f"第 {index + 1} 步的 kind 只能是 code 或 llm")
    prompt = raw.get("prompt") or ""
    if not isinstance(prompt, str):
        raise PipelineError(f"第 {index + 1} 步的提示词必须是文本")
    if len(prompt) > MAX_PROMPT_LEN:
        raise PipelineError(f"第 {index + 1} 步的提示词太长（上限 {MAX_PROMPT_LEN} 字）")
    output = raw.get("output") or ""
    if not isinstance(output, str):
        raise PipelineError(f"第 {index + 1} 步的输出形状必须是文本")
    required = raw.get("required") or []
    if not isinstance(required, list) or any(not isinstance(r, str) for r in required):
        raise PipelineError(f"第 {index + 1} 步的 required 必须是字符串数组")
    context = raw.get("context")
    if context is None:
        context = ["doc", "artifacts"]
    if not isinstance(context, list) or any(not isinstance(c, str) for c in context):
        raise PipelineError(f"第 {index + 1} 步的 context 必须是字符串数组")
    unknown = [c for c in context if c not in CONTEXT_TOKENS]
    if unknown:
        raise PipelineError(f"第 {index + 1} 步的 context 含未知来源：{'、'.join(unknown)}（可用 {', '.join(CONTEXT_TOKENS)}）")
    if kind == KIND_LLM and not prompt.strip():
        raise PipelineError(f"第 {index + 1} 步是模型步骤，提示词不能为空")
    temperature = raw.get("temperature")
    if temperature is not None:
        try:
            temperature = float(temperature)
        except (TypeError, ValueError):
            raise PipelineError(f"第 {index + 1} 步的 temperature 必须是数字")
        if not 0.0 <= temperature <= 2.0:
            raise PipelineError(f"第 {index + 1} 步的 temperature 必须在 0~2 之间")
    return {
        "id": sid,
        "name": (str(raw.get("name") or sid).strip() or sid)[:40],
        "kind": kind,
        "enabled": bool(raw.get("enabled", True)),
        "desc": str(raw.get("desc") or "").strip()[:400],
        "prompt": prompt,
        "output": output[:4000],
        "required": [r.strip()[:40] for r in required if r.strip()][:12],
        "context": [c for c in context if c in CONTEXT_TOKENS],
        "model": str(raw.get("model") or "").strip()[:80],
        "temperature": temperature,
    }


def normalize(definition: dict) -> dict:
    if not isinstance(definition, dict):
        raise PipelineError("流程定义必须是一个对象")
    stages_raw = definition.get("stages")
    if not isinstance(stages_raw, list) or not stages_raw:
        raise PipelineError("流程至少要有一个步骤")
    if len(stages_raw) > MAX_STAGES:
        raise PipelineError(f"步骤太多（上限 {MAX_STAGES} 步）")
    stages = [_clean_stage(s, i) for i, s in enumerate(stages_raw)]
    seen: set[str] = set()
    for stage in stages:
        if stage["id"] in seen:
            raise PipelineError(f"步骤 id 重复：{stage['id']}")
        seen.add(stage["id"])
    if not any(s["enabled"] for s in stages):
        raise PipelineError("至少要启用一个步骤")
    return {
        "id": "performance",
        "name": str(definition.get("name") or DEFAULT_PIPELINE["name"]).strip()[:40],
        "note": str(definition.get("note") or DEFAULT_PIPELINE["note"]).strip()[:400],
        "stages": stages,
    }


# ---------------- 读写 ----------------


def _defaults() -> dict:
    # 默认定义也走一遍 normalize：否则「没存过文件」时返回的是没补全字段的裸 dict，
    # 前端会发现默认值和已保存值字段不一致（少 context / enabled 之类）。
    return normalize(json.loads(json.dumps(DEFAULT_PIPELINE, ensure_ascii=False)))


def load() -> dict:
    """读当前流程定义。文件不存在或损坏时回落到内置默认，不让管理页打不开。"""
    if not DEF_FILE.exists():
        return _defaults()
    stamp = DEF_FILE.stat().st_mtime_ns
    cached = _cache.get("current")
    if cached and cached[0] == stamp:
        return cached[1]
    try:
        data = normalize(json.loads(DEF_FILE.read_text(encoding="utf-8")))
    except Exception:
        return _defaults()
    with _lock:
        _cache["current"] = (stamp, data)
    return data


def save(definition: dict) -> dict:
    data = normalize(definition)
    DEF_DIR.mkdir(parents=True, exist_ok=True)
    tmp = DEF_FILE.with_name(DEF_FILE.name + ".tmp")
    with _lock:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, DEF_FILE)
        _cache.pop("current", None)
    return data


def reset() -> dict:
    if DEF_FILE.exists():
        with _lock:
            DEF_FILE.unlink()
            _cache.pop("current", None)
    return load()


def fingerprint(definition: dict | None = None) -> str:
    data = definition or load()
    payload = json.dumps(
        [{k: s.get(k) for k in ("id", "kind", "enabled", "prompt", "output", "required")} for s in data["stages"]],
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]


def describe() -> dict:
    data = load()
    return {
        **data,
        "fingerprint": fingerprint(data),
        "file": str(DEF_FILE.relative_to(config.ROOT)).replace("\\", "/") if DEF_FILE.exists() else "",
        "loadedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "defaults": _defaults(),
    }
