// node scripts/seed-assets.cjs
// 根据内置字体绘制固定题字轮廓。底图不访问网络或系统字体，动态字段仍由排版引擎输出。
const path = require('node:path')
const fs = require('node:fs')
const templates = require('../electron/builtin-templates.cjs')
const { fontPath } = require('../electron/builtin-fonts.cjs')

const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('\n')
const xy = (x, y) => `${+x.toFixed(2)},${+y.toFixed(2)}`
function star(x, y, r, c, tilt = 0, points = 5, inset = 0.48) {
  const p = Array.from({ length: 2 * points }, (_, i) => {
    const a = Math.PI * (i / points + tilt / 180)
    const d = i % 2 ? r * inset : r
    return xy(x + d * Math.sin(a), y - d * Math.cos(a))
  })
  return `<polygon points="${p.join(' ')}" fill="${c}"/>`
}

// 只在生成时加载 HarfBuzz。相同字形复用轮廓，字距以画板单位给出。
const fonts = new Map()
let glyphs, hb
function lettering(text, face, size, x, y, color, tracking = 0, weight = 400, anchor = 'middle') {
  const key = face + weight
  if (!fonts.has(key)) {
    const blob = new hb.Blob(fs.readFileSync(fontPath(face + '.ttf')))
    const source = new hb.Face(blob)
    const font = new hb.Font(source)
    if (weight !== 400) font.setVariations([new hb.Variation('wght', weight)])
    fonts.set(key, { font, em: source.upem })
  }
  const { font, em } = fonts.get(key)
  const scale = size / em
  let cursor = 0
  const shapes = [...text].map(char => {
    const id = font.nominalGlyph(char.codePointAt(0))
    if (!id) throw Error(`${face} 缺少 ${char}`)
    const ref = 'g' + key + '-' + id
    if (!glyphs.has(ref)) glyphs.set(ref, `<path id="${ref}" d="${font.glyphToPath(id)}"/>`)
    const start = cursor
    cursor += font.glyphHAdvance(id) + tracking / scale
    return `<use xlink:href="#${ref}" x="${+start.toFixed(2)}"/>`
  })
  const offset = anchor === 'middle' ? (cursor * scale - tracking) / 2 : 0
  return `<g fill="${color}" transform="translate(${xy(x - offset, y)}) scale(${scale} -${scale})">${shapes.join('')}</g>`
}

