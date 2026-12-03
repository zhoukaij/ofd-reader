/**
 * 把舞台依赖的静态资源从 static/ 同步到 web/public/。
 *
 * 为什么不是手动复制：doc.json 与字体是和 OFD 样张绑定的，
 * 一旦改样张只改 static 就会让构建产物用旧文档，且很难察觉。
 * 构建前自动同步，两份永远一致。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'static')
const DST = join(ROOT, 'web', 'public')

mkdirSync(DST, { recursive: true })

const files = ['doc.json']
let n = 0
for (const f of files) {
  const from = join(SRC, f)
  if (!existsSync(from)) {
    console.warn('[sync-assets] 缺少 ' + f + '，跳过')
    continue
  }
  copyFileSync(from, join(DST, f))
  n++
}

// 字体目录整棵同步（@font-face 按 fonts/font_*.ttf 引用）
if (existsSync(join(SRC, 'fonts'))) {
  cpSync(join(SRC, 'fonts'), join(DST, 'fonts'), { recursive: true })
  n++
}

// 印章等图片：image_<res>.png
for (const f of readdirSync(SRC)) {
  if (/^image_.*\.png$/.test(f)) {
    copyFileSync(join(SRC, f), join(DST, f))
    n++
  }
}

console.log('[sync-assets] 已同步 ' + n + ' 项到 web/public')
