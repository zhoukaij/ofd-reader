import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'

/**
 * 路由即页面边界：
 *  - /         主界面：3D 舞台 + 右栏编排台（编完就在原地重演）
 *  - /console  编排工作台（步骤 / 产物 / 修订）
 *  - /read     直接进舞台的阅读器，不播演出
 *
 * 原来的「装置页」(/，2D 纸页) 已并入主界面：编排与展示曾经分在两个路由，
 * 编完还要再点一次「3D 演出」才看得到效果 —— 那一步没有必要。
 * 2D 纸页的实现仍在 views/DeviceView.vue 与 device/engine.js 中留档，
 * 但不再挂路由：同一份 device 引擎是单例，两个宿主同时存在会串文档与剧本。
 */
const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'stage',
    component: () => import('@/views/StageView.vue'),
    meta: { chrome: false, title: '演出' },
  },
  {
    path: '/stage',
    // 老链接继续可用：/stage?read=1 也要把 query 带过来
    redirect: (to) => ({ path: '/', query: to.query }),
  },
  {
    path: '/console',
    name: 'console',
    component: () => import('@/views/ConsoleView.vue'),
    meta: { chrome: true, title: '编排工作台' },
  },
  {
    path: '/read',
    // 阅读模式复用舞台页（同一份 DOM），用 query 表达意图，避免双实例
    redirect: { path: '/', query: { read: '1' } },
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

export const router = createRouter({
  history: createWebHistory(),
  routes,
})

router.afterEach((to) => {
  const t = (to.meta.title as string | undefined) ?? ''
  document.title = t ? `OFD 阅读器 · ${t}` : 'OFD 阅读器'
})
