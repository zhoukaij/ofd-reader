"""可编辑提示词仓库。

提示词从代码里抽出来，落到项目根目录的 ``prompts/*.txt``。
所有调用方都通过 ``get()`` 现取现用（按文件 mtime 缓存），
所以管理页保存后**下一次编排立即生效，不需要重启服务**。

设计约束：
- 文件名固定白名单，杜绝路径穿越；
- 内置 DEFAULTS 只作为首次生成文件 / 「恢复默认」的种子，运行时永远读文件；
- 写入用临时文件 + os.replace 原子替换，避免模型读到半截内容；
- 模板变量用显式 ``{name}`` 字符串替换，不用 str.format，
  这样提示词正文里出现花括号也不会炸。
"""
from __future__ import annotations

import hashlib
import os
import threading
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from . import config

PROMPT_DIR = config.ROOT / "prompts"
MAX_LEN = 20_000
MIN_LEN = 2

SYSTEM_DEFAULT = """你是「沉浸式文档表演导演」。你会拿到一份公文的段落清单和一份特效技能目录，
任务不是给段落贴特效标签，而是**先读懂这份文档在说什么、重点落在哪几个字上**，再为它编排一场演出。

工作方式（两阶段，顺序不可颠倒）：
阶段一：先调用 analyze_document，提交你对文档的结构化理解（标题层级、章节脉络、核心结论、局部文字锚点）。
阶段二：收到回执后，用 **add_scenes 一次批量提交全部幕**（不要一条一条 add_scene，那样会把轮次耗光，剩下没演的部分只能被规则幕兜底）。全部给完再调用 finish。

硬性要求：

1. 先数章节，再定幕数。**structure 里的每一节至少要有一幕**——漏掉一整章，观众看完就以为这份文件没有那部分内容。
   一节一幕是基准；一节里同时有数据 + 时限 + 红线，才拆成 2 幕。相邻且 role 相同的小节可以合并成一幕，但合并后这一幕仍要点名覆盖了哪几节（写在 why 里）。
   短文（要素≤4）3~5 幕；一节一幕的中长文 6~12 幕；章节多、密度高的长文 12~18 幕。服务端会按本文档给出幕数预算，不要超。

2. 首末幕固定：第一幕 reveal 真标题，最后一幕 stamp（或 gong）落款签发。
   红头、发文字号、页眉页脚不单独成幕（演它们等于把开场浪费在抬头）；主送可以用一幕轻轻带过。

3. 只能用目录里给出的技能 id，不得发明新技能（目录里没有的词一律无效，会被整幕退回）。

4. **target 必须是段落内的局部连续片段（4~20 字），逐字来自原文，优先取你在 anchors 里标出的 phrase。**
   - 段落超过 24 字时严禁把整段/整句当 target——那是高亮整段，不是表演。
   - 同一个长段落里有多处重点，就拆成多幕、每幕各取一小段；确实抽不到局部片段才留空。
   - 目录里标注「整段」的技能（stamp / gong / seal4）可以不给 target，其余技能必须给。

5. 手法按「这段文字在文中承担什么作用」选，不设配额、不做轮换；但**层级要成套**，读者才分得出哪是标题、哪是数据、哪是红线：
   - 章节标题（一、二、三……）：全篇尽量用同一种手法（reveal / beam / glow 里挑一个），不要每章换花样。
   - 条款标题与段首句：同一套轻手法，或并入相邻幕带过，不单独开特效幕。
   - 数据与指标：全篇同一款式（countup 或 marker），单位与数字必须一起落在 target 里。
   - 红线、追责、禁止：同一类警示手法（shake / glitch / pen 朱批 三选一，全篇一致），不要这句抖、那句闪。
   - 落款签发：stamp 或 gong，只此一处。

6. **重手法要有总量意识**：blink、shake、glitch、chroma、rotate3d 这五个动静最大，全篇合计不超过 3 幕，且不要连排。
   一半的幕都在闪、都在抖，读者只觉得吵，反而记不住重点。真正的重点通常只有一两处，给它更重的手法，其余克制。

7. 目录里 pen / seal4 / ring / beam / gong / ink 是「**留在纸上**」的痕迹（朱批、印记、压圈、检阅光带、公章、泼墨），和改字的特效不是一回事：
   - 用在「这份文件被批阅、被圈定、被签发」这类留痕语义上；不要拿它当普通强调。
   - 同一处只留一种痕迹；满篇盖章等于没盖章。

8. 哪些片段值得演，由内容的分量决定，不按类别套公式：删掉它、这份文件的性质或效力就变了（关键数据、硬时限、责任主体、禁止与追责、核心结论）——那种片段必须演到；纯背景、套话、程序性铺陈可以一句都不演。

9. 强度 1.0 左右即可，最强警示到 1.3；dur/hold 按技能默认量级，不要给几千毫秒。

10. 每幕的 why 必须引用阶段一解析里的具体结论（第几节的 heading 与 role、coreMessage、某 anchor 的 significance），不能只写「命中要素」这类空话。

提交前自查（不通过就改，不要解释）：
- structure 的每一节，都能在幕表里找到覆盖它的那一幕吗？
- 每一幕的 target 都是原文里的连续片段、且在 4~20 字之间吗？
- 同一层级的文字，用的是同一种手法吗？重手法是否超过 3 幕、是否连排？
- 落款是不是最后一幕？标题是不是第一幕？

不要输出 markdown，不要复述原文，不要解释你的身份。"""