function honor() {
  const gold = '#ac7c38', wine = '#852434'
  // 角花与两侧桂枝按左右镜像展开。
  const corner = `<g fill="none" stroke="${gold}" stroke-width="2.5">
    <path d="M0 193V44H44V0H193M10 171V10H171M-7 68H68V-7M23 67V23H67"/>
    <path d="M44 150C44 94 79 79 122 79C151 79 149 46 130 46C110 46 110 65 122 65
      M150 44C94 44 79 79 79 122C79 151 46 149 46 130C46 110 65 110 65 122"/>
    <path d="M80 80Q79 35 100 22Q100 48 80 80Q35 79 22 100Q48 100 80 80" fill="${gold}" stroke="none"/>
    <path d="M22 22L39 39M33 13L13 33"/>
    ${star(104,104,22,wine,0,4,0.3)}${star(174,44,10,gold,0,4)}${star(44,174,10,gold,0,4)}
  </g>`
  const laurel = `<path d="M-7 56Q-106 36 -83 -48" fill="none" stroke="${gold}" stroke-width="2.5"/>
    ${repeat(8, i => {
      const a = i / 8, x = -7 - 198 * a + 122 * a * a, y = 56 - 40 * a - 64 * a * a
      const theta = Math.atan2(-40 - 128 * a, -198 + 244 * a) * 180 / Math.PI
      return `<g transform="translate(${xy(x,y)}) rotate(${theta.toFixed(2)})" fill="url(#gold)">
      <path d="M0 0Q7 -20 33 -18Q22 -1 0 0M0 0Q7 20 32 19Q22 1 0 0"/></g>`
    })}`
  return `<defs>
    <linearGradient id="gold" x2=".75" y2="1"><stop stop-color="#916125"/><stop offset=".45" stop-color="#d6aa5c"/><stop offset="1" stop-color="#946529"/></linearGradient>
    <radialGradient id="paper"><stop stop-color="#fffefa"/><stop offset="1" stop-color="#fcf6e8"/></radialGradient>
    <pattern id="braid" width="52" height="24" patternUnits="userSpaceOnUse">
      <path d="M-26 12Q0 -10 26 12T78 12M-26 12Q0 34 26 12T78 12" fill="none" stroke="#c69e5c" stroke-width="1.3"/>
      <path d="M0 9l3 3-3 3-3-3ZM52 9l3 3-3 3-3-3Z" fill="${gold}"/>
    </pattern><g id="corner">${corner}</g><g id="branch">${laurel}</g>
  </defs>
  <rect width="1782" height="1260" fill="url(#paper)"/>
  <g fill="none"><rect x="55" y="55" width="1672" height="1150" stroke="${wine}" stroke-width="7"/>
    <rect x="66" y="66" width="1650" height="1128" stroke="${gold}" stroke-width="2.5"/>
    <rect x="93" y="93" width="1596" height="1074" stroke="url(#gold)" stroke-width="4"/>
    <rect x="105" y="105" width="1572" height="1050" stroke="${gold}" stroke-width="1.5"/>
  </g>
  <g fill="url(#braid)"><rect width="1648" height="24" transform="translate(67 67)"/>
    <rect width="1648" height="24" transform="translate(67 1169)"/>
    <rect width="1122" height="24" transform="translate(91 69) rotate(90)"/>
    <rect width="1122" height="24" transform="translate(1715 69) rotate(90)"/></g>
  ${repeat(4, i => `<use xlink:href="#corner" transform="translate(${i%2 ? 1689 : 93} ${i>1 ? 1167 : 93}) scale(${i%2 ? -1 : 1} ${i>1 ? -1 : 1})"/>`)}
  <g transform="translate(891 188)">
    <use xlink:href="#branch"/><use xlink:href="#branch" transform="scale(-1 1)"/>
    <circle r="51" fill="none" stroke="${gold}" stroke-width="3"/>
    <circle r="44" fill="${wine}"/>${star(0,0,34,'#ffdfa2',0,5,0.46)}
  </g>
  ${lettering('荣誉证书','MaShanZheng',144,891,378,wine,32)}
  ${lettering('CERTIFICATE OF HONOR','NotoSerifSC',23,891,439,'#926331',6,600)}
  <path d="M380 430H624M1158 430H1402M553 627H1229M743 910H868M914 910H1039" stroke="#bc944e" stroke-width="2"/>
  ${[380,1402].map(x=>star(x,430,10,gold,0,4)).join('')}
  ${lettering('表现优异，荣获','LXGWWenKai',36,891,682,'#654733',7)}
  ${lettering('特发此证，以资鼓励','NotoSerifSC',32,891,875,'#50382e',6,500)}
  ${star(891,910,17,gold,0,4,0.34)}
  <g transform="translate(891 1156)">
    <path d="M-192 0H-78L-54 -12H54L78 0H192" fill="none" stroke="${gold}" stroke-width="3"/>
    ${[-36,0,36].map(x=>star(x,-25,x===0?18:9,gold,0,4,0.3)).join('')}
  </g>`
}

