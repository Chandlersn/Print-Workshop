'use strict'
// Keep user-supplied text literal when a spreadsheet opens the exported file.
function cell(value) {
  const text = String(value ?? '')
  return '"' + (/^\s*[=+\-@]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"'
}
function tableCsv(header, rows) {
  return '\ufeff' + header.join(',') + '\r\n' + rows.map(row => row.map(cell).join(',')).join('\r\n')
}
function downloadCsv(filename, csv) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8' }))
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
module.exports = { tableCsv, downloadCsv }
