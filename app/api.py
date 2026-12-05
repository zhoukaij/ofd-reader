"""HTTP 接口层。

对外的契约刻意做得**窄**：只认 `paragraphs`（段落数组）+ `role` + `engine`。
接真 OFD 时，把 OFD 解析出的文本对象转成同样形状的数组即可，播放侧一行不改。

所有响应都带 `ok`，错误一律走 FastAPI 的 HTTPException（detail 是给人看的中文），
不让前端去猜「500 是模型挂了还是我参数错了」。
"""
from __future__ import annotations

import json
import queue
import threading
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

from . import config, prompt_store
from .artifacts import build_artifacts, explain_term, get_policy_detail, search_document
from .artifacts import config as artifacts_config
from .pipeline import jobs, revisions, spec
from .llm.presets import list_presets
from .skills.capabilities import Capabilities
from .pipeline.command import apply_command
from .pipeline.director import Director
from .pipeline.document import build_document
from .pipeline.xml import build_xml
from .skills.registry import to_public_list
from pydantic import BaseModel, Field

app = FastAPI(
    title="OFD 阅读器 · 公文沉浸式阅读后台",
    version=config.VERSION,
    description="把公文编排成沉浸式阅读场景：文种识别 → 要素抽取 → 技能匹配 → 剧本 + 场景 XML。模型调用、技能校验、密钥都在服务端。",
)

# 静态资源：/static/stage.html 等页面要能直接读到同目录的 doc.json / fonts / 图片，
# 所以整目录挂载，而不是逐个写路由。
STATIC_DIR = config.STATIC_DIR
if STATIC_DIR.exists():
    from fastapi.staticfiles import StaticFiles  # noqa: E402  （挂载点需要目录先存在）

    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# 前端已工程化：web/ 是 Vite + Vue 工程，构建产物在 web/dist。
# 生产由本服务直接托管 dist（/assets 走静态，页面路由回落 index.html），
# 旧的 static/*.html 保留可访问，用于对照与回滚。
DIST_DIR = config.ROOT / "web" / "dist"
if (DIST_DIR / "assets").exists():
    from fastapi.staticfiles import StaticFiles  # noqa: E402

    app.mount("/assets", StaticFiles(directory=str(DIST_DIR / "assets")), name="assets")

app.add_middleware(
    CORSMiddleware,
    # 只放行本机来源：前端既可能由本服务托管（同源），也可能是 file:// 直接打开的静态页（Origin: null）
    allow_origins=["null"] + config.CORS_ORIGINS,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type"],
)


# ---------------- 契约 ----------------


class ParagraphIn(BaseModel):
    k: str = Field(default="body", description="段落类型：title/addr/body/h2/item/sign/date/redhead/docno")
    t: str = Field(description="段落文本")


class TextObjectIn(BaseModel):
    id: str = Field(description="OFD 文本对象 ID，特效实际挂载的目标")
    text: str = Field(description="该文本对象的文字内容")
    page: int = 1
    para: int | None = Field(default=None, description="所属段落下标（0 基）；给不出可留空")


class AnalyzeIn(BaseModel):
    docId: str = "doc-001"
    docType: str = Field(default="", description="可选：外部已判定的文种；留空由服务端判定")
    paragraphs: list[ParagraphIn] = Field(default_factory=list, description="版式段落数组（首选）")
    text: str = Field(default="", description="纯文本（paragraphs 为空时按行切段）")
    role: Literal["leader", "officer", "public"] = "officer"
    engine: Literal["auto", "rule", "llm-tools", "llm-json"] = "auto"
    capabilities: dict | None = Field(
        default=None,
        description="客户端渲染能力；不传=全能力。见 GET /api/skills/capabilities",
    )
    textObjects: list[TextObjectIn] = Field(
        default_factory=list,
        description="OFD 文本对象清单；传入后场景 XML 会输出 textIds",
    )


class ReaderIn(BaseModel):
    """阅读增强产物的入参。

    只用 `paragraphs`，与 /api/analyze 同一份契约：前端传的是它已经排好版的段落数组，
    所以产物里的 p / start 天然和纸上坐标对齐 —— 不需要二次换算，也不会因为前后端
    两套切段规则不同而整体错位。
    """

    docId: str = "doc-001"
    paragraphs: list[ParagraphIn] = Field(default_factory=list)


