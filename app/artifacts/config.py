"""产物层后台管控配置：支持热更新，无需重启服务。

配置文件落盘在 `pipelines/artifacts.json`（与 `performance.json` 同目录）。
默认全量开启、mode='auto'（有密钥走规则+AI增强，无密钥自动走纯规则）。
"""
from __future__ import annotations

import copy
import hashlib
import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .. import config

ARTIFACTS_FILE: Path = config.ROOT / "pipelines" / "artifacts.json"
_LOCK = threading.Lock()

DEFAULT_ARTIFACTS_CONFIG: dict[str, Any] = {
    "mode": "auto",  # auto | rule | llm
    "enabled": {
        "meta": True,
        "outline": True,
        "summary": True,
        "keypoints": True,
        "tasks": True,
        "timeline": True,
        "numbers": True,
        "charts": True,
        "risks": True,
        "citations": True,
        "terms": True,
    },
    "limits": {
        "maxTasks": 12,
        "maxNumbers": 12,
        "maxTermsTotal": 12,
        "maxTermsPerPage": 3,
        "maxRisks": 10,
        "maxCitations": 10,
    },
    "chartTypes": ["bar", "pie", "timeline"],
}

MODULE_LABELS: dict[str, str] = {
    "meta": "公文元数据",
    "outline": "结构大纲",
    "summary": "摘要概括",
    "keypoints": "核心要点",
    "tasks": "督办任务",
    "timeline": "时间轴",
    "numbers": "指标台账",
    "charts": "数据图表",
    "risks": "红线与问责",
    "citations": "法规依据",
    "terms": "政策释义",
}


def _normalize(raw: dict[str, Any] | None) -> dict[str, Any]:
    out = copy.deepcopy(DEFAULT_ARTIFACTS_CONFIG)
    if not isinstance(raw, dict):
        return out
    mode = str(raw.get("mode", out["mode"])).strip().lower()
    if mode in ("auto", "rule", "llm"):
        out["mode"] = mode

    enabled = raw.get("enabled")
    if isinstance(enabled, dict):
        for k in out["enabled"]:
            if k in enabled:
                out["enabled"][k] = bool(enabled[k])

    limits = raw.get("limits")
    if isinstance(limits, dict):
        bounds = {
            "maxTasks": (1, 30),
            "maxNumbers": (1, 30),
            "maxTermsTotal": (0, 30),
            "maxTermsPerPage": (0, 8),
            "maxRisks": (1, 20),
            "maxCitations": (1, 20),
        }
        for k, (lo, hi) in bounds.items():
            if k in limits:
                try:
                    val = int(limits[k])
                    out["limits"][k] = max(lo, min(hi, val))
                except (TypeError, ValueError):
                    pass

    charts = raw.get("chartTypes")
    if isinstance(charts, list):
        valid = [c for c in charts if c in ("bar", "pie", "timeline")]
        if valid:
            out["chartTypes"] = list(dict.fromkeys(valid))

    return out


def fingerprint(cfg: dict[str, Any]) -> str:
    payload = json.dumps(cfg, ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]


def load_artifacts_config() -> dict[str, Any]:
    with _LOCK:
        if ARTIFACTS_FILE.exists():
            try:
                raw = json.loads(ARTIFACTS_FILE.read_text(encoding="utf-8"))
                cfg = _normalize(raw)
                return {**cfg, "fingerprint": fingerprint(cfg)}
            except Exception:
                pass
        cfg = copy.deepcopy(DEFAULT_ARTIFACTS_CONFIG)
        return {**cfg, "fingerprint": fingerprint(cfg)}


def save_artifacts_config(payload: dict[str, Any]) -> dict[str, Any]:
    cfg = _normalize(payload)
    with _LOCK:
        ARTIFACTS_FILE.parent.mkdir(parents=True, exist_ok=True)
        to_save = {
            **cfg,
            "updatedAt": datetime.now(timezone.utc).isoformat(),
        }
        ARTIFACTS_FILE.write_text(
            json.dumps(to_save, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    return {**cfg, "fingerprint": fingerprint(cfg)}


def reset_artifacts_config() -> dict[str, Any]:
    with _LOCK:
        if ARTIFACTS_FILE.exists():
            ARTIFACTS_FILE.unlink()
    cfg = copy.deepcopy(DEFAULT_ARTIFACTS_CONFIG)
    return {**cfg, "fingerprint": fingerprint(cfg)}