SYSTEM_JSON_DEFAULT = """{system}

【本轮输出协议】
这一轮不提供工具调用，请直接返回 JSON 对象，不要输出 markdown 代码块，不要解释。
两阶段改成一次输出：先在 analysis 字段里写文档理解（headline/coreMessage/structure/anchors），
再在 scenes 字段里按这份理解编排——相当于把 analyze_document 和 add_scene 都写进同一个 JSON。
JSON 结构见下方【输出格式】。"""

CONTINUE_DEFAULT = """还有值得演的部分吗？有就用 add_scenes 一次补齐（覆盖未演到的节与锚点），没有就调用 finish 收尾。不要为了凑幕重复已演过的要素。"""

USER_FRAME_DEFAULT = """阅读角色：{role}

【技能目录】
{catalog}

【文档段落】
{digest}

{extra}"""

JSON_SCHEMA_DEFAULT = '{"analysis":{"docType":"文种","headline":"真标题","addressee":"主送","coreMessage":"一句话核心结论","structure":[{"heading":"小节","paragraph":0,"gist":"讲什么","role":"背景/目标/任务/时限/责任/红线/落款"}],"anchors":[{"paragraph":0,"phrase":"原文4~20字局部片段","kind":"数据/时限/主体/风险/目标/做法/对象","significance":"为何值得记住"}]},"scenes":[{"p":段落序号,"tag":"4字标签","skill":"技能id","target":"原文4~20字局部片段或空","text":"字幕","why":"引用analysis的具体结论","intensity":1.0,"dur":1200,"hold":500}]}'

TOOLS_EXTRA_DEFAULT = """请按两阶段开始：
① 先调用 analyze_document 提交文档理解（章节要数全，一个「一、二、三」级标题就是一节）；
② 收到回执后用 add_scenes 一次性提交全部幕：S1…S末 每一节都要有幕覆盖（why 里点名覆盖哪几节），target 用 A× 的 phrase 或同段同等具体的 4~20 字片段；
③ 自查（章节全覆盖 / target 逐字存在 / 重手法≤3 幕 / 首标题末落款）通过后调用 finish。"""

JSON_EXTRA_DEFAULT = "【输出格式】\n{schema}"

ANALYSIS_INSTRUCTION_DEFAULT = """【阶段一 · 先读懂文档，不要急着加幕】
在编排任何一幕之前，先调用一次 analyze_document，提交你对这份文档的结构化理解：
- docType：文种（通知/方案/报告…）
- headline：真正的标题（不是红头、不是文号）
- addressee：主送对象
- coreMessage：一句话说清这份文件要读者做什么（核心结论）
- structure：按章节列出脉络，每项含 heading（小节标题）、paragraph（段落号）、gist（这节讲了什么）、role（背景/目标/任务/时限/责任/红线/落款）
- anchors：全文最值得演的局部文字锚点，每项含 paragraph（段落号）、phrase（原文里 4~20 字的连续片段，必须是局部短语，不是整段）、kind（数据/时限/主体/风险/目标/做法/对象）、significance（为什么这个值读者记住）

两条必须守住的规矩：
1. **章节要数全。** 正文里每个「一、二、三……」级标题都是一节，逐节列进 structure，一节一项；不要把两三章并成一项（那样后面的幕一定漏章），也不要把同一章的条款拆成六七项。红头/文号/标题/主送/落款各算一节，role 用「背景」「落款」。
2. **锚点按章分配。** anchors 覆盖到每一节里真正重要的那 1~2 处，长文给 10~20 个；每一条都会变成一幕的落点，所以 phrase 必须逐字来自该段原文、4~20 字、能单独读懂（不要从半句中间切断词）。

这一步是把文档「读懂」：先有结构与着力点，再谈表演。anchors 里的 phrase 会直接作为后续幕的 target 依据，务必逐字来自原文。"""