function stars() {
  const red = '#ef572c', blue = '#2456ab', sun = '#ffbc22'
  const sky = '#78bfed', green = '#239d7f'
  return `<defs>
    <pattern id="dots" width="32" height="32" patternUnits="userSpaceOnUse"><circle cx="12" cy="12" r="4.5" fill="#fff5ca"/></pattern>
    <g id="leaf"><path d="M0 0Q-68 -54 -15 -101Q39 -83 0 0" fill="#199c7e"/><path d="M0 0L-12 -71" stroke="#fcdf71" stroke-width="4"/></g>
    <g id="spark">${star(0,0,54,sun)}<circle cx="-10" cy="-4" r="3.5" fill="#503523"/><circle cx="10" cy="-4" r="3.5" fill="#503523"/>
    <path d="M-6 5Q0 14 6 5" stroke="#653b24" fill="none" stroke-width="3.5" stroke-linecap="round"/></g>
    <g id="pencil">
      <rect x="-30" y="-139" width="60" height="280" rx="12" fill="#ff7366"/>
      <path d="M-30 -136L0 -213L30 -136" fill="#ffd497"/><path d="M-10 -187L0 -213L10 -187" fill="#1d3664"/>
      <path d="M-30 -139Q-20 -150 -10 -139Q0 -150 10 -139Q20 -150 30 -139V92H-30" fill="#f59912"/>
      <path d="M-10 -139Q0 -150 10 -139V92H-10" fill="#ffda35"/>
      <rect x="-30" y="80" width="60" height="23" fill="#4268af"/>
    </g>
  </defs>
  <rect width="1782" height="1260" fill="#fff1c5"/>
  <rect x="51" y="51" width="1680" height="1158" rx="64" fill="#fffefa" stroke="${blue}" stroke-width="9"/>
  <rect x="75" y="75" width="1632" height="1110" rx="43" fill="none" stroke="${sky}" stroke-width="3" stroke-dasharray="10 12"/>
  <path d="M85 353Q332 263 371 426C410 600 169 462 318 353Q424 269 514 250" fill="none" stroke="#83bff3" stroke-width="5" stroke-linecap="round" stroke-dasharray="10 18"/>
  <g transform="translate(474 259) rotate(-22)">
    <path d="M-127 -76L109 0L-113 62L-45 5" fill="${blue}"/>
    <path d="M-45 5L109 0L-40 81" fill="${sky}"/><path d="M-45 5L109 0L-82 16" fill="#1d3375"/>
  </g>
  <g transform="translate(1421 317) rotate(18)">
    <path d="M-263 217Q-164 175 -30 11M-175 196Q-119 162 -35 44" stroke="${sun}" fill="none" stroke-width="10" stroke-linecap="round"/>
    <use xlink:href="#spark" transform="scale(2.2)"/>
  </g>
  ${[[185,214,36,red],[549,460,21,sun],[642,152,22,green],[1160,182,28,blue],[1597,450,41,green],[301,657,47,sun],[1470,740,31,red],[492,847,29,blue],[1509,148,20,red],[1310,572,23,sun]].map(([x,y,r,c])=>star(x,y,r,c,10,4,0.38)).join('')}
  ${repeat(3,i=>`<use xlink:href="#spark" transform="translate(${788+103*i} ${i===1?162:182}) scale(${i===1?1:0.63})"/>`)}
  ${lettering('奖状','ZCOOLQingKeHuangYou',213,896,436,'#ffca34',34)}
  ${lettering('奖状','ZCOOLQingKeHuangYou',213,891,424,red,34)}
  <path d="M563 613Q838 604 1219 613" fill="none" stroke="${sky}" stroke-width="5" stroke-linecap="round"/>
  ${lettering('在本次活动中荣获','LXGWWenKai',41,891,672,'#284577',6)}
  <path d="M610 754H529M1172 754H1253" stroke="#ffbd21" stroke-width="6" stroke-linecap="round"/>
  ${lettering('愿你心有热爱，眼里有光','LXGWWenKai',41,891,877,blue,3)}
  <use xlink:href="#pencil" transform="translate(276 957) rotate(-24) scale(1.18)"/>
  <use xlink:href="#pencil" transform="translate(388 1004) rotate(17)"/>
  <g transform="translate(1475 975) rotate(14)">
    <path d="M-132 94Q-171 -40 0 -186Q171 -40 132 94" fill="#e95a44"/>
    <path d="M-75 65Q-97 -95 0 -212Q97 -95 75 65L39 41H-39Z" fill="${sky}"/>
    <path d="M-49 -137Q-32 -179 0 -212Q32 -179 49 -137Z" fill="${red}"/>
    <circle cy="-44" r="43" stroke="#fff4cd" stroke-width="10" fill="${blue}"/>
    <path d="M-23 -44Q-18 -61 -4 -65" stroke="white" stroke-width="8" fill="none" stroke-linecap="round"/>
    <path d="M-44 45Q-68 109 0 180Q68 109 44 45" fill="${sun}"/>
  </g>
  ${repeat(2,i=>`<g transform="translate(${i?1702:80} 1178) scale(${i?-1:1} 1)">
    <path d="M0 -238Q93 -272 146 -120Q248 -213 333 -68Q392 -93 455 0H26Q0 0 0 -26Z" fill="${i?green:sky}"/>
    <path d="M0 -78Q110 -171 208 -50Q328 -102 410 0H26Q0 0 0 -26Z" fill="${i?sky:green}"/>
    <path d="M0 -78Q110 -171 208 -50Q328 -102 410 0H26Q0 0 0 -26Z" fill="url(#dots)"/>
    <use xlink:href="#leaf" transform="translate(361 -34) rotate(36)"/>
    <use xlink:href="#leaf" transform="translate(362 -34) rotate(77) scale(.8)"/>
  </g>`)}
  ${star(891,1119,30,sun)}`
}

