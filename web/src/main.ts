import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'
import { useDocStore } from './stores/doc'
import { initTheme } from './lib/theme'
import './styles/tokens.css'

// 先定主题再挂载：否则首帧是亮色，暗色用户会看到一下白闪
initTheme()

const pinia = createPinia()
const app = createApp(App).use(pinia).use(router)

/**
 * 当前文档在挂载前就恢复（上次的正文，或内置示例）。
 *
 * 这样直接打开 /stage 也有同一份文档可演；
 * 否则舞台会回落到站点自带的 doc.json —— 那是另一份公文，
 * 用户会看到「装置页是临江市、舞台是南通市」这种对不上的情况。
 */
useDocStore(pinia).restore()

app.mount('#app')
