/**
 * 全局快捷键的让路规则 —— 全项目只此一份。
 *
 * 键盘监听分散在四处：装置页引擎、3D 舞台引擎、DeviceView、StageView。
 * 各写各的判断就一定会漏，而且已经漏过：在「让 AI 重编」输入框里打一句中文，
 * 空格把演出打开了、字母 f 弹出阅读器、Escape 把右栏关了。
 *
 * 规则只有一句：**焦点在控件上时，键归控件**。
 * 空格是输入、f 是字母、方向键是调滑杆、Escape 是取消输入——
 * 这些都不该被解释成「继续 / 阅读器 / 切幕 / 关面板」。
 *
 * 注意 stage/engine.js 里另有一份同名实现：那份是 static/stage.html 的抽取产物，
 * 要能脱离工程单独打开，无法 import。改这里时顺手对齐那一份（tests/keys_check.ts 会比对）。
 */
const CONTROL_TAGS = new Set(['input', 'textarea', 'select', 'button'])

export function shortcutBlocked(target: EventTarget | null): boolean {
  if (!target) return false
  const node = target as Node
  const el = (node.nodeType === 3 ? node.parentElement : node) as HTMLElement | null
  if (!el || el.nodeType !== 1) return false
  if (CONTROL_TAGS.has(String(el.tagName || '').toLowerCase())) return true
  /* contenteditable 的子孙元素也拿不到 tagName 判断，只能问浏览器 */
  return el.isContentEditable === true
}
