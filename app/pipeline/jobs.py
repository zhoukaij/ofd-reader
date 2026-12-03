"""任务（Job）与逐段执行器。

一个 Job 就是一次编排的完整现场：文档、每一步的产物、每一步的耗时与用量。
每一步**单独执行、单独落盘、可单独重跑**，这是它和「一次对话跑完整篇」最大的区别：
- 上一段的产物是下一段唯一的输入，模型看不到自己没写过的东西；
- 改完某一段的产物，从下一段接着跑即可，不必重烧前面几次调用；
- 任何一段失败，前面已经跑好的结论都还在，不会被一个 500 抹掉。

代码在这里只做三件事：拼上下文、校验形状、落盘。
「是什么文件、演几幕、用哪个手法」全部由模型在对应阶段决定 —— 这里没有按文种或段落类型写死的分支。
"""
from __future__ import annotations

import hashlib
import json
import re
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from .. import config
from ..llm.factory import create_provider
from ..llm.provider import LlmError, OpenAICompatibleProvider
from ..skills.capabilities import Capabilities, negotiate
from ..skills.guard import enforce_open_close, guard_scenes
from ..skills.registry import catalog_text
from .document import DocModel, build_document
from .spec import KIND_CODE, KIND_LLM, fingerprint as spec_fingerprint, load as load_definition
from .xml import build_xml

JOBS_DIR = config.ROOT / "var" / "jobs"
MAX_JOBS = 40            # 本地工作台，只保留最近这些现场
CONTEXT_CHAR_BUDGET = 9000   # 单个产物块回灌上限，防止上一段啰嗦把这一段的窗口吃掉
DOC_CHAR_BUDGET = 12000


class JobError(RuntimeError):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


# ---------------- 小工具 ----------------


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _job_dir(job_id: str) -> Path:
    if not re.fullmatch(r"[0-9A-Za-z_-]{6,40}", job_id or ""):
        raise JobError("任务 id 不合法", 404)
    return JOBS_DIR / job_id


def _read_json(path: Path, default: Any = None) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _strip_fence(text: str) -> str:
    body = (text or "").strip()
    if body.startswith("```"):
        body = body.split("\n", 1)[1] if "\n" in body else body
        if body.rstrip().endswith("```"):
            body = body.rstrip()[:-3]
    return body.strip()


def extract_json_object(text: str) -> dict | None:
    """从模型返回里挖出第一个完整 JSON 对象。

    不用「取第一个 { 到最后一个 }」那种粗暴做法：模型常在 JSON 后面附一段解释，
    里面也有花括号，粗暴截取会直接解析失败。这里按花括号深度扫描，并跳过字符串内的括号。
    """
    body = _strip_fence(text)
    start = body.find("{")
    while start >= 0:
        depth = 0
        in_str = False
        escape = False
        for i in range(start, len(body)):
            ch = body[i]
            if in_str:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    try:
                        value = json.loads(body[start : i + 1])
                    except Exception:
                        break
                    if isinstance(value, dict):
                        return value
                    break
        start = body.find("{", start + 1)
    return None


def _page_map(doc: DocModel) -> dict[int, int]:
    pages: dict[int, int] = {}
    for obj in doc.text_objects:
        if obj.para is not None and obj.para not in pages:
            pages[obj.para] = obj.page
    return pages


def _doc_digest(doc: DocModel) -> str:
    pages = _page_map(doc)
    lines = []
    for p in doc.paragraphs:
        text = p.text if len(p.text) <= 220 else p.text[:220] + "…"
        labels = f"｜{'/'.join(p.labels)}" if p.labels else ""
        lines.append(f"[{p.index}] p{pages.get(p.index, 1)} ({p.kind}){labels} {text}")
    body = "\n".join(lines)
    if len(body) > DOC_CHAR_BUDGET:
        body = body[:DOC_CHAR_BUDGET] + "\n…（后略）"
    # 文种故意不写进来：规则猜的「通知/通用文书」会把模型往框里带，判断应当由这一段的模型自己做。
    return f"共 {len(doc.paragraphs)} 段（方括号是段落号，p 后是页码）：\n{body}"


def _short(value: Any, budget: int = CONTEXT_CHAR_BUDGET) -> str:
    text = json.dumps(value, ensure_ascii=False, indent=1)
    if len(text) <= budget:
        return text
    return text[:budget] + f"\n…（已截断，原 {len(text)} 字）"


