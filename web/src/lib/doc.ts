/**
 * 纯文本 → 版式段落。工作台里用户直接粘一份公文时用。
 *
 * 规则与装置页 parseGongwen 对齐：红头 / 文号 / 标题 / 主送 / 章节 / 条款 / 落款。
 * 以前这里把首行一律当标题，长示例的首行是「××局文件」，建出来的任务连标题都错；
 * 现在四份入口（工作台 / 装置页 / 3D 舞台 / 阅读器）共用同一份正文和同一套切段规则。
 */
import { DEFAULT_DOC_TEXT } from './gongwen'

export interface Block {
  k: string
  t: string
}

export function parseDoc(raw: string): Block[] {
  const lines = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)

  let titleTaken = false
  return lines.map((t, i) => {
    let k = 'body'
    if (i === 0 && t.length <= 24 && /(文件|公文)$/.test(t)) k = 'redhead'
    else if (/〔\d{4}〕\s*\d+\s*号/.test(t)) k = 'docno'
    else if (
      !titleTaken && i <= 4 &&
      /(通知|通报|决定|意见|报告|请示|函|命令|纪要)$/.test(t) && t.length >= 6
    ) { k = 'title'; titleTaken = true }
    else if (i <= 4 && /[：:]$/.test(t) && t.length <= 40) k = 'addr'
    else if (/^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/.test(t)) k = 'date'
    else if (i === lines.length - 2 && t.length <= 24) k = 'sign'
    else if (/^[一二三四五六七八九十]+、/.test(t)) k = 'h2'
    else if (/^（[一二三四五六七八九十]+）/.test(t)) k = 'item'
    // 短文档首行没有红头/文号/文种后缀时，仍按旧规则当标题
    else if (i === 0 && !titleTaken) { k = 'title'; titleTaken = true }
    return { k, t }
  })
}

export const SAMPLE_DOC = DEFAULT_DOC_TEXT
