import { onBeforeUnmount } from 'vue'
import { registerBuiltinFonts } from './builtin-fonts.js'

// 两个编辑器和出片草稿共享 document.fonts。同一文件只注册一次，等画布用到才加载。
const uploaded = new Map()
const editors = new Set()

function remove(file) {
  document.fonts.delete(uploaded.get(file).face)
  uploaded.delete(file)
}

export function useEditorFonts(onError) {
  const editor = { onError }
  editors.add(editor)
  onBeforeUnmount(() => {
    editors.delete(editor)
    if (!editors.size) for (const file of uploaded.keys()) remove(file)
  })
  return fonts => {
    if (!editors.has(editor)) return
    registerBuiltinFonts(fonts.builtin)
    const files = new Set(fonts.uploaded.map(font => font.file))
    for (const file of uploaded.keys()) if (!files.has(file)) remove(file)
    for (const { file, cssFamily, family, revision } of fonts.uploaded) {
      if (!cssFamily || (uploaded.has(file) && uploaded.get(file).revision === revision)) continue
      if (uploaded.has(file)) remove(file)
      try {
        const url = 'pp://media/print-fonts/' + encodeURIComponent(file) + '?v=' + encodeURIComponent(revision || '')
        const face = new FontFace(cssFamily, `url("${url}")`)
        document.fonts.add(face)
        uploaded.set(file, { face, revision })
        face.loaded.catch(() => {
          if (uploaded.get(file)?.face !== face) return
          remove(file)
          for (const item of editors) item.onError?.(family)
        })
      } catch (err) {
        console.warn(`[font] 注册失败 ${file}:`, err)
      }
    }
  }
}
