import { DEFAULT_DOC_TEXT, parseGongwen, blockText } from './src/lib/gongwen.ts'
parseGongwen(DEFAULT_DOC_TEXT).forEach((b, i) => {
  console.log(String(i).padStart(2, '0'), b.k, blockText(b).slice(0, 34))
})