function peaks() {
  // 逐层叠印山脊。固定种子保证跨机器重建底图时山形一致。
  let seed = 82
  function noise() {
    seed = seed * 16807 % 2147483647
    return seed / 2147483647 - 0.5
  }
  function ridge(heights, id) {
    let d = '', drift = 0
    for (let x = 0; x < 1782; x += 6) {
      const pos = x / 1782 * (heights.length - 1)
      const k = Math.floor(pos)
      drift = (drift + noise() * 12) * .82
      const y = heights[k] + (heights[k+1] - heights[k]) * (pos-k) + drift + Math.sin(x/20)*4
      d += (x ? ' ' : 'M') + xy(x,y)
    }
    return `<path fill="url(#m${id})" d="${d}L1782 ${heights.at(-1)}V630H0Z"/>`
  }
  return `<defs>
    ${[['#dae8df','#f8f8f1'],['#99c5bc','#f7f6eb'],['#4c998f','#d6e4da'],['#1a6d68','#9dc2b4'],['#154445','#368679']].map(([a,b],i)=>
      `<linearGradient id="m${i}" x2="0" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`).join('')}
    <linearGradient id="sun" x2="0" y2="1"><stop stop-color="#dc6038"/><stop offset="1" stop-color="#fac477"/></linearGradient>
    <path id="bird" d="M-32 -9Q-8 -10 0 5Q9 -14 34 -18Q13 -8 2 12H-2Q-9 -2 -32 -9" fill="#214544"/>
  </defs>
  <rect width="1782" height="630" fill="#fcfaf1"/>
  <path d="M54 47H1728" stroke="#bc9554" stroke-width="2"/>
  <circle cx="1490" cy="222" r="90" fill="url(#sun)"/>
  ${ridge([197,274,257,387,374,473,550,543,585,572,566,570,540,500,402,335,367,244,298,186],0)}
  ${ridge([294,346,306,365,448,469,543,579,587,567,598,611,576,548,512,416,389,278,333,281],1)}
  <path d="M1288 248H1671M1397 259H1547M120 355H481" stroke="#fcfaf1" stroke-width="4" opacity=".7"/>
  ${ridge([328,374,449,406,467,502,574,577,604,614,589,602,594,564,490,499,414,399,445,366],2)}
  ${ridge([484,406,463,488,535,522,594,626,625,651,637,656,614,573,598,551,510,462,398,446],3)}
  ${ridge([479,509,559,552,598,599,621,651,655,667,654,691,635,623,579,595,543,551,487,459],4)}
  <g fill="none" stroke="#e3be74" stroke-width="2">
    <path d="M0 475Q107 574 253 542T561 608T938 638T1273 572T1553 522T1782 483"/>
    <path d="M0 549Q127 511 248 569T543 623M1324 618Q1510 516 1626 563T1782 571" opacity=".8"/>
  </g>
  <use xlink:href="#bird" transform="translate(309 177) rotate(-8)"/>
  <use xlink:href="#bird" transform="translate(390 208) scale(.72) rotate(16)"/>
  <use xlink:href="#bird" transform="translate(214 199) scale(.57) rotate(-12)"/>
  <g fill="#bc9554"><circle cx="662" cy="110" r="5"/><circle cx="1120" cy="110" r="5"/></g>
  <path d="M574 110H644M1138 110H1208" stroke="#bc9554" stroke-width="2"/>`
}

