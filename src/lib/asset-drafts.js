import { onBeforeUnmount } from 'vue'

// KeepAlive retains unsaved edits even when another view owns the screen.
// Read these lazily at scan and confirmation time, without deep watchers.
const providers = new Map()
export function registerAssetDraft(view, read) {
  providers.set(view, read)
  onBeforeUnmount(() => { if (providers.get(view) === read) providers.delete(view) })
}

export function draftAssetIds(except) {
  const ids = new Set()
  for (const [view, read] of providers) {
    if (view !== except) for (const id of read()) ids.add(id)
  }
  if (except !== 'designer') {
    const draft = localStorage.getItem('printpress-background-designer-draft-v1')
    if (draft) {
      const assets = JSON.parse(draft)?.design?.assets
      if (!assets || typeof assets !== 'object' || Array.isArray(assets)) throw Error('无法核对本地底图草稿，请先检查草稿')
      for (const id of Object.keys(assets)) ids.add(id)
    }
  }
  return [...ids]
}