def _context_for(stage: dict, stages: list[dict], artifacts: dict[str, dict], doc: DocModel) -> str:
    """按 stage["context"] 声明拼上下文。

    没有按 stage id 写分支：想知道某一步拿到什么，看它的 context 字段就够了。
    """
    blocks: list[str] = []
    tokens = stage.get("context") or ["doc"]
    if "doc" in tokens:
        blocks.append("【文档】\n" + _doc_digest(doc))
    if "artifacts" in tokens:
        for prev in stages:
            if prev["id"] == stage["id"]:
                break
            if not prev["enabled"] or prev["kind"] != KIND_LLM:
                continue
            art = artifacts.get(prev["id"])
            if art:
                blocks.append(f"【前一步产物 · {prev['name']}】\n{_short(art)}")
    if "catalog" in tokens:
        blocks.append("【可选手法（技能目录）】\n" + catalog_text(None))
    return "\n\n".join(blocks)


def _check_shape(stage: dict, data: dict) -> str:
    """只校验形状，不评判内容。返回空串表示通过，否则是给模型看的人话。"""
    missing = []
    for key in stage.get("required") or []:
        value = data.get(key)
        if value in (None, "", [], {}):
            missing.append(key)
    if not missing:
        return ""
    return f"缺少或为空：{'、'.join(missing)}。请按约定的 JSON 形状补齐后重新输出整个对象。"


# ---------------- Job 存取 ----------------


def _save_job(job: dict) -> dict:
    job["updatedAt"] = _now()
    _write_json(_job_dir(job["id"]) / "job.json", job)
    return job


def _load_job(job_id: str) -> dict:
    path = _job_dir(job_id) / "job.json"
    job = _read_json(path)
    if not job:
        raise JobError("任务不存在或已过期", 404)
    return job


def _artifact_path(job_id: str, stage_id: str) -> Path:
    return _job_dir(job_id) / "artifacts" / f"{stage_id}.json"


def get_artifact(job_id: str, stage_id: str) -> dict | None:
    return _read_json(_artifact_path(job_id, stage_id))


def set_artifact(job_id: str, stage_id: str, data: dict) -> dict:
    job = _load_job(job_id)
    stages = load_definition()["stages"]
    if stage_id not in {s["id"] for s in stages}:
        raise JobError(f"流程里没有这一步：{stage_id}", 404)
    if not isinstance(data, dict):
        raise JobError("产物必须是 JSON 对象", 422)
    _write_json(_artifact_path(job_id, stage_id), data)
    job.setdefault("stages", {}).setdefault(stage_id, {}).update(
        {"status": "edited", "editedAt": _now(), "error": "", "latencyMs": 0}
    )
    _save_job(job)
    return job


def rebuild_doc(job: dict) -> DocModel:
    doc_public = job.get("doc") or {}
    return build_document(
        [{"k": p.get("kind", "body"), "t": p.get("text", "")} for p in doc_public.get("paragraphs", [])],
        doc_id=doc_public.get("docId", job.get("docId") or job["id"]),
        declared_type=doc_public.get("docType", ""),
        text_objects=[
            {"id": o.get("id"), "text": o.get("text"), "page": o.get("page"), "para": o.get("para")}
            for o in doc_public.get("textObjects", [])
        ],
    )