class ReaderSearchIn(ReaderIn):
    q: str = Field(default="", description="要找的文字")
    scope: Literal["doc", "section", "kb"] = Field(default="doc", description="doc=全文 / section=当前节 / kb=知识库")
    section: int | None = Field(default=None, description="scope=section 时的段落下标")


class ReaderGlossIn(ReaderIn):
    term: str = Field(default="", description="要解释的词")
    context: str = Field(default="", description="上下文句子，暂未参与匹配，留给后续模型释义")


class ReaderPolicyIn(BaseModel):
    paragraphs: list[ParagraphIn] = Field(default_factory=list)
    term: str = ""
    policySource: str = ""


class CommandIn(BaseModel):
    docId: str = "doc-001"
    docType: str = ""
    paragraphs: list[ParagraphIn]
    role: Literal["leader", "officer", "public"] = "officer"
    scenes: list[dict] = Field(default_factory=list, description="当前剧本，服务端在它上面做增量修改")
    command: str = ""
    textObjects: list[TextObjectIn] = Field(default_factory=list, description="OFD 文本对象清单，用于重出 textIds")


# ---------------- 阅读增强产物 ----------------


@app.post("/api/reader/artifacts", summary="阅读增强产物：大纲/摘要/要点/任务/时间轴/数据/术语")
def reader_artifacts(payload: ReaderIn) -> dict:
    """全部由规则产出，不调模型；每条带 anchor(p/start/len/quote)，前端据此回跳原文。"""
    paras = [p.model_dump() for p in payload.paragraphs]
    try:
        data = build_artifacts(paras, doc_id=payload.docId)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, **data}


@app.post("/api/reader/search", summary="文内检索（返回精确到字的命中位置）")
def reader_search(payload: ReaderSearchIn) -> dict:
    paras = [p.model_dump() for p in payload.paragraphs]
    try:
        data = search_document(paras, payload.q, scope=payload.scope, section=payload.section)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True, **data}


@app.post("/api/reader/gloss", summary="划词解释：文内定义 > 词典 > 未收录")
def reader_gloss(payload: ReaderGlossIn) -> dict:
    paras = [p.model_dump() for p in payload.paragraphs]
    return {"ok": True, **explain_term(paras, payload.term, context=payload.context)}


@app.post("/api/reader/policy", summary="查询注释对应的政策原文件与条款摘录")
def reader_policy(payload: ReaderPolicyIn) -> dict:
    paras = [p.model_dump() for p in payload.paragraphs]
    return get_policy_detail(payload.term, policy_source=payload.policySource, paragraphs=paras)


# ---------------- 基础信息 ----------------


@app.get("/api/health", summary="服务与模型状态")
def health() -> dict:
    return {
        "ok": True,
        "service": config.SERVICE_NAME,
        "version": config.VERSION,
        "llm": config.llm_state(),
        "skills": len(to_public_list()),
        "engineDefault": "llm-tools" if config.llm_state()["configured"] or config.MOCK_LLM else "rule",
    }


@app.get("/api/providers", summary="可选模型供应商（不含任何密钥）")
def providers() -> dict:
    return {"ok": True, "providers": list_presets(), "active": config.LLM_PROVIDER}


@app.get("/api/skills", summary="技能库：模型能选的特效全集与参数区间")
def skills() -> dict:
    return {"ok": True, "skills": to_public_list()}


@app.get("/api/skills/capabilities", summary="客户端可声明的渲染能力与 C 端推荐档位")
def capability_schema() -> dict:
    """给接 OFD 阅读器的人自查：声明哪些能力，就能拿到哪些技能。"""
    from .skills.capabilities import CAPABILITY_FIELDS, SLOW_FRAME_MS, core_profile

    hints = {
        "glyphBoxes": "能枚举每个字的轮廓框（OFD 里需封装 cachePath[i].boundingRect()）",
        "textInterp": "能改字后重排版（C 端已有 CTextInfo::SetNewText）",
        "clipRegion": "能设逐帧变化的裁剪矩形/路径（C 端已有 CTextInfo::m_iTextCilp）",
        "layerBlend": "有至少两个可独立偏移的合成层（RGB 分离）",
        "particleLayer": "有独立叠层画粒子，不触发整页重绘",
        "pageDim": "能压暗整页并给目标区域挖洞",
        "fullRepaint": "能承受高频整页重绘；当前 C 端所有 update() 都是整页，建议 false",
    }
    return {
        "ok": True,
        "fields": {name: hints[name] for name in CAPABILITY_FIELDS},
        "extra": {
            "minFrameMs": "实测帧间隔；超过 slowFrameMs 先裁高成本技能并压强度到 1.0",
            "lowEnd": "低配档：只保留 reveal/slide/glow/blink 四件套",
        },
        "slowFrameMs": SLOW_FRAME_MS,
        "recommendedCppProfile": core_profile().to_public(),
    }


