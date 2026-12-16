import { statSync } from 'node:fs'
import { join } from 'node:path'

/** A running package uses absolute paths, including for lazy imports. If the
 * bundle moves or is replaced, retire this process so the new location can
 * start the same profile without mixing two versions of the application. */
export function packagedResources(root: string) {
  const files = ['server/main.ts', 'dist/client/index.html', 'speech', 'browsers'].map((path) => join(root, path))
  const stamp = (path: string) => {
    const stat = statSync(path, { bigint: true })
    return stat.dev + ':' + stat.ino
  }
  const initial = files.map(stamp)
  return function installed() {
    try {
      return files.every((path, index) => stamp(path) === initial[index])
    } catch {
      return false
    }
  }
}