def create_job(payload: dict) -> dict:
    """建一个编排现场：把文档整理成 DocModel 并落盘，同时把「载入」这一步跑掉。"""
    paragraphs = payload.get("paragraphs") or []
    text = payload.get("text") or ""
    doc_id = payload.get("docId") or "doc"
    try:
        doc = build_document(
            paragraphs,
            raw_text=text,
            doc_id=doc_id,
            declared_type=payload.get("docType") or "",
            text_objects=payload.get("textObjects") or [],
        )
    except ValueError as exc:
        raise JobError(str(exc), 422) from exc

    digest_seed = json.dumps([p.text for p in doc.paragraphs], ensure_ascii=False)
    # 后缀必须带随机量：只用「时间戳+文本哈希」时，同一秒内载入同一份文档两次会撞 id，
    # 第二次任务直接复用上一次的目录和产物 —— 表现就是「新任务一建出来就全跑完了」。
    job_id = datetime.now().strftime("%m%d%H%M%S") + "-" + hashlib.sha1(
        (digest_seed + uuid.uuid4().hex).encode()
    ).hexdigest()[:6]
    job = {
        "id": job_id,
        "docId": doc_id,
        "title": next((p.text for p in doc.paragraphs if p.kind == "title"), doc.paragraphs[0].text)[:60],
        "createdAt": _now(),
        "updatedAt": _now(),
        "role": payload.get("role") or "officer",
        "capabilities": payload.get("capabilities") or None,
        "doc": doc.to_public(),
        "pipelineFingerprint": spec_fingerprint(),
        "stages": {},
    }
    _job_dir(job_id).mkdir(parents=True, exist_ok=True)
    _save_job(job)

    # 「载入」是 code 段：确定性产物，建任务时就落好，后面每段都能直接读
    pages = _page_map(doc)
    ingest = {
        "paragraphCount": len(doc.paragraphs),
        "pageCount": max([pages.get(p.index, 1) for p in doc.paragraphs] or [1]),
        "textObjectCount": len(doc.text_objects),
        "hasTextObjects": bool(doc.text_objects),
        "paragraphs": [
            {
                "index": p.index,
                "page": pages.get(p.index, 1),
                "kind": p.kind,
                "text": p.text,
                "labels": p.labels,
            }
            for p in doc.paragraphs
        ],
        "elements": doc.summary(),
    }
    _write_json(_artifact_path(job_id, "ingest"), ingest)
    job["stages"]["ingest"] = {"status": "done", "latencyMs": 0, "usage": {}, "at": _now(), "error": ""}
    _save_job(job)
    try:
        _prune()
    except (Exception, SystemExit):
        # 连遍历目录都失败也一样：历史任务清不掉只是占磁盘，不该影响这次建任务
        pass
    return job


def list_jobs(limit: int = 20) -> list[dict]:
    if not JOBS_DIR.exists():
        return []
    items = []
    for path in sorted(JOBS_DIR.iterdir(), reverse=True):
        if not path.is_dir():
            continue
        job = _read_json(path / "job.json")
        if not job:
            continue
        items.append(
            {
                "id": job["id"],
                "title": job.get("title", ""),
                "createdAt": job.get("createdAt", ""),
                "updatedAt": job.get("updatedAt", ""),
                "doneStages": sum(1 for s in (job.get("stages") or {}).values() if s.get("status") in ("done", "edited")),
            }
        )
    return items[:limit]


def get_job(job_id: str) -> dict:
    job = _load_job(job_id)
    definition = load_definition()
    artifacts: dict[str, dict] = {}
    for stage in definition["stages"]:
        art = get_artifact(job_id, stage["id"])
        if art is not None:
            artifacts[stage["id"]] = art
    raw = {}
    for stage in definition["stages"]:
        raw_path = _job_dir(job_id) / "artifacts" / f"{stage['id']}.raw.txt"
        if raw_path.exists():
            raw[stage["id"]] = raw_path.read_text(encoding="utf-8", errors="replace")[:8000]
    return {
        **job,
        "definition": definition,
        "artifacts": artifacts,
        "raw": raw,
        "xml": _read_xml(job_id),
    }


def _read_xml(job_id: str) -> str:
    path = _job_dir(job_id) / "output" / "scene.xml"
    try:
        return path.read_text(encoding="utf-8")
    except Exception:
        return ""


def _prune() -> None:
    """按数量裁剪历史任务目录。

    这是收尾动作，不是业务动作 —— 它删不掉（沙箱的批量删除保护、Windows 上被占用、
    权限不足）也绝不能让「建任务」跟着 500。踩过一次：沙箱在删到第 50 个文件时
    直接 SystemExit(1)，而 SystemExit 不是 Exception 的子类，逐条 except Exception
    兜不住，于是整个请求挂掉。
    """
    if not JOBS_DIR.exists():
        return
    dirs = [p for p in sorted(JOBS_DIR.iterdir(), reverse=True) if p.is_dir()]
    for old in dirs[MAX_JOBS:]:
        for child in sorted(old.rglob("*"), reverse=True):
            try:
                child.unlink() if child.is_file() else child.rmdir()
            except (Exception, SystemExit):
                pass
        try:
            old.rmdir()
        except (Exception, SystemExit):
            pass


# ---------------- 执行 ----------------


def _provider_for(stage: dict) -> OpenAICompatibleProvider:
    provider, reason = create_provider()
    if provider is None:
        raise JobError(f"模型未就绪：{reason}", 503)
    if stage.get("model"):
        provider.default_model = stage["model"]
    return provider