# ---------------- 核心：编排 ----------------


@app.post("/api/analyze", summary="分析文档并生成表演剧本")
def analyze(payload: AnalyzeIn) -> dict:
    return _analyze_impl(payload)


def _analyze_impl(payload: AnalyzeIn, on_event=None) -> dict:
    """编排的唯一实现。同步接口与 SSE 流接口共用，保证两条路结果完全一致。"""
    try:
        caps = Capabilities.from_payload(payload.capabilities)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    try:
        doc = build_document(
            [p.model_dump() for p in payload.paragraphs],
            raw_text=payload.text,
            doc_id=payload.docId,
            declared_type=payload.docType,
            text_objects=[o.model_dump() for o in payload.textObjects],
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if on_event is not None:
        try:
            chars = sum(len(p.text) for p in doc.paragraphs)
            on_event({
                "t": "phase",
                "msg": f"服务端重建文档：{len(doc.paragraphs)} 段 · {chars} 字 · 判定「{doc.doc_type}」",
            })
        except Exception:
            pass

    engine = payload.engine
    if engine == "llm-tools":
        engine = "auto"  # 契约上允许客户端「优先模型」，但服务端仍保留回退权

    director = Director()
    result = director.direct(doc, role=payload.role, engine=engine, capabilities=caps, on_event=on_event)
    xml = build_xml(
        result.scenes, doc, role=payload.role, engine=result.engine, doc_id=payload.docId,
        negotiation=result.meta.get("negotiation"),
    )
    return {"ok": True, "analysis": doc.to_public(), **result.to_public(), "xml": xml}


@app.post("/api/analyze/stream", summary="分析文档并生成剧本（SSE：边跑边推过程事件）")
def analyze_stream(payload: AnalyzeIn) -> StreamingResponse:
    """节点级事件流。

    每一次 emit 都对应服务端真实发生的一步（第几轮请求、模型调了什么工具、
    回执给了什么账目、守护层裁了几处）。模型返回之前不编任何「思考中…」的假动作。
    最后一个事件 `result` 携带与 /api/analyze 完全相同的响应体。
    """
    q: queue.Queue[Any] = queue.Queue()

    def sink(ev: dict) -> None:
        q.put(ev)

    def worker() -> None:
        try:
            q.put({"t": "result", "data": _analyze_impl(payload, on_event=sink)})
        except HTTPException as exc:
            q.put({"t": "error", "msg": str(exc.detail), "status": exc.status_code})
        except Exception as exc:  # 后台任何异常都要送到前端，不能让它静默等 90 秒
            q.put({"t": "error", "msg": f"{type(exc).__name__}：{exc}", "status": 500})
        finally:
            q.put(None)

    def gen():
        threading.Thread(target=worker, daemon=True).start()
        while True:
            item = q.get()
            if item is None:
                break
            yield "data: " + json.dumps(item, ensure_ascii=False) + "\n\n"

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",  # 反代不要缓冲，否则事件会攒到最后一起吐
        },
    )


