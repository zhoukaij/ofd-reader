/**
 * 主题：宣纸书房（light，默认）/ 夜场（dark）。
 *
 * 只用 html[data-theme] 一个开关，色值全在 styles/tokens.css：
 *   亮 → :root 默认
 *   暗 → html[data-theme='dark'] 覆盖
 * 组件里不要再判断主题自己换色，否则切一半。
 *
 * 存在 localStorage：刷新、换页都跟着上次的选择。
 * 读不到（隐私模式 / 首次）就当亮色 —— 这是"读公文"的默认姿势。
 */
export type Theme = 'light' | 'dark'

const KEY = 'xiyue.theme'

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
}

export function applyTheme(t: Theme): void {
  if (t === 'dark') document.documentElement.dataset.theme = 'dark'
  else delete document.documentElement.dataset.theme
  try {
    localStorage.setItem(KEY, t)
  } catch {
    /* 隐私模式写不进去就算了，不影响本次 */
  }
}

/** 入口调用一次。index.html 里还有一小段同样的逻辑，负责首屏不闪。 */
export function initTheme(): void {
  let t: Theme = 'light'
  try {
    t = localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light'
  } catch {
    t = 'light'
  }
  if (t === 'dark') document.documentElement.dataset.theme = 'dark'
}

export function toggleTheme(): Theme {
  const next: Theme = currentTheme() === 'dark' ? 'light' : 'dark'
  applyTheme(next)
  return next
}
