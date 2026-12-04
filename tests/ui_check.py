"""界面一致性检查：同一个控件不许在两个宿主里长成两个样，快捷键不许抢输入框的键。

为什么要这个脚本（都是已经踩过的坑）：
1. 「让 AI 重编」的样式只写进了装置页的 device.css，剧场浮层的 panel.css 没跟上 ——
   同一个输入框，一边是面板里的凹槽输入框，一边是浏览器原生白框 + 原生按钮。
   两份样式各自注入、无法 @import，只能靠断言盯着；
2. 全局键盘监听分散在四处，其中舞台引擎那份一个判断都没有：
   在输入框里打一句中文，f 弹阅读器、空格开演、方向键切幕；
3. 「上移 / 下移」两个按钮既调不出节奏，又把一行里的动作按钮挤成四个。

这些都不是"跑起来没报错"能发现的问题，所以在这里做源码级断言。
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web" / "src"

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass

FAIL: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(f"[{'PASS' if ok else 'FAIL'}] {name}{(' :: ' + detail) if detail and not ok else ''}")
    if not ok:
        FAIL.append(name)


def read(rel: str) -> str:
    return (WEB / rel).read_text(encoding="utf-8")


def css_block(css: str) -> str:
    """取「就地面板」那一段样式（.inline 全部规则），用于两份宿主之间逐字节比对。

    起点选在「就地调参」那条注释而不是某个选择器：这段里少一条规则
    （比如 .tarrow 只写在 panel.css 里），装置页那边就是原生按钮。
    """
    start = css.find("/* 就地调参")
    end_mark = ".inline .fld select{height:26px}"
    end = css.find(end_mark)
    if start < 0 or end < 0:
        return ""
    return css[start:end + len(end_mark)]


def main() -> int:
    device_css = read("device/device.css")
    panel_css = read("panel/panel.css")
    device_js = read("device/engine.js")
    stage_js = read("stage/engine.js")
    device_view = read("views/DeviceView.vue")
    stage_view = read("views/StageView.vue")

    # ---------- 一、就地面板的样式两份必须一致 ----------
    a, b = css_block(device_css), css_block(panel_css)
    check("装置页与剧场浮层都有就地面板的样式块", len(a) > 1200 and len(b) > 1200,
          f"device={len(a)} panel={len(b)}")
    check("两处样式块逐字节一致（少一条规则就退回原生控件）", a == b,
          "两份样式表已经分叉，改一处必须同步另一处")
    check("「作用 / 在纸上改选」那一行两边都有", ".inline .tarrow .pick{" in a and ".inline .tarrow .pick{" in b, "")

    # ---------- 二、输入框与按钮回到面板自己的语言 ----------
    # 亮场里「凹」是更深一档（--sunken），不是更亮。暗场那套 --surface 是凸起，
    # 搬到宣纸底上就是一个浮起来的白块 —— 这条断言盯的就是别退回去。
    check("输入框用凹槽底 var(--sunken)（与 .fld select 一致）",
          "background:var(--sunken)" in a, a[:200])
    aiq_block = a.split(".inline .aiq{")[1][:400] if ".inline .aiq{" in a else ""
    check("输入框不再用 --raise-*（那是「浮起来的一块」，与旁边的下拉相反）",
          "--raise-1" not in aiq_block and "--raise-2" not in aiq_block, aiq_block[:160])
    check("输入框焦点只改描边、不换底色", ".inline .aiq:focus{border-color:var(--gold-line)}" in a, "")
    check("AI 按钮复用 .acts 那一套，没有第二套按钮规格",
          ".inline .aiacts" not in device_css and ".inline .aiacts" not in panel_css, "")
    check("同列控件等高（下拉 26px = 按钮 26px）",
          ".inline .fld select{height:26px}" in a and "height:26px" in a.split(".inline .aiq{")[1][:120], "")

    # ---------- 三、上移 / 下移 已删干净 ----------
    check("剧本行里没有「上移 / 下移」按钮",
          'data-act="up"' not in device_js and 'data-act="down"' not in device_js, "")
    check("对应的 up / down 分支也删了（不留死代码）",
          "act === 'up'" not in device_js and "act === 'down'" not in device_js, "")

    # ---------- 四、四个键盘入口都挂上了让路判断 ----------
    check("装置页引擎的键盘监听让路",
          "if (shortcutBlocked(e.target)) return;" in device_js, "")
    check("3D 舞台引擎的键盘监听让路（原来一个判断都没有）",
          "if(shortcutBlocked(e.target)) return;" in stage_js, "")
    check("DeviceView 的 Escape 让路（不再从输入框里关右栏）",
          "shortcutBlocked(e.target)" in device_view, "")
    check("StageView 的 Escape 让路",
          "shortcutBlocked(e.target)" in stage_view, "")
    check("四个入口用的是同一份实现（lib/keys）",
          all("shortcutBlocked" in s and "@/lib/keys" in s
              for s in (device_js, stage_js, device_view, stage_view)), "")

    # ---------- 五、AI 输入的键盘语义 ----------
    check("输入框里的键不再冒泡给全局监听", "e.stopPropagation()" in device_js.split("aiq.onkeydown")[1][:400], "")
    check("中文输入法选词用的 Enter 不当成提交",
          "isComposing" in device_js.split("aiq.onkeydown")[1][:400], "")

    # ---------- 六、亮底上不许再出现写死的白底 ----------
    chat_focus = [ln for ln in device_css.splitlines() if ".chat-bar input:focus" in ln]
    check("装置页的聊天输入框焦点不再写死 #fff", chat_focus and "#fff" not in chat_focus[0],
          str(chat_focus))

    # ---------- 七、工作界面亮 / 演示区暗（这条分界是刻意的） ----------
    # 换肤最容易出的错是「改到一半」：面板亮了、顶栏还暗，或者反过来。
    # 同时要守住另一头 —— 纸、字幕、页码 HUD 属于剧场，跟着一起亮就把「关灯」毁了。
    stage_css = read("stage/stage.css")

    check("编排台用宣纸令牌，不再是暗玻璃",
          "--bg2:#f3efe5" in panel_css and "rgba(14,16,21" not in panel_css
          and "backdrop-filter:blur(20px)" not in panel_css, "")

    check("顶栏与播放条、三块浮层（分镜表/演出编辑/编排幕表）共用同一组亮令牌",
          "#stagehead, #stagebar, #cue, #fxPanel, #scLayer{" in stage_css and "--bg2:#f3efe5" in stage_css, "")

    # 这两块曾经是裸标签选择器（header{} / footer{}），而 stage.css 是全局注入的，
    # 结果组件里任何一个 <footer>（产物卡片底部那行）都会被变成 fixed 的暖白底栏，
    # 铺在纸页上就是一条白杠。选择器必须是 id，这条守住「不许回退成标签选择器」。
    check("舞台顶栏/播放条用 id 选择器，不用裸标签（否则污染组件内的同名标签）",
          "#stagehead{" in stage_css and "#stagebar{" in stage_css
          and "\nheader{" not in stage_css and "\nfooter{" not in stage_css, "")

    hdr = stage_css.split("#stagehead{")[1][:320] if "#stagehead{" in stage_css else ""
    check("顶栏底色走令牌，不再写死 rgba(6,7,10)",
          "background:var(--surface)" in hdr and "rgba(6,7,10" not in hdr, hdr[:160])

    foot = stage_css.split("#stagebar{")[1][:460] if "#stagebar{" in stage_css else ""
    check("底部播放条是独立亮面操作条，不再压在画面下缘",
          "background:var(--surface)" in foot and "border-radius:14px" in foot
          and "left:24px" in foot and "rgba(6,7,10" not in foot, foot[:160])

    # 阅读态是同一份界面的另一层：只把亮场令牌在这一层重声明一次，
    # 用的还是全局那套名字。曾经这里另立过一套 --rs-*，同一个右栏出现两种
    # 视觉语言；产物面板还被单独放进阅读模式的侧栏，等于给同一件事做两套界面。
    spatial_css = read("components/spatial-reading.css")
    reader_block = stage_css.split("#reader{")[1][:1100] if "#reader{" in stage_css else ""
    check("阅读态沿用全局令牌名，不另立第二套色板",
          "--surface:#fbf8f0" in reader_block and "--txt:#23252a" in reader_block
          and not re.search(r"--rs-[a-z0-9-]+\s*:", stage_css)
          and not re.search(r"--rs-[a-z0-9-]+\s*:", spatial_css), "")
    check("阅读态不再有独立的产物侧栏（产物在主界面编排台的「产物」页）",
          "#rside" not in stage_css and "#rside" not in spatial_css
          and not (WEB / "components" / "ReaderSide.vue").exists(), "")
    check("产物页在编排台里，与其余三页共用 panel.css",
          (WEB / "panel" / "ArtifactsPane.vue").exists()
          and 'data-pane="art"' in read("panel/Panel.vue")
          and "#pane-art{" in panel_css
          and "reader-side" not in panel_css, "")

    # 顶栏 / 底部播放条从裸 header / footer 改成了 #stagehead / #stagebar。
    # 改名时最容易漏的是「别人的让位规则」：panel.css 里 body.panel-open header{right:392px}
    # 这种写法在改名后不会报错，只是静默失效 —— 右栏一滑出来就压在顶栏按钮和播放条上，
    # 看起来像"工具栏互相遮挡"。这里把两边的选择器钉在一起。
    check("编排台让位用的是顶栏/播放条的现名，不是裸 header/footer",
          "body.panel-open #stagehead{right:392px}" in panel_css
          and "body.panel-open #stagebar{" in panel_css
          and "panel-open header" not in panel_css
          and "panel-open footer" not in panel_css, "")
    check("舞台的顶栏/播放条规则不再用裸标签选择器",
          not re.search(r"(^|[\s,>])header\s*[{,]", stage_css)
          and not re.search(r"(^|[\s,>])footer\s*[{,]", stage_css),
          "裸 header/footer 会污染组件里同名的语义标签")
    check("顶栏只保留 阅读 / 特效 / 决策 三个入口",
          all(k not in read("components/StageHost.vue") for k in ("btnSound", "btnCue", "btnRestart")),
          "声音 / 分镜表 / 重播 已按需求移除")

    # 舞台画面不许再承担播放动作：拖选文字时浏览器照样补一个 click，
    # 以前「点空白=暂停/继续」就把选字当成点纸，选区当场被打断。
    click_bind = stage_js.split("addEventListener('click', e=>{")
    check("舞台空白点击不再切换播放（选字不会被当成点纸）",
          len(click_bind) == 1 or "togglePlay()" not in click_bind[-1][:1400],
          f"click 绑定 {len(click_bind) - 1} 处")
    check("在纸面文字上拖动即暂停演出（选字不被逐字出现打断）",
          "downAt" in stage_js and "downAt.x" in stage_js
          and "selectionchange" in stage_js
          and "#stage .seg{cursor:text}" in stage_css, "")

    host = read("components/StageHost.vue")
    check("播放键自带「播放 / 暂停」字样（唯一的开演入口要说明白）",
          'class="lbl"' in host and "lbl.textContent" in stage_js, "")

    check("字幕条仍走暗场配色（kindColor 分 stage / panel 两套）",
          "kindColor(blk.block.k)" in stage_js and "'panel'" in stage_js, "")

    # ---------- 八、段落聚焦（T-008 ①）----------
    # 聚焦最怕两件事：状态记在两处（切换时必然不一致）、聚光与压暗各说各话。
    check("聚焦是引擎里的一份状态，不归各视图自己记",
          "focusP:null, focusPage:null" in stage_js
          and "export function focusParagraph" in stage_js
          and "export function clearParagraphFocus" in stage_js, "")
    check("压暗挂在整张纸上，用 .cur 排除当前节（段落跨行不会漏）",
          ".sheet.para-focus .seg:not(.cur){opacity:" in stage_css, "")
    # 阅读器克隆纸面时曾把 opacity 写成内联 1 —— 内联优先于样式表，压暗规则当场失效，
    # 表现是"点了没反应"，而 DOM 里 .para-focus 明明在。
    check("克隆纸面不再写死内联 opacity（否则压暗被内联盖掉）",
          "sg.style.opacity='';" in stage_js and "sg.style.opacity='1';" not in stage_js, "")
    check("点标题聚焦整节，不是只剩标题一行亮着",
          "function focusGroupOf" in stage_js and "bk==='h1'" in stage_js and "bk==='h2'" in stage_js, "")
    check("Esc 先退聚焦、再退阅读器（一次按键只做一件事）",
          "if(S.focusP!=null){ clearParagraphFocus(); return; }" in stage_js, "")
    check("开演时放开聚焦（演出的明暗归时间轴）",
          "if(v && S.focusP!=null) clearParagraphFocus();" in stage_js, "")
    check("翻页 / 关阅读器 / 重建阅读器都清聚焦",
          stage_js.count("clearParagraphFocus(") >= 6, str(stage_js.count("clearParagraphFocus(")))
    check("StageView 的 Esc 在有聚焦时让给引擎",
          "engine?.stageState?.focusP != null" in stage_view, "")

    # ---------- 九、批注与关联跟着聚焦走（T-008 ②③）----------
    reading = read("components/SpatialReading.vue")
    check("批注按聚焦集合展开，不再整页一次性铺开",
          "focusSet" in reading and "focusedNotes" in reading
          and 'class="reader-annotation focused"' in reading, "")
    check("聚焦时其余批注收成短标记（纸边小点 + 右栏一行）",
          "annotation-dot" in reading and "reader-other" in reading, "")
    check("点标题时右栏说「本节批注」，不是「当前段」",
          "'本节批注'" in reading and "focusSet.size > 1" in reading, "")
    check("关联原文只做文内关联（不请求外部、不调模型）",
          "reader-relation" in reading and "paraEntities" in reading
          and "fetch(" not in reading, "")
    check("关联条目可点，跳到那一段",
          "jumpTo(rel.p" in reading, "")
    check("StageView 把引擎的聚焦状态透给右栏（含整节范围）",
          "xiyue:reading-focus" in stage_view and ':focus-range="focusedRange"' in stage_view, "")

    # ---------- 十、编排过程是真事件，不是占位动画（T-010）----------
    # 曾经的教训：七个写死的「智能体」用 sleep 逐个点亮，后台其实只发一次请求 —— 假装分工。
    # 这里守的是同一件事：过程行必须来自服务端事件流，一条事件对应一次真实动作。
    check("编排台读的是事件流端点",
          "/api/analyze/stream" in device_js and "res.body.getReader()" in device_js, "")
    check("过程行按事件类型分标签渲染（阶段/请求/模型/工具/回执/催办/守护）",
          "TRACE_LABEL" in device_js
          and all(k in device_js for k in ("phase", "round", "reply", "tool", "budget", "nudge", "guard")), "")
    check("过程区在编排中展开、完成后折叠可回看",
          'class="trace"' in device_js and 'm.title === \'编排中\'' in device_js, "")
    check("过程行样式有独立定义（不借步骤行凑）",
          ".trace>summary" in device_css and ".tl.tool" in device_css and ".tb{" in device_css, "")
    check("老后端没有流式接口时退回一次性请求（功能不降级）",
          "streamUnsupported" in device_js and "callApi('/api/analyze'" in device_js, "")
    check("事件到达做了合并重绘（否则滚动条被反复拽到底）",
          "traceTimer" in device_js and "}, 120)" in device_js, "")
    check("编完不自动跳「剧本」页（刚展开的过程会被盖掉）",
          "if ($('#btnOrchestrate')) switchPane('script');" not in device_js, "")

    # ---------- 十一、手动批注（T-012）----------
    # 批注有两层：正则派生的"事实"（只读、随正文重算）与手动写的"判断"（可增删、必须落盘）。
    # 守的是三件事：① 手动批注有自己的数据层，不混进只读那层；② 锚点按原文而非 DOM 节点，
    # 刷新/换页还能找回来；③ 换文档不串。
    anno_lib = read("lib/annotations.ts")
    anno_store = read("stores/anno.ts")
    anno_bar = read("components/AnnoBar.vue")
    check("手动批注有独立数据层（不塞进正则那份 notes）",
          "export interface Annotation" in anno_lib and "findQuote" in anno_lib
          and "xiyue.anno.v1" in anno_store, "")
    check("锚点先认偏移、再按原文找回（DOM 节点会随重排重建）",
          "text.slice(s, s + q.length) === q" in anno_lib and "text.indexOf(q)" in anno_lib, "")
    check("批注按文档指纹分组（换正文不串到新文档上）",
          "docSignature" in anno_lib and "docs.value[sig.value]" in anno_store
          and "MAX_DOCS" in anno_store, "")
    check("同一处同类别再存是改写，不同类别可共存",
          "a.p === input.p && a.start === input.start && a.kind === input.kind" in anno_store, "")
    check("选区换算留在引擎里，工具条不静态 import 引擎（否则把 128KB 拖进首屏）",
          "export function readingSelection" in stage_js
          and "@/stage/engine" not in anno_bar and "props.resolve" in anno_bar, "")
    check("工具条四类齐全，Esc 只收浮条不抢引擎的退聚焦",
          all(k in anno_lib for k in ("deadline", "owner", "risk", "note"))
          and "ANNO_KINDS" in anno_bar and "e.stopPropagation()" in anno_bar, "")
    check("存完收掉选区并收起浮条（否则看起来像没保存）",
          "removeAllRanges()" in anno_bar and "close()" in anno_bar.split("function save()")[1][:400], "")
    check("手动批注并进批注卡，且带删除键",
          "annoStore.list" in reading and "annoId" in reading and "dropAnno" in reading, "")
    check("纸面标记带上段内偏移（同段重复句不会标错位置）",
          "annos: annosByP.get(note.p)" in reading and "a.start + a.quote.length" in stage_js, "")
    check("纸边卡片可点删除（容器 pointer-events:none 时按钮要单独放开）",
          ".anno-x" in read("components/spatial-reading.css")
          and "pointer-events: auto" in read("components/spatial-reading.css"), "")

    print(f"\n{'=' * 50}\n{'全部通过' if not FAIL else '失败: ' + ', '.join(FAIL)}")
    return 0 if not FAIL else 1


if __name__ == "__main__":
    raise SystemExit(main())
