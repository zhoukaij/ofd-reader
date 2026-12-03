"""接口级验证：起服务后跑这个（python tests/http_check.py）。

覆盖：健康/技能/供应商、三角色编排、XML 可解析、自然语言微调、参数错误、静态首页。
断言的是**契约**（字段、范围、可解析性），不是"返回了 200"。
"""
from __future__ import annotations

import json
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tests.smoke import SAMPLE  # noqa: E402
from app.skills.guard import scene_bounds  # noqa: E402
from app.skills.registry import SKILL_MAP  # noqa: E402

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass

BASE = "http://127.0.0.1:8099"
FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" :: {detail}" if detail and not ok else ""))
    if not ok:
        FAIL.append(name)


def call(path: str, body: dict | None = None, expect: int = 200):
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    req = urllib.request.Request(
        BASE + path,
        data=data,
        headers={"Content-Type": "application/json"} if data else {},
        method="POST" if data is not None else "GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            return exc.code, json.loads(raw)
        except Exception:
            return exc.code, {"raw": raw}


def put(path: str, body: dict):
    """call() 只会 GET/POST，PUT 单独走一遍，免得为了测一个回写写两次请求。"""
    req = urllib.request.Request(
        BASE + path, data=json.dumps(body, ensure_ascii=False).encode(),
        headers={"Content-Type": "application/json"}, method="PUT")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            return exc.code, json.loads(raw)
        except Exception:
            return exc.code, {"raw": raw}


def delete(path: str):
    req = urllib.request.Request(BASE + path, method="DELETE")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            return exc.code, json.loads(raw)
        except Exception:
            return exc.code, {"raw": raw}


def analyze(role: str, engine: str = "auto"):
    return call("/api/analyze", {
        "docId": "ofd-2026-37",
        "paragraphs": SAMPLE,
        "role": role,
        "engine": engine,
    })


def main() -> int:
    # ---- 基础 ----
    status, health = call("/api/health")
    check("health 200", status == 200, str(status))
    check("health 报出技能数（与服务端注册表一致）", health.get("skills") == len(SKILL_MAP), str(health.get("skills")))
    check("health 不回传密钥字段", "apiKey" not in json.dumps(health), json.dumps(health))

    status, skills = call("/api/skills")
    ids = [s["id"] for s in skills.get("skills", [])]
    check("技能库与服务端注册表一致", len(ids) == len(SKILL_MAP), f"{len(ids)} vs {len(SKILL_MAP)}")
    check("每个技能都带参数区间", all("params" in s and "intensity" in s["params"] for s in skills["skills"]))

    # ---- 渲染规格：C 端照着实现的契约，必须完整且自洽 ----
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from app.skills.registry import PRIMITIVES, degrade_chain  # noqa: F811  (SKILL_MAP 已在模块顶部导入)

    specs = [s.get("render") or {} for s in skills["skills"]]
    check("每个技能都带渲染规格", all(spec.get("primitives") for spec in specs),
          str([s["id"] for s, spec in zip(skills["skills"], specs) if not spec.get("primitives")]))
    unknown = {p for spec in specs for p in spec.get("primitives", [])} - set(PRIMITIVES)
    check("原语都在词表内", not unknown, str(sorted(unknown)))
    check("每个技能都标注成本", all(spec.get("cost") in {"low", "mid", "high"} for spec in specs))
    check("每个技能都标了退化目标",
          all(spec.get("degradeTo") in ids for spec in specs),
          str([s["id"] for s, spec in zip(skills["skills"], specs) if spec.get("degradeTo") not in ids]))
    check("退化链全部收敛到 slide",
          all(degrade_chain(i)[-1] == "slide" for i in ids),
          str({i: degrade_chain(i) for i in ids if degrade_chain(i)[-1] != "slide"}))
    check("退化终点 slide 指向自身", SKILL_MAP["slide"].degrade_to == "slide")
    check("每个技能都写了禁忌", all(s.get("avoid") for s in skills["skills"]),
          str([s["id"] for s in skills["skills"] if not s.get("avoid")]))
    # 高成本技能要有配额上限，否则低端机必然掉帧；这里只校验分级本身没有失控
    # 高成本那几件（逐字重排 / 粒子 / 图层色散 / 泼墨）本来就是少数派；
    # 上限跟着目录走：新增技能时若把高成本也一起放开，低端机必然掉帧。
    check("高成本技能不超过 4 个", sum(1 for s in specs if s.get("cost") == "high") <= 4,
          str(sum(1 for s in specs if s.get("cost") == "high")))

    status, providers = call("/api/providers")
    check("供应商预置可用", any(p["id"] == "deepseek" for p in providers.get("providers", [])))

    # ---- 三种角色 ----
    results = {}
    for role in ("leader", "officer", "public"):
        status, data = analyze(role)
        results[role] = data
        check(f"{role}: 200", status == 200, str(data)[:200])
        if status != 200:
            continue
        scenes = data.get("scenes", [])
        total = sum(s["dur"] + s["hold"] for s in scenes)
        lo, hi = scene_bounds(SimpleNamespace(paragraphs=SAMPLE))
        check(f"{role}: 幕数 {lo}~{hi}（按文档体量）", lo <= len(scenes) <= hi, str(len(scenes)))
        check(f"{role}: 总时长 {lo*2.2:.0f}~40s", lo * 2200 <= total <= 40000, str(total))
        check(f"{role}: 首幕 reveal", scenes[0]["skill"] == "reveal", scenes[0]["skill"])
        check(f"{role}: 末幕盖章", scenes[-1]["skill"] in ("stamp", "gong"), scenes[-1]["skill"])
        titles = [s["target"] for s in scenes if s["target"]]
        check(f"{role}: 有落点的幕次存在", len(titles) >= 4, str(len(titles)))
        check(f"{role}: 返回 analysis 统计", "counts" in data.get("analysis", {}))
        check(f"{role}: 返回 xml", bool(data.get("xml")))

    # ---- 角色差异 ----
    def skills_of(role):
        return [s["skill"] for s in results[role]["scenes"]]

    def order_of(role):
        return [s["p"] for s in results[role]["scenes"]]

    # 模型不保证每次都换段落顺序；角色差异也可能体现在手法或字幕的取舍上。
    # 断言「两种角色确实演出了不同版本」，而不是钉死某一种差异形式。
    check(
        "不同角色给出不同的演出版本",
        (order_of("leader"), skills_of("leader")) != (order_of("officer"), skills_of("officer")),
        f"leader={order_of('leader')} officer={order_of('officer')}",
    )
    check(
        "角色差异体现为编排差异，而非仅字幕",
        skills_of("leader") != skills_of("officer") or order_of("leader") != order_of("officer"),
    )

    # ---- 编排路径：有密钥应走模型，没密钥必须明确回退且给出原因 ----
    # 早先这里写死「engine 必为 rule」，是只按离线环境写的断言；
    # 配了模型之后它会把「正常走模型」判成失败，属于测试跟不上环境。
    meta = results["officer"].get("meta", {})
    llm_ready = bool((health.get("llm") or {}).get("configured")) or bool((health.get("llm") or {}).get("mock"))
    if llm_ready:
        check(
            "已配置模型：走模型路径，或明确给出回退原因",
            results["officer"]["engine"] in ("llm-tools", "llm-json") or bool(meta.get("fallbackReason")),
            f"{results['officer']['engine']} fallback={meta.get('fallbackReason')}",
        )
    else:
        check("无密钥：engine 回退为 rule", results["officer"]["engine"] == "rule", results["officer"]["engine"])
        check("无密钥：给出回退原因", bool(meta.get("fallbackReason")), json.dumps(meta, ensure_ascii=False)[:160])

    # ---- XML ----
    xml_text = results["officer"]["xml"]
    try:
        root = ET.fromstring(xml_text)
        scenes_xml = root.findall("scene")
        check("XML 可解析", True)
        check("XML 幕数与 JSON 一致", len(scenes_xml) == len(results["officer"]["scenes"]), f"{len(scenes_xml)}")
        check("XML 含 effect/duration/paragraph 属性", all("effect" in s.attrib and "duration" in s.attrib for s in scenes_xml))
        check("XML 声明 generator", "xiyue-agent" in xml_text)
    except ET.ParseError as exc:
        check("XML 可解析", False, str(exc))

    # ---- 自然语言微调 ----
    base_scenes = results["officer"]["scenes"]
    status, cmd = call("/api/command", {
        "paragraphs": SAMPLE,
        "role": "officer",
        "scenes": base_scenes,
        "command": "让第三段闪烁起来",
    })
    check("command 200", status == 200, str(cmd)[:160])
    check("识别为 set-skill", cmd.get("intent") == "set-skill", cmd.get("intent"))
    check("命中的段落是第 3 段", cmd.get("matched", {}).get("paragraph") == 2, str(cmd.get("matched")))
    check("命中的技能是 blink", cmd.get("matched", {}).get("skill") == "blink", str(cmd.get("matched")))

    status, bump = call("/api/command", {
        "paragraphs": SAMPLE, "role": "officer",
        "scenes": base_scenes, "command": "整体更炫一点",
    })
    before = sum(s["intensity"] for s in base_scenes)
    after = sum(s["intensity"] for s in bump.get("scenes", []))
    check("整体调强度生效", bump.get("intent") == "bump" and after > before, f"{before} -> {after}")

    status, removed = call("/api/command", {
        "paragraphs": SAMPLE, "role": "officer",
        "scenes": base_scenes, "command": "去掉第四段",
    })
    check("删除指令生效", removed.get("intent") == "remove" and len(removed["scenes"]) < len(base_scenes),
          str(removed.get("intent")))

    status, unknown = call("/api/command", {
        "paragraphs": SAMPLE, "role": "officer",
        "scenes": base_scenes, "command": "把这份文件变好看",
    })
    check("听不懂时给可操作原因", unknown.get("intent") == "unknown" and bool(unknown.get("reason")), str(unknown)[:160])

    # ---- 错误处理 ----
    status, err = call("/api/analyze", {"paragraphs": [], "text": "", "role": "officer"})
    check("空文档返回 422", status == 422, f"{status} {err}")
    check("422 的 detail 是人话", "空" in json.dumps(err, ensure_ascii=False), json.dumps(err, ensure_ascii=False))

    # ---- 编排流水线：定义、建任务、依赖拦截 ----
    status, pipe = call("/api/pipeline")
    ids = [s["id"] for s in pipe.get("stages", [])]
    check("流程定义可读", status == 200 and len(ids) >= 4, str(ids))
    check("流程含判类型/定关键点/定幕数/逐幕编排",
          {"classify", "outline", "plan", "perform"} <= set(ids), str(ids))
    check("每个模型步骤都带提示词",
          all(s["prompt"].strip() for s in pipe["stages"] if s["kind"] == "llm"),
          str([s["id"] for s in pipe["stages"] if s["kind"] == "llm" and not s["prompt"].strip()]))

    status, made = call("/api/jobs", {"paragraphs": SAMPLE, "docId": "pipe-http", "role": "officer"})
    job = made.get("job") or {}
    check("建任务成功", status == 200 and bool(job.get("id")), str(status))
    check("建任务即完成载入步骤", (job.get("stages") or {}).get("ingest", {}).get("status") == "done",
          json.dumps(job.get("stages"), ensure_ascii=False)[:160])
    check("载入产物含页码", bool((job.get("artifacts") or {}).get("ingest", {}).get("paragraphs", [{}])[0].get("page")),
          json.dumps((job.get("artifacts") or {}).get("ingest"), ensure_ascii=False)[:140])

    if job.get("id"):
        status, blocked = call(f"/api/jobs/{job['id']}/stages/perform/run", {"force": False})
        check("跳步被接口拦住", status == 409, f"{status} {json.dumps(blocked, ensure_ascii=False)[:140]}")
        status, bad = call(f"/api/jobs/{job['id']}/stages/nope/run", {"force": False})
        check("未知步骤返回 404", status == 404, str(status))
        status, edited = put(f"/api/jobs/{job['id']}/stages/ingest", {"artifact": {"paragraphCount": 1}})
        check("产物可人工回写", status == 200 and
              edited["job"]["artifacts"]["ingest"].get("paragraphCount") == 1,
              f"{status} {json.dumps(edited, ensure_ascii=False)[:120]}")
        status, noxml = call(f"/api/jobs/{job['id']}/xml")
        check("未跑完时 XML 为空但不报错", status == 200 and noxml.get("xml") == "", str(status))

        # ---- 修订口子：路由与错误边界（行为细节在 tests/revision_check.py） ----
        status, units = call(f"/api/jobs/{job['id']}/units")
        check("可修订单元接口可达", status == 200 and units.get("count") == 0,
              f"{status} {json.dumps(units, ensure_ascii=False)[:120]}")
        status, conv = call(f"/api/jobs/{job['id']}/conversation")
        check("对话历史接口可达", status == 200 and conv.get("count") == 0, str(status))
        status, cleared = delete(f"/api/jobs/{job['id']}/conversation")
        check("对话历史可清空", status == 200 and cleared.get("count") == 0, str(status))
        status, early = call(f"/api/jobs/{job['id']}/scenes/s1/retry", {"instruction": "换一个"})
        check("没有逐幕产物时拒绝重试", status == 409, f"{status} {json.dumps(early, ensure_ascii=False)[:120]}")
        status, empty = call(f"/api/jobs/{job['id']}/chat", {"message": ""})
        check("空修改要求被拒绝", status == 422, str(status))

    # ---- 静态前端 ----
    # 前端已工程化（Vite 构建，dist 由本服务托管）：首页只有 #app 与 /assets/*.js，
    # 不再是以前那份把接口地址写在 HTML 里的 static/stage.html。
    # 所以「前端有没有指向 /api/analyze」要去打包产物里看，而不是看首页源码。
    with urllib.request.urlopen(BASE + "/", timeout=10) as resp:
        html = resp.read().decode("utf-8")
    check("首页可访问", resp.status == 200)
    check("首页挂上了构建产物", 'id="app"' in html and "/assets/" in html, str(len(html)))
    check("前端不再出现密钥输入框", "aiKey" not in html)
    bundle = ""
    for m in re.finditer(r'src="(/assets/[^"]+\.js)"', html):
        try:
            with urllib.request.urlopen(BASE + m.group(1), timeout=10) as resp:
                bundle += resp.read().decode("utf-8", "ignore")
        except Exception:
            pass
    check("前端指向 /api/analyze（打包产物里）", "/api/analyze" in bundle, str(len(bundle)))

    with urllib.request.urlopen(BASE + "/admin", timeout=10) as resp:
        console = resp.read().decode("utf-8")
    check("后台管理是编排工作台", "编排工作台" in console and "/api/jobs" in console, str(len(console)))
    check("工作台能改提示词", "/api/pipeline" in console and "提示词" in console)

    print(f"\n{'=' * 52}")
    print("全部通过" if not FAIL else f"失败 {len(FAIL)} 项: {', '.join(FAIL)}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    raise SystemExit(main())
