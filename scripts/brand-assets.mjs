// Regenerate the original OpenDawn artwork with "node scripts/brand-assets.mjs".
// Every curve is local vector geometry, including the wordmark. No installed
// fonts, network, source images or rendering of the application are required.
import { copyFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const file = (name) => fileURLToPath(new URL('../public/' + name, import.meta.url))
const svg = (
  title,
  w,
  h,
  body,
) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none">
  <title>${title}</title>
${body}
</svg>
`
const save = (name, art) => writeFile(file(name + '.svg'), art)
const raster = (name, art, size) =>
  sharp(Buffer.from(art), { density: 288 })
    .resize({ width: size })
    .png({ compressionLevel: 9 })
    .toFile(file(name + '.png'))

// Two leaves form the horizon. The negative space of the fold runs all the
// way through the lower silhouette so it stays open at small menu-bar sizes.
function dawn(dark = false, face = false) {
  const [sun, shade, rays, leaf, fold] = dark
    ? ['#ffc077', '#fd875d', '#ffa56f', '#fff4e0', '#c9d7df']
    : ['#fc9c59', '#dc5636', '#e36c40', '#192e42', '#314f63']
  return `  <defs>
    <linearGradient id="sun" x1="64" y1="24" x2="64" y2="66" gradientUnits="userSpaceOnUse">
      <stop stop-color="${sun}"/><stop offset="1" stop-color="${shade}"/>
    </linearGradient>
  </defs>
  <path d="M64 5v9M27 18l6.5 7M101 18l-6.5 7M8 46l9 2.5M120 46l-9 2.5" stroke="${rays}" stroke-width="8.5" stroke-linecap="round"/>
  <path d="M27 55.5C30.7 37.1 45.1 24 64 24s33.3 13.1 37 31.5c-14 1-26 4-37 10.2C53 59.5 41 56.5 27 55.5Z" fill="url(#sun)"/>
  <path d="M5 68a5 5 0 0 1 5-5c18-.6 35.5 2.3 48 10.3a5 5 0 0 1 2.4 4.4v22a2.5 2.5 0 0 1-3.8 2.2C43.3 94 29 90.3 10 90a5 5 0 0 1-5-5Z" fill="${leaf}"/>
  <path d="M123 68a5 5 0 0 0-5-5c-18-.6-35.5 2.3-48 10.3a5 5 0 0 0-2.4 4.4v22a2.5 2.5 0 0 0 3.8 2.2C84.7 94 99 90.3 118 90a5 5 0 0 0 5-5Z" fill="${fold}"/>${
    face
      ? `
  <g fill="#36251f">
    <rect x="46" y="39" width="6.8" height="10.4" rx="3.4"/>
    <rect x="75.2" y="39" width="6.8" height="10.4" rx="3.4"/>
  </g>
  <path d="M58.6 51q5.4 6.6 10.8 0" stroke="#36251f" stroke-width="3.7" stroke-linecap="round"/>`
      : ''
  }`
}

const logo = svg('OpenDawn', 128, 104, dawn())
const night = svg('OpenDawn', 128, 104, dawn(true))
const assistant = svg('OpenDawn assistant', 128, 104, dawn(false, true))
const assistantDark = svg('OpenDawn assistant', 128, 104, dawn(true, true))
const app = svg(
  'OpenDawn',
  1024,
  1024,
  `  <defs>
    <linearGradient id="paper" x1="512" y1="104" x2="512" y2="920" gradientUnits="userSpaceOnUse">
      <stop stop-color="#fffcf4"/><stop offset="1" stop-color="#fbe6d5"/>
    </linearGradient>
    <linearGradient id="rim" x1="512" y1="104" x2="512" y2="920" gradientUnits="userSpaceOnUse">
      <stop stop-color="#fffefb"/><stop offset="1" stop-color="#e2bd9d"/>
    </linearGradient>
  </defs>
  <rect x="108" y="108" width="808" height="808" rx="183" fill="url(#paper)" stroke="url(#rim)" stroke-width="8"/>
  <g transform="translate(182.4 240) scale(5.15)">
${dawn()}
  </g>`,
)

// A custom single-storey 'a', broad D, and the little rising sun in the
// counter of the O. Drawn as paths so all platforms use the same lettering.
const wordmark = svg(
  'OpenDawn',
  548,
  104,
  `  <g fill="#202a35" fill-rule="evenodd">
    <path d="M39 5C17 5 2 20.2 2 42s15 37 37 37 37-15.2 37-37S61 5 39 5Zm0 12c14 0 23.6 10.3 23.6 25S53 67 39 67 15.4 56.7 15.4 42 25 17 39 17Z"/>
    <path d="M85 26h12v7c4-5.4 10.4-8.5 18-8.5 14.9 0 25.6 11.2 25.6 27.3S129.9 79 115 79c-7.2 0-13.3-2.8-17.3-7.6V99H85Zm27.5 9.6c-9.3 0-15.5 6.7-15.5 16.2s6.2 16.3 15.5 16.3 15.3-6.8 15.3-16.3-6-16.2-15.3-16.2Z"/>
    <path d="M173.6 24.5c16.1 0 26.8 11.5 25.5 31.2h-40.5c1.5 8.1 7.1 12.8 16.1 12.8 6.6 0 11.3-2.2 15.5-6.5l6.7 7.8c-5.3 5.8-13 9.2-22.6 9.2-16.9 0-28.3-11-28.3-27.3 0-15.7 11.6-27.2 27.6-27.2Zm-.3 10.3c-7.5 0-13.1 4.5-14.6 12.1h28.1c-.6-7.4-6-12.1-13.5-12.1Z"/>
    <path id="n" d="M207 26h12.2v7.1c3.8-5.4 9.6-8.6 17.6-8.6 13.1 0 20.6 8.3 20.6 22.1V78h-12.8V48.8c0-8.2-3.8-13-11.5-13-8.3 0-13.4 5.5-13.4 14.5V78H207Z"/>
    <path d="M270 6.2h27.6C321.3 6.2 337 20.6 337 42c0 21.8-15.7 36-39.4 36H270Zm13.4 11.7v48.4h13.4c16.3 0 26.5-9.3 26.5-24.3 0-14.7-10.2-24.1-26.5-24.1Z"/>
    <path d="M369.6 24.5c7.6 0 14 3.1 18 8.5v-7H400v52h-12.4v-7.5c-4 5.4-10.4 8.5-18 8.5C354.7 79 344 67.9 344 51.8s10.7-27.3 25.6-27.3Zm2.5 11.1c-9.3 0-15.3 6.7-15.3 16.2s6 16.3 15.3 16.3 15.5-6.8 15.5-16.3-6.2-16.2-15.5-16.2Z"/>
    <path d="M406.5 26h13.3l10.8 36.3L442.7 26h10.9l11.9 36.3L476.6 26h12.8l-17.6 52h-12.4L448 43.8 436.6 78h-12.4Z"/>
    <use href="#n" x="288"/>
  </g>
  <path d="M22.5 53a16.5 16.5 0 0 1 33 0Z" fill="#df6137"/>`,
)

await Promise.all([
  save('mark', logo),
  save('mark-dark', night),
  save('opendawn', app),
  save('wordmark', wordmark),
  raster('opendawn-face', assistant, 384),
  raster('opendawn-face-dark', assistantDark, 384),
  raster('opendawn-192', app, 192),
  raster('opendawn-512', app, 512),
])
await copyFile(file('opendawn-192.png'), new URL('../browser-extension/icon.png', import.meta.url))

// Six little paper studies rise into the bottom edge of Make. Artwork and
// the three equal-width buttons on each side share the same coordinate grid.
const card = (
  x,
  y,
  angle,
  width,
  paper,
  content,
) => `  <g transform="translate(${x} ${y}) rotate(${angle} ${width / 2} 58)">
    <rect x="-4" y="3" width="${width + 8}" height="160" rx="14" fill="#2c4664" opacity=".07"/>
    <rect width="${width}" height="160" rx="11" fill="${paper}" stroke="#304e67" stroke-opacity=".14" stroke-width="2"/>
${content}
  </g>`

const document = card(
  17,
  38,
  -10,
  174,
  '#fffdf8',
  `    <path d="M124 0h23v37l-11.5-7-11.5 7Z" fill="#ed7650"/>
    <rect x="19" y="20" width="77" height="11" rx="3" fill="#253d53"/>
    <path d="M21 49h85M21 61h115M21 73h104M21 85h65" stroke="#a4b7c4" stroke-width="4.5" stroke-linecap="round"/>`,
)
const sheet = card(
  326,
  38,
  9,
  172,
  '#f7fcf8',
  `    <path d="M0 12Q0 0 12 0h148q12 0 12 12v13H0Z" fill="#3f897a"/>
    <path d="M17 13h31m9 0h19m55 0h21" stroke="#c2eddb" stroke-width="4" stroke-linecap="round"/>
    <path d="M0 25h172v17H0Z" fill="#c6e9df"/>
    <path d="M43 25v93M86 25v93m43-93v93M0 42h172M0 61h172M0 80h172M0 99h172" stroke="#acd2c7" stroke-width="1.7"/>
    <path d="M54 52h17m25 0h18m-60 18h13m29 0h12m31-18h16m-16 18h11" stroke="#57988a" stroke-width="4" stroke-linecap="round"/>
    <rect x="85" y="60" width="45" height="21" stroke="#297c6a" stroke-width="2.6"/>
    <rect x="127" y="78" width="6" height="6" rx="1" fill="#297c6a"/>`,
)
const browser = card(
  159,
  15,
  -2,
  196,
  '#fff',
  `    <path d="M0 11Q0 0 11 0h174q11 0 11 11v14H0Z" fill="#314c67"/>
    <g fill="#ff9473"><circle cx="14" cy="13" r="3.7"/><circle cx="26" cy="13" r="3.7" fill="#f6c770"/><circle cx="38" cy="13" r="3.7" fill="#79c5ad"/></g>
    <rect x="63" y="8" width="90" height="10" rx="5" fill="#e0e9f2" opacity=".4"/>
    <rect x="12" y="37" width="172" height="85" rx="5" fill="#c5e3ee"/>
    <circle cx="127" cy="64" r="18" fill="#ffa355"/>
    <path d="M12 91 57 55 87 81 105 67 164 116H12Z" fill="#709ca9"/>
    <path d="M12 91Q54 72 96 91t88-11v40H12Z" fill="#327b77"/>
    <path d="M67 119Q99 95 145 90q28-3 39-10v39Z" fill="#8abda6"/>
    <path d="m142 50 5-2.5 5 2.5m2 9 4-2 4 2" stroke="#24495b" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`,
)
const slide = card(
  17,
  36,
  -8,
  178,
  '#ffe2c9',
  `    <rect x="14" y="15" width="150" height="95" rx="4" fill="#fffbef"/>
    <path d="M14 86h150v24H14Z" fill="#ef784b"/>
    <path d="M102 86a31 31 0 0 1 62 0" fill="#f6b64d"/>
    <rect x="28" y="31" width="81" height="10" rx="3" fill="#31364d"/>
    <rect x="28" y="47" width="55" height="10" rx="3" fill="#31364d"/>
    <path d="M29 69h42" stroke="#eb8f6a" stroke-width="4" stroke-linecap="round"/>`,
)
const design = card(
  323,
  36,
  10,
  176,
  '#f5b79a',
  `    <path d="M48 0h77v91H48Z" fill="#f6865f"/>
    <path d="M124 0h40q12 0 12 12v32h-52Z" fill="#e65e40"/>
    <circle cx="110" cy="50" r="31" fill="#ffeebd"/>
    <path d="M49 92q0-54 57-54 0 54-57 54Z" fill="#28665f"/>
    <path d="M113 103q0-58 63-58 0 58-63 58Z" fill="#e65e40"/>
    <path d="M63 106q0-37 49-37 0 37-49 37Z" fill="#38455d"/>
    <circle cx="155" cy="21" r="9" fill="#ffe1a6"/>`,
)
const chart = card(
  160,
  15,
  2,
  195,
  '#fbfbff',
  `    <rect x="16" y="15" width="60" height="7" rx="3.5" fill="#534d79"/>
    <circle cx="141" cy="18.5" r="4" fill="#ed815b"/><path d="M151 18.5h24" stroke="#bbb8d1" stroke-width="4" stroke-linecap="round"/>
    <path d="M16 43h163M16 68h163M16 93h163" stroke="#e6e5f2" stroke-width="2"/>
    <g fill="#a59ed8">
      <rect x="20" y="87" width="18" height="50" rx="4"/>
      <rect x="48" y="74" width="18" height="65" rx="4"/>
      <rect x="76" y="80" width="18" height="50" rx="4"/>
      <rect x="104" y="64" width="18" height="65" rx="4"/>
      <rect x="132" y="53" width="18" height="85" rx="4"/>
      <rect x="160" y="43" width="18" height="85" rx="4" fill="#7269aa"/>
    </g>
    <path d="m29 74 28-18 28 5 28-18 28 7 28-17" stroke="#ec7550" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="169" cy="33" r="5" fill="#ed7550"/>`,
)
await Promise.all([
  save('make-doc', svg('Document, webpage and spreadsheet', 515, 113, [document, sheet, browser].join('\n'))),
  save('make-slides', svg('Presentation, chart and poster', 515, 113, [slide, design, chart].join('\n'))),
])