def _stage_mock(stage: dict, doc: DocModel) -> str:
    """MOCK_LLM=1 时用的假模型：按阶段 id 给出一份形状正确的 JSON，用来跑通链路与页面。"""
    from .stage_mock import mock_payload

    return json.dumps(mock_payload(stage["id"], doc), ensure_ascii=False)


def _run_llm(job: dict, stage: dict, stages: list[dict], artifacts: dict, doc: DocModel,
             provider: OpenAICompatibleProvider | None) -> tuple[dict, dict]:
    context = _context_for(stage, stages, artifacts, doc)
    output_hint = stage.get("output") or "{}"
    system = stage["prompt"].replace("{output}", output_hint)
    user = f"{context}\n\n【输出形状】\n{output_hint}"

    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]
    usage_total = {"promptTokens": 0, "completionTokens": 0, "totalTokens": 0}
    last_text = ""
    note = ""
    for attempt in range(3):
        if attempt:
            # 截断和「格式不对」要给不同的提示：长文档的 outline / perform 最容易在输出到一半时
            # 撞到上限，这时再喊「只输出 JSON」没用 —— 得让它先交一份闭合的小的。
            hint = note
            if not hint or "不是合法 JSON" in hint:
                # 「像是 JSON 但没写完」才叫截断：必须以 { 开头、以 } 结尾才算闭合，
                # 光凭「结尾不是 }」会把「好的，结果如下」这种纯闲聊也当截断，提示就文不对题。
                body = _strip_fence(last_text).strip()
                if body.startswith("{") and not body.endswith("}"):
                    hint = ("上一轮输出到一半被截断了（结尾不是 }）。把每一节的关键点压到最多 2 个、"
                            "gist 压到一句话，先保证 JSON 闭合。")
                else:
                    hint = "上一轮返回的不是合法 JSON 对象。不要 markdown 代码块，不要任何解释。"
            messages = messages + [
                {"role": "assistant", "content": last_text[:3000]},
                {"role": "user", "content": hint + "\n只输出那个 JSON 对象本身。"},
            ]
        if config.MOCK_LLM:
            raw = _stage_mock(stage, doc)
            result_content, model_used, usage = raw, "mock", {}
        else:
            if provider is None:
                provider = _provider_for(stage)
            result = provider.chat(messages, model=stage.get("model") or None,
                                   temperature=stage.get("temperature"))
            result_content = result.content
            model_used = result.model
            usage = result.usage
            for key in usage_total:
                usage_total[key] += int(usage.get(key, 0) or 0)
        last_text = result_content or ""
        data = extract_json_object(last_text)
        if data is None:
            note = "上一轮返回的不是合法 JSON 对象。只输出 JSON 对象，不要 markdown 代码块，不要任何解释。"
            continue
        problem = _check_shape(stage, data)
        if problem:
            note = problem
            continue
        return data, {"usage": usage_total, "model": model_used, "attempts": attempt + 1, "raw": last_text}

    raise JobError(f"「{stage['name']}」没有给出可用的 JSON：{note or '解析失败'}", 502)


def _run_guard(job: dict, stages: list[dict], artifacts: dict) -> dict:
    perform_id = next((s["id"] for s in reversed(stages) if s["kind"] == KIND_LLM), "")
    raw = artifacts.get(perform_id) or {}
    scenes = raw.get("scenes")
    if not isinstance(scenes, list) or not scenes:
        raise JobError(f"还没有可上台的幕：先跑「{perform_id}」那一步", 409)

    doc = rebuild_doc(job)
    try:
        caps = Capabilities.from_payload(job.get("capabilities"))
    except ValueError as exc:
        raise JobError(f"客户端能力声明不合法：{exc}", 422) from exc
    negotiation = negotiate(caps)
    guarded = guard_scenes(scenes, doc, source="pipeline", negotiation=negotiation)
    # 六步流水线也走同一套首末幕约定：模型分批提交时常把「红头/文号」的轻入场顶到开局
    guarded.scenes = enforce_open_close(guarded.scenes, doc, guarded.fixes, negotiation)
    public = [{k: v for k, v in s.items() if not k.startswith("_")} for s in guarded.scenes]
    xml = build_xml(public, doc, role=job.get("role", "officer"), engine="pipeline",
                    doc_id=job.get("docId"), negotiation=negotiation.to_public())
    (_job_dir(job["id"]) / "output").mkdir(parents=True, exist_ok=True)
    (_job_dir(job["id"]) / "output" / "scene.xml").write_text(xml, encoding="utf-8")
    return {
        "scenes": public,
        "fixes": [f.to_public() for f in guarded.fixes],
        "rejected": guarded.rejected,
        "negotiation": negotiation.to_public(),
        "totalMs": sum(int(s.get("dur", 0)) + int(s.get("hold", 0)) for s in public),
        "xml": xml,
    }


