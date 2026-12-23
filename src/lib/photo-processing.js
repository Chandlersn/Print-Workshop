import { reactive, ref } from 'vue'
// Display-only backgrounds. Never include these colors in a print recipe.
export const photoBackgrounds = [
  { id: 'grid', name: '透明', color: '' }, { id: 'light', name: '白底', color: '#ffffff' },
  { id: 'blue', name: '蓝底', color: '#307bcf' }, { id: 'dark', name: '深色', color: '#19212d' }
]
export const photoProcessingRevision = ref(0)
export const photoProcessingDrafts = reactive({})
export const photoProcessingSample = ref(null)
export function photoProcessingChanged() { photoProcessingRevision.value++ }
if (typeof window !== 'undefined' && window.printpress?.onPhotoProcessingProgress) {
  window.printpress.onPhotoProcessingProgress(payload => { if (payload.automatic && payload.phase === 'completed') photoProcessingChanged() })
}