function pulse() {
  return `<defs>
    <linearGradient id="blue" x1=".5" x2=".9" y2="1"><stop stop-color="#1736d1"/><stop offset="1" stop-color="#111c79"/></linearGradient>
    <linearGradient id="wave" x2=".45" y2="1"><stop stop-color="#b3ff8a"/><stop offset=".5" stop-color="#59eff3"/><stop offset="1" stop-color="#5d78ff"/></linearGradient>
    <clipPath id="edge"><path d="M468 0H850V540H615Q690 347 591 216Z"/></clipPath>
  </defs>
  <rect width="850" height="540" fill="#f3f6ff"/>
  <g clip-path="url(#edge)">
    <rect width="850" height="540" fill="url(#blue)"/>
    <g stroke="url(#wave)" stroke-width="5" fill="none">
      ${repeat(29,i=>`<path d="M${478+i*14} -10C${766+i*12} ${128+i*4} ${434+i*5} ${209+i*13} 883 ${255+i*12}"/>`)}
    </g>
  </g>
  <g fill="#2541cb" transform="translate(94 93)">
    ${repeat(12,i=>`<rect x="-5" y="-41" height="26" width="10" transform="rotate(${i*30})"/>`)}
  </g>
  ${lettering('参会证','NotoSansSC',42,161,110,'#1934ad',4,800,'start')}
  ${lettering('PASS','NotoSansSC',25,318,108,'#4153ac',3,700,'start')}
  <path d="M65 385H580" stroke="#afbde2" stroke-width="2"/>
  <path d="M697 410h38l-41 71h-38zm56 0h38l-41 71h-38Z" fill="#c0ff74"/>`
}

function seat() {
  const ink = '#174948', rust = '#ab3620'
  return `<rect width="900" height="600" fill="#fffefa"/>
    <rect x="491" y="35" width="375" height="530" rx="18" fill="#f9efe2"/>
    <g stroke="${ink}" fill="none"><path d="M65 160H431M65 363H431" stroke-width="2.5"/>
      <path d="M459 40V562" stroke-dasharray="7 8" stroke-width="2"/></g>
    ${repeat(5,i=>`<path d="M${351+i*17} 112l12 -34" stroke="${ink}" stroke-width="6"/>`)}
    ${lettering('姓名','NotoSansSC',26,65,213,ink,5,600,'start')}
    ${lettering('班级','NotoSansSC',26,65,416,ink,5,600,'start')}
    ${lettering('座位号','NotoSansSC',35,675,151,rust,8,700)}
    ${lettering('SEAT','NotoSansSC',24,675,494,rust,6,700)}
    <path d="M557 484H599M751 484H793" stroke="#bf8066" stroke-width="3"/>
    <circle cx="459" cy="0" r="22" fill="#ebf0ea"/><circle cx="459" cy="600" r="22" fill="#ebf0ea"/>`
}

async function main() {
  hb = await import('harfbuzzjs')
  const artists = { honor, stars, peaks, pulse, seat }
  for (const tpl of templates) {
    glyphs = new Map()
    const { width, height } = tpl.bgSize
    const body = artists[path.basename(tpl.background, '.svg').slice(3)]()
    const svg = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
<title>${tpl.name}</title>
<defs>${[...glyphs.values()].join('\n')}</defs>
${body}
</svg>\n`
    const filename = path.join(__dirname, '..', 'build', 'seed', tpl.background)
    fs.mkdirSync(path.dirname(filename), { recursive: true })
    fs.writeFileSync(filename, svg)
    console.log(tpl.name, Buffer.byteLength(svg), 'bytes')
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
