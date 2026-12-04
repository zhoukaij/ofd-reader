"""阅读增强产物（报告层）。规则引擎，不调模型。"""
from .reader import (
    build_artifacts,
    build_keypoints,
    build_numbers,
    build_outline,
    build_summary,
    build_tasks,
    build_terms,
    build_timeline,
    explain_term,
    search_document,
)

__all__ = [
    "build_artifacts",
    "build_keypoints",
    "build_numbers",
    "build_outline",
    "build_summary",
    "build_tasks",
    "build_terms",
    "build_timeline",
    "explain_term",
    "search_document",
]
