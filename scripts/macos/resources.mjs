import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import sharp from 'sharp'

const [stage, node, ollama, ...commands] = process.argv.slice(2)
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 24 || (major === 24 && minor < 12)) throw new Error('Use Node 24.12 or later.')
if (!isAbsolute(node)) throw new Error('The launcher needs an absolute path to Node.')

const icons = join(stage, 'OpenDawn.iconset')
const resources = join(stage, 'OpenDawn.app/Contents/Resources')
mkdirSync(icons)
const paths = {
  root: process.cwd(),
  node,
  ollama: isAbsolute(ollama) ? ollama : null,
  cliDirectories: [...new Set(commands.filter(isAbsolute).map((file) => realpathSync(dirname(file))))],
}
writeFileSync(join(resources, 'Runtime.json'), JSON.stringify(paths, null, 2) + '\n')
const art = sharp('public/opendawn.svg')
for (const size of [16, 32, 128, 256, 512]) {
  for (const multiplier of [1, 2]) {
    const name = 'icon_' + size + 'x' + size + (multiplier === 2 ? '@2x' : '') + '.png'
    await art
      .clone()
      .resize(size * multiplier, size * multiplier)
      .png()
      .toFile(join(icons, name))
  }
}
// Keep the menu item crisp at smaller sizes without loading a full-resolution app icon.
await art.clone().resize(44, 44).png().toFile(join(resources, 'MenuIcon@2x.png'))
await art.clone().resize(22, 22).png().toFile(join(resources, 'MenuIcon.png'))
