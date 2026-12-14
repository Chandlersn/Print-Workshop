// Register once per document. Chromium fetches the local file only when the
// family is actually used, including when the two editors are kept alive.
const registered = new Map()
export function registerBuiltinFonts(fonts = []) {
  for (const font of fonts) {
    if (registered.has(font.family)) continue
    const face = new FontFace(font.family, `url("${font.url}") format("truetype")`, {
      weight: font.weight, display: 'swap',
    })
    document.fonts.add(face)
    registered.set(font.family, face)
  }
}