def run_stage(job_id: str, stage_id: str, force: bool = False) -> dict:
    """跑一步。前序模型段没跑过就拒绝 —— 让「依赖」在接口层就成立，而不是靠提示词提醒。"""
    job = _load_job(job_id)
    definition = load_definition()
    stages = definition["stages"]
    ids = [s["id"] for s in stages]
    if stage_id not in ids:
        raise JobError(f"流程里没有这一步：{stage_id}", 404)
    stage = stages[ids.index(stage_id)]

    artifacts: dict[str, dict] = {}
    for sid in ids:
        art = get_artifact(job_id, sid)
        if art is not None:
            artifacts[sid] = art

    if not force and stage["kind"] == KIND_LLM and artifacts.get(stage_id) and \
            (job.get("stages", {}).get(stage_id, {}).get("status") in ("done", "edited")):
        # 已经跑过且没被要求强制重跑：直接回报当前产物，别白烧 token
        return {"job": get_job(job_id), "stage": stage_id, "skipped": True}

    # 依赖检查只对「模型步骤」严格：模型步骤要读前面每一步的判断，缺一环就该拒绝。
    # 代码步骤（守护段）只读最后一个模型步骤的产物 —— 装置页那种「AI 直编后把 scenes
    # 写进 perform」的任务没有 classify/outline/plan，若按全量前序检查，单幕重编后
    # 刷新守护段必然 409，用户就只能整篇重编（这正是「只想改这一幕却整篇动了」的根因）。
    prevs = [s for s in stages[: stages.index(stage)] if s["enabled"]]
    if stage["kind"] == KIND_CODE:
        prevs = [s for s in prevs if s["kind"] == KIND_LLM][-1:]
    for prev in prevs:
        if prev["id"] not in artifacts:
            raise JobError(f"上一步「{prev['name']}」还没有产物，先把前面跑完", 409)

    doc = rebuild_doc(job)
    started = time.perf_counter()
    job.setdefault("stages", {})[stage_id] = {
        "status": "running", "startedAt": _now(), "error": "", "latencyMs": 0, "usage": {},
    }
    _save_job(job)

    try:
        if stage["kind"] == KIND_CODE:
            if stage_id == "ingest":
                artifact = get_artifact(job_id, "ingest") or {}
            else:
                artifact = _run_guard(job, stages, artifacts)
            meta = {"usage": {}, "model": "", "attempts": 0}
        else:
            provider = None if config.MOCK_LLM else _provider_for(stage)
            data, meta = _run_llm(job, stage, stages, artifacts, doc, provider)
            artifact = data
            # 原始返回单独留一份：出问题时要看的是「模型到底说了什么」，
            # 而不是已经被我们规范化过的产物。
            raw_path = _job_dir(job_id) / "artifacts" / f"{stage_id}.raw.txt"
            raw_path.parent.mkdir(parents=True, exist_ok=True)
            raw_path.write_text(meta.get("raw") or "", encoding="utf-8")

        _write_json(_artifact_path(job_id, stage_id), artifact)
        latency = round((time.perf_counter() - started) * 1000)
        job["stages"][stage_id] = {
            "status": "done",
            "at": _now(),
            "latencyMs": latency,
            "usage": meta.get("usage") or {},
            "model": meta.get("model", ""),
            "attempts": meta.get("attempts", 0),
            "error": "",
        }
        _save_job(job)
        return {"job": get_job(job_id), "stage": stage_id, "artifact": artifact, "skipped": False}
    except JobError as exc:
        job["stages"][stage_id] = {
            "status": "error", "at": _now(), "error": exc.message, "latencyMs": 0, "usage": {},
        }
        _save_job(job)
        raise
    except LlmError as exc:
        job["stages"][stage_id] = {
            "status": "error", "at": _now(), "error": f"{exc.category}：{exc.message}", "latencyMs": 0, "usage": {},
        }
        _save_job(job)
        raise JobError(f"模型调用失败（{exc.category}）：{exc.message}", 502) from exc
