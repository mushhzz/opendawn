import { parsePast } from './parse.ts'
import { maxImportBytes } from '../../shared/past.ts'

self.onmessage = async ({ data: file }: { data: File }) => {
  try {
    if (file.size > maxImportBytes) throw new Error('Choose an export under 96 MB.')
    const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
    self.postMessage({ review: parsePast(parsed) })
  } catch (error) {
    // Avoid surfacing a JSON.parse error containing part of the source file.
    self.postMessage({
      error:
        error instanceof Error && !(error instanceof SyntaxError) && !(error instanceof TypeError)
          ? error.message
          : 'Choose a complete UTF-8 JSON file from an unzipped export.',
    })
  }
}
