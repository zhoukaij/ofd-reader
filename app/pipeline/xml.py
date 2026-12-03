"""场景 XML：给「动态加载模块」用的交付物。

这份 XML 不是给人看的日志，而是专利里那套「场景文件驱动播放」的落地形态：
`page` + `paragraph` 定位版式层对象，`effect` 对应技能 id，`duration/hold` 决定时序，
`params` 里的强度与逐字间隔直接喂给渲染器。换成真 OFD 时，只要把 paragraph 换成
OFD 的文本对象 ID（或坐标框），播放调度代码一行不用改。
"""
from __future__ import annotations

from xml.sax.saxutils import escape

from ..pipeline.document import DocModel

GENERATOR = "xiyue-agent/1.2"
# 契约版本：1.0 = 只有 paragraph/effect/duration；1.1 增加 target 的字符与字节偏移；
# 1.2 增加 textIds（OFD 文本对象 ID 列表）与能力协商档位（profile/maxIntensity）。
# 新版属性全是 additive：认 1.0/1.1 的客户端忽略即可，不认的 effect 跳过该幕。
CONTRACT_VERSION = "1.2"


def locate_target(source_text: str, target: str) -> dict[str, int] | None:
    """算出 target 在段落原文里的偏移，供非浏览器端直接挂特效。

    为什么不让 C 端自己匹配：OFD 阅读器里文本常按字形或字节切分，
    在那里做一次 UTF-8 中文子串查找，很容易踩「字节偏移 ≠ 字符偏移」。
    偏移以**归一化后的段落文本**为基准（后端会把首尾空白 strip 掉），
    所以同时给出 charStart（Unicode 码点）与 byteStart（UTF-8 字节）两套，
    外加 pLen 让调用方校验自己手上的段落文本是否与后端一致。
    """
    if not target:
        return None
    start = source_text.find(target)
    if start < 0:
        return None
    char_start = start
    char_end = start + len(target)
    byte_start = len(source_text[:char_start].encode("utf-8"))
    byte_end = byte_start + len(target.encode("utf-8"))
    return {
        "charStart": char_start,
        "charEnd": char_end,
        "byteStart": byte_start,
        "byteEnd": byte_end,
    }


def _cdata(text: str) -> str:
    # CDATA 里不能出现 "]]>"，按规范拆开拼
    return "<![CDATA[" + (text or "").replace("]]>", "]]]]><![CDATA[>") + "]]>"


def build_xml(
    scenes: list[dict],
    doc: DocModel,
    role: str = "officer",
    engine: str = "rule",
    doc_id: str | None = None,
    negotiation: dict | None = None,
) -> str:
    total_ms = sum(int(s.get("dur", 0)) + int(s.get("hold", 0)) for s in scenes)
    lines = []
    for i, scene in enumerate(scenes):
        intensity = float(scene.get("intensity", 1.0))
        stagger = int(round(34 * intensity))
        target_text = str(scene.get("target") or "")
        try:
            p_index = int(scene.get("p"))
        except (TypeError, ValueError):
            p_index = -1
        source_text = doc.text_of(p_index)
        span = locate_target(source_text, target_text)
        span_attr = (
            " " + " ".join(f'{k}="{v}"' for k, v in span.items()) if span else ""
        )
        # C 端特效挂的是 OFD 文本对象 ID，不是字符偏移。有 textObjects 入参时才输出，
        # 老客户端拿不到这个属性就继续用 charStart/byteStart，向后兼容。
        text_ids = doc.text_ids_for(p_index, target_text)
        ids_attr = f' textIds="{",".join(text_ids)}"' if text_ids else ""
        lines.append(
            f'  <scene id="s{i + 1}" page="1" paragraph="{scene.get("p")}"{ids_attr} '
            f'pLen="{len(source_text)}" '
            f'effect="{escape(str(scene.get("skill", "")))}" '
            f'duration="{int(scene.get("dur", 0))}" hold="{int(scene.get("hold", 0))}" '
            f'stagger="{stagger}" intensity="{intensity:.2f}" tag="{escape(str(scene.get("tag", "")))}">\n'
            f"    <text>{_cdata(str(scene.get('text', '')))}</text>\n"
            f"    <target{span_attr}>{_cdata(target_text)}</target>\n"
            f"    <reason>{_cdata(str(scene.get('why', '')))}</reason>\n"
            f"  </scene>"
        )
    body = "\n".join(lines)
    neg_attr = ""
    if negotiation:
        neg_attr = (
            f' profile="{escape(str(negotiation.get("profile", "full")))}"'
            f' maxIntensity="{float(negotiation.get("maxIntensity", 1.3)):.2f}"'
        )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f"<!-- OFD 阅读器 · 场景文件（与 OFD 版式层一一对应）generator={GENERATOR} engine={engine} -->\n"
        f'<performance docId="{escape(doc_id or doc.doc_id)}" docType="{escape(doc.doc_type)}" '
        f'role="{escape(role)}" page="1" total="{(total_ms / 1000):.1f}s"{neg_attr} '
        f'contract="{CONTRACT_VERSION}" generator="{GENERATOR}">\n'
        f"{body}\n"
        "</performance>\n"
    )