@app.post("/api/command", summary="自然语言微调：改一幕、去掉一幕、整体调强度")
def command(payload: CommandIn) -> dict:
    try:
        doc = build_document(
            [p.model_dump() for p in payload.paragraphs],
            doc_id=payload.docId,
            declared_type=payload.docType,
            text_objects=[o.model_dump() for o in payload.textObjects],
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    outcome = apply_command(payload.command, [dict(s) for s in payload.scenes], doc)
    xml = build_xml(outcome.scenes, doc, role=payload.role, engine="command", doc_id=payload.docId)
    return {"ok": True, **outcome.to_public(), "xml": xml}


@app.post("/api/scenes/xml", summary="把当前剧本重新导出为场景 XML")
def scenes_xml(payload: CommandIn) -> dict:
    """客户端本地改过剧本（比如拖动滑杆调强度）后，用这个接口把 XML 刷新一遍。

    走的是同一份 `build_xml`，避免前端自己拼 XML 导致两份格式漂移。
    """
    try:
        doc = build_document(
            [p.model_dump() for p in payload.paragraphs],
            doc_id=payload.docId,
            declared_type=payload.docType,
            text_objects=[o.model_dump() for o in payload.textObjects],
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    xml = build_xml(payload.scenes, doc, role=payload.role, engine="client", doc_id=payload.docId)
    return {"ok": True, "xml": xml}


# ---------------- 提示词管理 ----------------


class PromptUpdate(BaseModel):
    content: str = Field(description="提示词全文")


@app.get("/api/admin/artifacts", summary="管理页：读取产物层管控配置")
def admin_artifacts_get() -> dict:
    return {
        "ok": True,
        "config": artifacts_config.load_artifacts_config(),
        "labels": artifacts_config.MODULE_LABELS,
    }


@app.put("/api/admin/artifacts", summary="管理页：保存产物层管控配置（立即生效，无需重启）")
def admin_artifacts_save(payload: dict) -> dict:
    cfg = artifacts_config.save_artifacts_config(payload)
    return {
        "ok": True,
        "config": cfg,
        "labels": artifacts_config.MODULE_LABELS,
    }


@app.post("/api/admin/artifacts/reset", summary="管理页：恢复产物层默认配置")
def admin_artifacts_reset() -> dict:
    cfg = artifacts_config.reset_artifacts_config()
    return {
        "ok": True,
        "config": cfg,
        "labels": artifacts_config.MODULE_LABELS,
    }


@app.get("/api/admin/prompts", summary="管理页：列出全部可编辑提示词")
def admin_prompts_list() -> dict:
    return {
        "ok": True,
        "prompts": prompt_store.list_all(),
        "dir": str(prompt_store.PROMPT_DIR).replace("\\", "/"),
        "active": prompt_store.active_snapshot(),
    }


@app.get("/api/admin/prompts/meta/active", summary="管理页：当前生效的提示词指纹")
def admin_prompts_active() -> dict:
    return {"ok": True, "active": prompt_store.active_snapshot()}


@app.put("/api/admin/prompts/{name}", summary="管理页：保存提示词（立即生效，无需重启）")
def admin_prompts_save(name: str, payload: PromptUpdate) -> dict:
    try:
        item = prompt_store.set_content(name, payload.content)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"ok": True, "prompt": item, "active": prompt_store.active_snapshot()}


@app.post("/api/admin/prompts/{name}/reset", summary="管理页：恢复某个提示词为内置默认")
def admin_prompts_reset(name: str) -> dict:
    try:
        item = prompt_store.reset(name)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"ok": True, "prompt": item, "active": prompt_store.active_snapshot()}


@app.post("/api/admin/prompts/meta/verify", summary="管理页：真实跑一次编排，验证提示词已生效")
def admin_prompts_verify() -> dict:
    """用一份固定短文真调一次导演，把本次使用的提示词指纹和剧本片段回给管理页。

    这样「保存成功」和「真的用了新提示词」是两件事：前者只是写文件，
    后者靠这里的 promptHash 与剧本输出证明。
    """
    probe = [
        {"k": "title", "t": "关于启用新版巡检台账的通知"},
        {"k": "body", "t": "自 12 月 1 日起，各班组统一使用新版巡检台账，纸质旧表同时停用。"},
        {"k": "body", "t": "每日巡检结果须于当日 18:00 前录入系统，发现异常立即上报值班室。"},
        {"k": "sign", "t": "设备运维部"},
        {"k": "date", "t": "2026 年 11 月 28 日"},
    ]
    doc = build_document(probe, doc_id="prompt-verify")
    result = Director().direct(doc, role="officer", engine="auto")
    return {
        "ok": True,
        "engine": result.engine,
        "promptHash": result.meta.get("promptHash", ""),
        "active": prompt_store.active_snapshot(),
        "latencyMs": result.meta.get("latencyMs", 0),
        "fallbackReason": result.meta.get("fallbackReason", ""),
        "sceneCount": len(result.scenes),
        "analysis": result.meta.get("analysis"),  # 阶段一的语义理解
        "scenes": [
            {
                "tag": s.get("tag", ""),
                "skill": s.get("skill", ""),
                "text": s.get("text", ""),
                "why": s.get("why", ""),
            }
            for s in result.scenes[:6]
        ],
    }


# ---------------- 编排流水线（分步执行） ----------------


