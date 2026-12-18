import { ref, shallowRef, computed, watch, onDeactivated, onBeforeUnmount } from 'vue'

// 单页、对折用一条非空样例。多联保留原始名单顺序和行号，翻页不读取整份名单。
export function useTemplateRecords({ datasetId, template, capacity, design, photoRevision, onError }) {
  const catalog = shallowRef([])
  const sample = shallowRef(null)
  const windowRows = shallowRef(null)
  const page = ref(0)
  const total = computed(() => windowRows.value?.total ?? 0)
  const pages = computed(() => Math.max(1, Math.ceil(total.value / (capacity.value || 1))))
  const start = computed(() => page.value * capacity.value)
  const pending = ref(false)
  const failed = ref(false)
  let readToken = 0
  let photoToken = 0

  async function readWindow(id, offset, reset) {
    const token = ++readToken
    if (reset) {
      catalog.value = []
      sample.value = null
      windowRows.value = null
    }
    pending.value = !!id
    failed.value = false
    if (!id) return
    try {
      const result = await window.printpress.fieldCatalog(id, true, offset)
      if (token !== readToken || id !== datasetId.value) return
      if (reset) {
        catalog.value = result.fields
        sample.value = result.sample
      }
      if (result.records) windowRows.value = { offset, rows:result.records, total:result.total }
    } catch (error) {
      if (token === readToken) { failed.value = true; onError(error) }
    } finally {
      if (token === readToken) pending.value = false
    }
  }
  function loadCatalog(id, keepPage = false) {
    if (!keepPage) page.value = 0
    return readWindow(id, capacity.value ? start.value : undefined, true)
  }
  // 宽高微调经常在相邻的行列数间往返。缓存相同起点的文字数据，照片只处理可见部分。
  const bufferSize = computed(() => capacity.value <= 32 ? 32 : capacity.value <= 128 ? 128 : 400)
  const buffer = computed(() => {
    const data = windowRows.value
    if (!data) return []
    const index = start.value - data.offset
    return index < 0 ? [] : data.rows.slice(index, index + bufferSize.value)
  })
  const records = computed(() => {
    if (!capacity.value) return sample.value ? [sample.value] : []
    if (buffer.value.length < Math.min(capacity.value, total.value - start.value)) return []
    return buffer.value.slice(0, capacity.value)
  })
  watch(capacity, () => { page.value = 0 })
  watch([pages, windowRows], ([count, data]) => {
    if (data) page.value = Math.min(page.value, count - 1)
  })
  watch([start, capacity, pending], () => {
    if (!capacity.value || !datasetId.value || pending.value || failed.value || !catalog.value.length) return
    if (windowRows.value && (!total.value || records.value.length)) return
    readWindow(datasetId.value, start.value, false)
  })

  // 同一个读取窗口内只查新增的人员。调尺寸、前后翻页时保留已显示的照片，
  // 切换名单、模板、处理版本或重新读表后立即作废。最多保留一批 400 行。
  const photos = shallowRef(new Map())
  const templateId = computed(() => template.value?.id)
  const checked = new Set()
  const sources = [datasetId, design, templateId, photoRevision, windowRows, sample]
  watch([records, ...sources], async ([rows, ...scope], [, ...previous]) => {
    if (scope.some((value, i) => value !== previous[i])) {
      photoToken++
      checked.clear()
      if (photos.value.size) photos.value = new Map()
    }
    const [id, doc, tplId] = scope
    if (!id || !doc || !rows.length) return
    const columns = [...new Set(doc.layers.filter(l => l.variable && l.visible && !l.editorOnly).map(l => l.bindColumn))]
    if (!columns.length) return
    const added = rows.filter(r => !checked.has(r.id))
    if (!added.length) return
    const token = photoToken
    for (const row of added) checked.add(row.id)
    try {
      const report = await window.printpress.photoReport({
        datasetId:id, templateId:tplId, column:columns[0], rows:added.map(r => r.index), rowsOnly:true,
      })
      if (token !== photoToken) return
      const matched = new Map(photos.value)
      let problem
      for (const row of report.results) {
        if (row.processingError) { problem ||= row.processingError; continue }
        if (row.status !== 'matched') continue
        const url = 'pp://media/' + (row.processedAssetId || row.assetId)
        matched.set(row.rowId, { urls:Object.fromEntries(columns.map(col => [col,url])), styles:row.photoStyles })
      }
      if (problem) onError(problem)
      if (matched.size !== photos.value.size) photos.value = matched
    } catch (error) {
      if (token !== photoToken) return
      for (const row of added) checked.delete(row.id)
      onError(error)
    }
  })

  function invalidate() {
    readToken++
    photoToken++
  }
  onDeactivated(invalidate)
  onBeforeUnmount(invalidate)
  return { catalog, sample, loadCatalog, records, buffer, photos, page, pages, start, total, pending, failed }
}