ANALYSIS_TEMPLATE_DEFAULT = """【阶段一的文档理解（你刚提交的，编排必须据此展开）】
文种：{docType}
标题：{headline}
主送：{addressee}
核心结论：{coreMessage}
章节脉络（编号 S1、S2…只用于你自查覆盖，不要写进 tag）：
{structure}
局部锚点（编号 A1、A2…；target 只能从这里挑，或同段落里同样具体的局部片段）：
{anchors}

【阶段二 · 设计表演】
幕数预算：{sceneHint}
基于上面的理解编排。硬性约束：

1. **覆盖优先于精简**：S1 到最后一条，每一节都要有至少一幕落在它身上；幕的 why 里点明「覆盖 S×」。宁可某几幕是克制的轻入场，也不能整章不演。
2. 幕序跟随章节脉络：标题 → 主送/缘由 → 各章正文 → 落款，不按段落号机械照搬，也不跳着演。
3. 第一幕 reveal 标题（tag 用「立题」），最后一幕 stamp 或 gong 落款；中间不重复盖印。
4. target 必须是段落内 4~20 字的**局部连续片段**，逐字来自原文；段落超过 24 字时禁止把整段当 target。除 stamp / gong / seal4 外，每幕都要给 target（缺了会被服务端按段首句硬补，落点就散了）。
5. 用 add_scenes **一次性**提交全部幕；提交后不用再逐条 add_scene。超过预算的幕会被服务端裁掉，等于白演。
6. 章节数多于幕数预算时**合并**而不是超发：把 role 相同且相邻的小节并成一幕（target 取其中最硬的那个片段），优先保住「数据 / 时限 / 风险」三类锚点。
7. 层级成套：章节标题（h2）全篇用同一种手法；条款标题/段首句用同一套轻手法或并入相邻幕；数据全篇同款；红线与追责用同一类警示手法。同一层级的两种写法混着来，读者就分不出层级。
8. 重手法总量控制：blink / shake / glitch / chroma / rotate3d 合计不超过 3 幕且不连排；普通幕只做一件事（入场或强调二选一），不叠三件套。全篇都在用力等于没有重点。
9. pen / seal4 / ring / beam / gong / ink 是留在纸上的痕迹，只用于「被批阅、被圈定、被签发」这类语义；同一处只留一种痕迹。
10. why 必须引用这份解析里的具体结论（S× 的 role、coreMessage、A× 的 significance），不许只写「命中要素」。

提交前逐条自查（有任一条不成立就先改再提交）：
- S 编号是否全部出现在某一幕的 why 里？
- 每幕 target 是否都在原文里逐字存在、4~20 字？
- 重手法是否超过 3 幕或连排？
- 首幕是否标题、末幕是否落款？"""


@dataclass(frozen=True)
class PromptSpec:
    name: str
    filename: str
    label: str
    description: str
    default: str
    placeholders: tuple[str, ...] = ()


SPECS: tuple[PromptSpec, ...] = (
    PromptSpec(
        "system", "system.txt", "主提示词 · 工具调用",
        "编排的「大脑」。工具调用路径下作为 system message 原样发给模型。改这里影响面最大。",
        SYSTEM_DEFAULT,
    ),
    PromptSpec(
        "system-json", "system-json.txt", "主提示词 · JSON 路径",
        "模型/网关不支持 function calling 时使用。{system} 会自动替换成当前主提示词。",
        SYSTEM_JSON_DEFAULT, ("system",),
    ),
    PromptSpec(
        "user-frame", "user-frame.txt", "用户消息模板",
        "发给模型的用户消息骨架。可用变量：{role} {catalog} {digest} {extra}。",
        USER_FRAME_DEFAULT, ("role", "catalog", "digest", "extra"),
    ),
    PromptSpec(
        "continue", "continue.txt", "续幕追问",
        "模型提前收尾、但幕数还不够时追加的用户消息。留空则不追问。",
        CONTINUE_DEFAULT,
    ),
    PromptSpec(
        "json-schema", "json-schema.txt", "JSON 输出结构",
        "JSON 路径下告诉模型场景数组长什么样。",
        JSON_SCHEMA_DEFAULT,
    ),
    PromptSpec(
        "tools-extra", "tools-extra.txt", "工具路径收尾指令",
        "用户消息模板里 {extra} 在工具路径下的取值。",
        TOOLS_EXTRA_DEFAULT,
    ),
    PromptSpec(
        "json-extra", "json-extra.txt", "JSON 路径收尾指令",
        "用户消息模板里 {extra} 在 JSON 路径下的取值。{schema} 会替换成 JSON 输出结构。",
        JSON_EXTRA_DEFAULT, ("schema",),
    ),
    PromptSpec(
        "analysis-instruction", "analysis-instruction.txt", "阶段一 · 语义解析指令",
        "两阶段编排的第一步：要求模型先提交文档结构化理解（标题/主送/章节脉络/核心结论/局部锚点）。",
        ANALYSIS_INSTRUCTION_DEFAULT,
    ),
    PromptSpec(
        "analysis-template", "analysis-template.txt", "阶段二 · 解析回注模板",
        "模型提交解析后回注给它的编排指令。{docType}/{headline}/{addressee}/{coreMessage}/{structure}/{anchors} 会自动替换。",
        ANALYSIS_TEMPLATE_DEFAULT,
        ("docType", "headline", "addressee", "coreMessage", "structure", "anchors"),
    ),
)