class JobIn(BaseModel):
    docId: str = "doc-001"
    docType: str = ""
    paragraphs: list[ParagraphIn] = Field(default_factory=list)
    text: str = ""
    role: Literal["leader", "officer", "public"] = "officer"
    capabilities: dict | None = None
    textObjects: list[TextObjectIn] = Field(default_factory=list)


class StageRunIn(BaseModel):
    force: bool = Field(default=False, description="已经有产物也重跑一次")


class ArtifactIn(BaseModel):
    artifact: dict = Field(description="人工改过的产物，直接替换该步结果")


@app.get("/api/pipeline", summary="编排流程定义：每一步的名字、提示词、输出形状")
def pipeline_get() -> dict:
    return {"ok": True, **spec.describe(), "jobs": jobs.list_jobs(12)}


@app.put("/api/pipeline", summary="保存编排流程定义（可增删步骤、改提示词、调顺序）")
def pipeline_put(payload: dict) -> dict:
    try:
        saved = spec.save(payload)
    except spec.PipelineError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"ok": True, **spec.describe(), "saved": saved["name"]}


@app.post("/api/pipeline/reset", summary="恢复内置流程（含各步提示词）")
def pipeline_reset() -> dict:
    spec.reset()
    return {"ok": True, **spec.describe()}


@app.post("/api/jobs", summary="新建编排任务：载入文档，准备逐段执行")
def jobs_create(payload: JobIn) -> dict:
    try:
        job = jobs.create_job(payload.model_dump())
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc
    return {"ok": True, "job": jobs.get_job(job["id"])}


@app.get("/api/jobs", summary="最近的任务列表")
def jobs_list() -> dict:
    return {"ok": True, "jobs": jobs.list_jobs(20)}


@app.get("/api/jobs/{job_id}", summary="任务现场：各步状态 + 产物 + XML")
def jobs_detail(job_id: str) -> dict:
    try:
        return {"ok": True, "job": jobs.get_job(job_id)}
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


@app.post("/api/jobs/{job_id}/stages/{stage_id}/run", summary="单独跑一步（前序没跑会拒绝）")
def jobs_run_stage(job_id: str, stage_id: str, payload: StageRunIn | None = None) -> dict:
    force = bool(payload.force) if payload else False
    try:
        result = jobs.run_stage(job_id, stage_id, force=force)
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc
    return {"ok": True, **result}


@app.put("/api/jobs/{job_id}/stages/{stage_id}", summary="人工改某一步的产物（改了就能只往下跑）")
def jobs_put_artifact(job_id: str, stage_id: str, payload: ArtifactIn) -> dict:
    try:
        job = jobs.set_artifact(job_id, stage_id, payload.artifact)
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc
    return {"ok": True, "job": jobs.get_job(job["id"])}


@app.get("/api/jobs/{job_id}/xml", summary="取该任务的场景 XML")
def jobs_xml(job_id: str) -> dict:
    try:
        job = jobs.get_job(job_id)
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc
    return {"ok": True, "xml": job.get("xml", "")}


# ---------------- 修订：连续对话 / 单幕定向重试 ----------------


class ChatIn(BaseModel):
    message: str = Field(description="这一轮用户说了什么（要改什么）")
    stage: str | None = Field(default=None, description="阶段级修改改哪一步；默认 perform")
    propagate: bool = Field(default=False, description="阶段级修改后是否自动重跑下游步骤")


class SceneRetryIn(BaseModel):
    instruction: str = Field(description="对这一幕/这一段的具体修改要求")
    segment: Any = Field(default=None, description="段序号 0 基或 s2.seg1；不传=整幕")


@app.get("/api/jobs/{job_id}/units", summary="可修订单元：哪一幕、哪一段、现在是什么特效")
def jobs_units(job_id: str) -> dict:
    try:
        return {"ok": True, **revisions.list_units(job_id)}
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


@app.get("/api/jobs/{job_id}/conversation", summary="修订对话历史（多轮）")
def jobs_conversation(job_id: str) -> dict:
    try:
        return {"ok": True, **revisions.get_conversation(job_id)}
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


@app.delete("/api/jobs/{job_id}/conversation", summary="清空修订对话历史（产物不变）")
def jobs_conversation_clear(job_id: str) -> dict:
    try:
        return {"ok": True, **revisions.clear_conversation(job_id)}
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


