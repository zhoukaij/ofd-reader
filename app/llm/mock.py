"""假模型：专门用来验证「工具调用解析 + 参数校验」这条链路。

它不是「随便返回点什么」的桩，而是**一份真实格式的 OpenAI 响应**，
先按两阶段协议交一份合法的 analyze_document（否则阶段二的幕会被「没读懂就演」拒掉），
再在里面故意混进模型最常犯的四类错：

1. `explode` —— 编造技能；
2. `countup` 但 target 是原文里没有的句子；
3. `blink` 强度 9、时长 99999ms；
4. `rotate3d` 与上一幕同段同技能同落点（会被合并）。

响应仍然走 `OpenAICompatibleProvider._parse` 真实解析路径，
所以只要这条测试绿了，就说明解析层与守护层都是真在跑，而不是被 mock 绕过。
"""
from __future__ import annotations

import json

from ..pipeline.document import DocModel


def _head_of(text: str, size: int = 8) -> str:
    """从原文头部切一段：保证 anchor 的 phrase 逐字来自原文（校验会拒掉改写）。"""
    return (text or "").strip()[:size].strip()


def build_mock_response(doc: DocModel) -> str:
    title_index = doc.first_index(("title",))
    title_index = 0 if title_index is None else title_index
    body_indices = [p.index for p in doc.paragraphs if p.kind in ("body", "item")]

    # 挑「真正讲数据」的段（含 万公里/%/万元），别拿「3 个月」这种时限段凑数
    strong_data = [
        p.index
        for p in doc.paragraphs
        if any(unit in p.text for unit in ("万公里", "公里", "万元", "亿元", "万人次", "平方米", "%"))
    ]
    # 挑「讲分工」的段：含「负责」，且不是红头（红头里的机关名不是责任主体）
    owner = [
        p.index
        for p in doc.paragraphs
        if "负责" in p.text and p.kind not in ("redhead", "docno", "sign", "date", "title")
    ]
    sign_index = doc.last_index(("sign",))
    sign_index = 0 if sign_index is None else sign_index

    p1 = title_index
    p2 = body_indices[0] if body_indices else title_index
    p3 = strong_data[0] if strong_data else p2
    p4 = owner[0] if owner else (body_indices[-1] if body_indices else p2)
    owner_target = "各区政府" if "各区政府" in doc.text_of(p4) else ""

    def call(call_id: str, name: str, args: dict) -> dict:
        return {
            "id": call_id,
            "type": "function",
            "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)},
        }

    tool_calls = [
        # 阶段一：两阶段协议要求先交文档理解，否则阶段二的幕会被「没读懂就演」拒掉。
        # 这里的 structure / anchors 都从原文切片，保证逐字存在（服务端会校验）。
        call("c0", "analyze_document", {
            "docType": doc.doc_type or "通知",
            "headline": doc.text_of(p1).strip()[:40],
            "addressee": "",
            "coreMessage": "按期推进管网改造，年底前完成立项与资金落实",
            "structure": [
                {"heading": doc.text_of(p1).strip()[:20], "paragraph": p1, "gist": "开篇立题", "role": "目标"},
                {"heading": _head_of(doc.text_of(p3), 12), "paragraph": p3, "gist": "关键指标与时限", "role": "任务"},
                {"heading": _head_of(doc.text_of(p4), 12), "paragraph": p4, "gist": "分工与责任主体", "role": "责任"},
            ],
            "anchors": [
                {"paragraph": p3, "phrase": _head_of(doc.text_of(p3)), "kind": "数据", "significance": "测试用锚点：取自真实数据段"},
                {"paragraph": p4, "phrase": _head_of(doc.text_of(p4)), "kind": "主体", "significance": "测试用锚点：取自责任段"},
            ],
        }),
        call("c1", "add_scene", {
            "paragraph": p1,
            "skill": "reveal",
            "tag": "标题",
            "caption": doc.text_of(p1),
            "why": "文种为通知，标题做开场揭示",
            "intensity": 1.1,
            "dur": 1500,
            "hold": 700,
        }),
        call("c2", "add_scene", {
            "paragraph": p2,
            "skill": "explode",  # 编造的技能，必须被拒
            "tag": "强调",
            "caption": "这一条编了个不存在的特效",
            "why": "测试：未知技能",
        }),
        call("c3", "add_scene", {
            "paragraph": p3,
            "skill": "countup",
            "tag": "关键数据",
            "target": "原文里根本不存在的数字 999 万吨",  # 必须被替换或清空
            "caption": "关键数据",
            "why": "测试：target 不在原文",
            "intensity": 1.0,
            "dur": 1400,
            "hold": 600,
        }),
        call("c4", "add_scene", {
            "paragraph": p3,
            "skill": "blink",
            "tag": "时限",
            "caption": "硬时限",
            "why": "测试：参数越界",
            "intensity": 9,
            "dur": 99999,
            "hold": 88888,
        }),
        call("c5", "add_scene", {
            "paragraph": p4,
            "skill": "rotate3d",
            "tag": "责任主体",
            "target": owner_target,
            "caption": "责任主体",
            "why": "责任主体逐字旋转",
            "intensity": 1.1,
            "dur": 1300,
            "hold": 600,
        }),
        call("c6", "add_scene", {
            "paragraph": p4,
            "skill": "rotate3d",  # 与上一幕同段同技能，应被合并
            "tag": "责任主体",
            "target": owner_target,
            "caption": "重复的一模",
            "why": "测试：重复幕",
        }),
        call("c7", "add_scene", {
            "paragraph": sign_index,
            "skill": "stamp",
            "tag": "签发",
            "caption": "落款签发",
            "why": "收尾用印章落定",
            "intensity": 1.0,
            "dur": 1000,
            "hold": 900,
        }),
        call("c8", "finish", {"summary": "先交文档理解，再提交 7 幕，含 4 个故意错误"}),
    ]

    payload = {
        "id": "mock-completion",
        "object": "chat.completion",
        "model": "mock-director",
        "choices": [
            {
                "index": 0,
                "message": {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": tool_calls,
                },
                "finish_reason": "tool_calls",
            }
        ],
        "usage": {"prompt_tokens": 1200, "completion_tokens": 320, "total_tokens": 1520},
    }
    return json.dumps(payload, ensure_ascii=False)