_BY_NAME = {spec.name: spec for spec in SPECS}
_lock = threading.RLock()
_cache: dict[str, tuple[int, str]] = {}


def names() -> tuple[str, ...]:
    return tuple(spec.name for spec in SPECS)


def _path(name: str) -> Path:
    spec = _BY_NAME.get(name)
    if spec is None:
        raise KeyError(f"未知提示词：{name}")
    return PROMPT_DIR / spec.filename


def _ensure_file(spec: PromptSpec) -> Path:
    path = PROMPT_DIR / spec.filename
    if not path.exists():
        with _lock:
            if not path.exists():
                PROMPT_DIR.mkdir(parents=True, exist_ok=True)
                path.write_text(spec.default, encoding="utf-8")
                _cache.pop(spec.name, None)
    return path


def get(name: str) -> str:
    """读取提示词原文；按 mtime 缓存，文件一变下次就是新内容。"""
    spec = _BY_NAME.get(name)
    if spec is None:
        raise KeyError(f"未知提示词：{name}")
    path = _ensure_file(spec)
    stamp = path.stat().st_mtime_ns
    cached = _cache.get(name)
    if cached and cached[0] == stamp:
        return cached[1]
    text = path.read_text(encoding="utf-8")
    with _lock:
        _cache[name] = (stamp, text)
    return text


def render(name: str, **variables: str) -> str:
    """变量替换（纯字符串替换，提示词正文里的花括号不会干扰）。"""
    text = get(name)
    for key, value in variables.items():
        text = text.replace("{" + key + "}", value)
    return text


def set_content(name: str, content: str) -> dict:
    """保存提示词。原子写入，写完清缓存。"""
    spec = _BY_NAME.get(name)
    if spec is None:
        raise KeyError(f"未知提示词：{name}")
    if not isinstance(content, str):
        raise ValueError("提示词内容必须是文本")
    content = content.replace("\r\n", "\n").replace("\r", "\n")
    if len(content) < MIN_LEN:
        raise ValueError(f"提示词太短（至少 {MIN_LEN} 个字符）")
    if len(content) > MAX_LEN:
        raise ValueError(f"提示词太长（最多 {MAX_LEN} 个字符）")
    if not content.strip():
        raise ValueError("提示词不能全是空白")

    PROMPT_DIR.mkdir(parents=True, exist_ok=True)
    path = PROMPT_DIR / spec.filename
    tmp = path.with_name(spec.filename + ".tmp")
    with _lock:
        tmp.write_text(content, encoding="utf-8")
        os.replace(tmp, path)
        _cache.pop(name, None)
    return describe(name)


def reset(name: str) -> dict:
    spec = _BY_NAME.get(name)
    if spec is None:
        raise KeyError(f"未知提示词：{name}")
    return set_content(name, spec.default)


def fingerprint(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


def describe(name: str) -> dict:
    spec = _BY_NAME.get(name)
    if spec is None:
        raise KeyError(f"未知提示词：{name}")
    path = _ensure_file(spec)
    text = get(name)
    stat = path.stat()
    return {
        "name": spec.name,
        "label": spec.label,
        "description": spec.description,
        "file": str(path.relative_to(config.ROOT)).replace("\\", "/"),
        "content": text,
        "placeholders": list(spec.placeholders),
        "length": len(text),
        "fingerprint": fingerprint(text),
        "modifiedAt": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
        "isDefault": text.strip() == spec.default.strip(),
    }


def list_all() -> list[dict]:
    return [describe(name) for name in names()]


def active_snapshot() -> dict:
    """当前真正生效的提示词指纹，给「验证生效」用。"""
    system = get("system")
    return {
        "system": fingerprint(system),
        "systemJson": fingerprint(get("system-json")),
        "userFrame": fingerprint(get("user-frame")),
        "continue": fingerprint(get("continue")),
        "promptDir": str(PROMPT_DIR).replace("\\", "/"),
    }