@app.post("/api/jobs/{job_id}/chat", summary="连续对话：接着上一轮改（不指定幕则改整段产物）")
def jobs_chat(job_id: str, payload: ChatIn) -> dict:
    try:
        return revisions.revise(
            job_id, payload.message,
            stage_id=payload.stage, propagate=payload.propagate,
        )
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


@app.post("/api/jobs/{job_id}/scenes/{scene}/retry", summary="定向重试：只改某一幕/某一段的特效")
def jobs_scene_retry(job_id: str, scene: str, payload: SceneRetryIn) -> dict:
    try:
        return revisions.revise(job_id, payload.instruction, scene=scene, segment=payload.segment)
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


@app.post("/api/jobs/{job_id}/paragraphs/{paragraph}/retry",
          summary="按段落重编：只重排这一段（1~3 幕），其它段一字不动")
def jobs_paragraph_retry(job_id: str, paragraph: str, payload: SceneRetryIn) -> dict:
    try:
        return revisions.revise_paragraph(job_id, paragraph, payload.instruction)
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


@app.post("/api/jobs/{job_id}/conversation/{turn_id}/revert", summary="撤销某一轮修订（产物回滚）")
def jobs_revert(job_id: str, turn_id: str) -> dict:
    try:
        return revisions.revert(job_id, turn_id)
    except jobs.JobError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


# ---------------- 静态前端 ----------------


@app.get("/", include_in_schema=False)
def index():
    """前端主入口：优先工程化构建产物（web/dist），未构建时回落到旧演示页。"""
    spa = DIST_DIR / "index.html"
    if spa.exists():
        return FileResponse(spa)
    entry = config.STATIC_DIR / "index.html"
    if not entry.exists():
        return JSONResponse(
            status_code=404,
            content={
                "ok": False,
                "detail": f"前端未就位：{spa} 与 {entry} 都不存在。先 cd web && npm run build。",
                "api": ["/api/health", "/api/skills", "/api/analyze"],
            },
        )
    return FileResponse(entry)


def _serve(name: str, label: str):
    entry = config.STATIC_DIR / name
    if not entry.exists():
        return JSONResponse(
            status_code=404,
            content={"ok": False, "detail": f"{label}未就位：{entry} 不存在"},
        )
    return FileResponse(entry)


@app.get("/admin", include_in_schema=False)
def admin():
    """后台主入口 = 编排工作台。提示词库挪到 /admin/prompts。"""
    entry = config.STATIC_DIR / "console.html"
    return _serve("console.html" if entry.exists() else "admin.html", "管理页")


def _spa_page(name: str) -> Any:
    """工程化后所有页面路由都由同一个 SPA 承载（前端路由分流）。
    构建产物不存在时回落到旧页面，保证未构建也能打开。"""
    spa = DIST_DIR / "index.html"
    if spa.exists():
        return FileResponse(spa)
    return _serve(name, "页面")


@app.get("/stage", include_in_schema=False)
def stage_page():
    return _spa_page("stage.html")


@app.get("/console", include_in_schema=False)
def console():
    return _spa_page("console.html")


@app.get("/read", include_in_schema=False)
def read_page():
    return _spa_page("stage.html")


@app.get("/admin/prompts", include_in_schema=False)
def admin_prompts_page():
    return _serve("admin.html", "提示词库")


@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    # 204 不带 body。早先返回 JSONResponse(status_code=204, content=None) 会写出 b"null"，
    # 而 204 在 h11 里声明的 Content-Length 恒为 0 → 每次请求 favicon 都抛
    # LocalProtocolError("Too much data for declared Content-Length") 并刷一片堆栈。
    return Response(status_code=204)


@app.get("/{path:path}", include_in_schema=False)
def dist_or_spa(path: str):
    """dist 根目录下的散装资源（doc.json / fonts / 图片）直接给文件，
    其余路径回落 index.html —— 前端用 history 路由，刷新子页面不能 404。"""
    blocked = ("api/", "static/", "assets/", "docs", "openapi.json", "redoc")
    if path.startswith(blocked):
        return JSONResponse(status_code=404, content={"ok": False, "detail": "资源不存在"})

    root = DIST_DIR.resolve()
    target = (root / path).resolve()
    if target.is_file() and target.is_relative_to(root):
        return FileResponse(target)

    spa = root / "index.html"
    if spa.is_file():
        return FileResponse(spa)
    return JSONResponse(status_code=404, content={"ok": False, "detail": "前端未构建：cd web && npm run build"})
