import { type Package, archive, relationships, xml } from './archive.ts'
import { check, MAX_EDITABLE, TextBuffer, tooLong } from './limits.ts'
import { workbook } from './worksheet.ts'

export function numbering(files: Package) {
  const formats = new Map<string, { type: string; start: number }>()
  const definitions = new Map<string, string>()
  const overrides = new Map<string, number>()
  const values = new Map<string, number>()
  let definition = '',
    id = '',
    level = '',
    override = ''
  xml(files.get('word/numbering.xml'), {
    open(tag, a) {
      if (tag === 'abstractNum') definition = a['w:abstractNumId']
      if (tag === 'num') id = a['w:numId']
      if (tag === 'abstractNumId') definitions.set(id, a['w:val'])
      if (tag === 'lvlOverride') override = id + ':' + a['w:ilvl']
      if (tag === 'startOverride' && override) overrides.set(override, Number(a['w:val']) || 1)
      if (tag === 'lvl') {
        level = definition + ':' + a['w:ilvl']
        formats.set(level, { type: 'bullet', start: 1 })
      }
      const config = formats.get(level)
      if (config && tag === 'numFmt') config.type = a['w:val']
      if (config && tag === 'start') config.start = Number(a['w:val']) || 1
    },
    close(tag) {
      if (tag === 'lvl') level = ''
      if (tag === 'lvlOverride') override = ''
    },
  })
  return (list: string, depth: number) => {
    const format = formats.get(definitions.get(list) + ':' + depth)
    const key = list + ':' + depth
    const n = values.get(key) ?? overrides.get(key) ?? format?.start ?? 1
    values.set(key, n + 1)
    for (let next = depth + 1; next <= 8; next++) values.delete(list + ':' + next)
    return '  '.repeat(depth) + (format && format.type !== 'bullet' ? n + '. ' : '• ')
  }
}

function documentText(files: Package) {
  const result = new TextBuffer()
  const marker = numbering(files)
  let paragraph = new TextBuffer(),
    list = '',
    level = 0,
    inCell = false,
    cell = 0,
    skip = 0
  let inParagraph = false,
    firstParagraph = true
  xml(files.get('word/document.xml'), {
    open(tag, a) {
      if (skip || tag === 'del' || tag === 'moveFrom') {
        skip++
        return
      }
      if (tag === 'p') {
        paragraph = new TextBuffer()
        inParagraph = true
        list = ''
        level = 0
      } else if (tag === 'tr') cell = 0
      else if (tag === 'tc') {
        if (cell++) result.append('\t')
        inCell = true
        firstParagraph = true
      } else if (inParagraph) {
        if (tag === 'tab') paragraph.append('\t')
        if (tag === 'br' || tag === 'cr') paragraph.append('\n')
        if (tag === 'noBreakHyphen') paragraph.append('‑')
        if (tag === 'numId') list = a['w:val']
        if (tag === 'ilvl') level = Math.min(8, Math.max(0, Number.parseInt(a['w:val']) || 0))
      }
    },
    text(text, parent) {
      if (!skip && inParagraph && parent === 't') paragraph.append(text)
    },
    close(tag) {
      if (skip) {
        skip--
        return
      }
      if (tag === 'p') {
        if (inCell && !firstParagraph) result.append(' / ')
        if (list && list !== '0') result.append(marker(list, level))
        result.append(paragraph.value)
        if (!inCell) result.append('\n')
        firstParagraph = false
        inParagraph = false
      } else if (tag === 'tc') inCell = false
      else if (tag === 'tr') result.append('\n')
    },
  })
  return result.value
}

export function slidePart(bytes: Buffer | undefined, editable = false) {
  const output = new TextBuffer(editable ? MAX_EDITABLE : undefined)
  let heading = '',
    titleShape = false,
    shapeStart = 0
  let skip = false,
    inTable = false,
    cell = 0,
    paragraphs = 0
  xml(bytes, {
    open(tag, a) {
      if (tag === 'sp') {
        skip = false
        titleShape = false
        shapeStart = output.value.length
      }
      if (
        editable &&
        ((tag === 'ph' && ['title', 'ctrTitle'].includes(a.type)) || (tag === 'cNvPr' && a.name === 'Slide title'))
      )
        titleShape = true
      if (tag === 'ph' && ['dt', 'ftr', 'hdr', 'sldNum', 'sldImg'].includes(a.type)) skip = true
      if (tag === 'cNvPr' && ['OpenDawn deck label', 'OpenDawn slide number'].includes(a.name)) skip = true
      if (skip) return
      if (tag === 'tr') cell = 0
      if (tag === 'tc') {
        inTable = true
        paragraphs = 0
        if (cell++) output.append('\t')
      }
      if (tag === 'p' && inTable && paragraphs++) output.append(' / ')
      if (tag === 'br') output.append('\n')
      if (tag === 'buChar') output.append('• ')
      if (tag === 'buAutoNum') output.append((a.startAt || '1') + '. ')
    },
    text(text, parent) {
      if (!skip && parent === 't') output.append(text)
    },
    close(tag) {
      if (tag === 'sp') {
        if (editable && titleShape && !skip && !heading) {
          check(!output.full, tooLong)
          heading = output.value.slice(shapeStart).trim()
          output.value = output.value.slice(0, shapeStart)
        }
        skip = false
      }
      if (skip) return
      if (tag === 'tc') inTable = false
      if (tag === 'tr' || (tag === 'p' && !inTable)) output.append('\n')
    },
  })
  if (editable) check(!output.full && output.value.length + heading.length <= MAX_EDITABLE, tooLong)
  return (heading ? heading + '\n' + output.value : output.value).trim()
}

export function slidesInOrder(files: Package, strict = false) {
  const part = 'ppt/presentation.xml'
  const slides = new Set<string>()
  const targets = relationships(files, part)
  xml(files.get(part), {
    open(tag, a) {
      const target = targets?.get(a['r:id'])
      if (strict && tag === 'sldId')
        check(
          target?.startsWith('ppt/slides/slide') && !slides.has(target),
          'A slide is missing or duplicated. Choose a complete presentation.',
        )
      if (tag === 'sldId' && target?.startsWith('ppt/slides/slide')) slides.add(target)
    },
  })
  if (!slides.size && !targets) {
    const parts = [...files.keys()]
      .filter((key) => key.startsWith('ppt/slides/slide'))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    for (const path of parts) slides.add(path)
  }
  return slides
}

function presentation(files: Package) {
  const result = new TextBuffer()
  const slides = slidesInOrder(files)
  let count = 0
  const read = new Set<string>()
  for (const path of slides) {
    count++
    const content = slidePart(files.get(path))
    const links = relationships(files, path)
    const notesPath = links
      ? [...links.values()].find((target) => target.startsWith('ppt/notesSlides/'))
      : path.replace('ppt/slides/slide', 'ppt/notesSlides/notesSlide')
    const notes = !notesPath || read.has(notesPath) ? '' : slidePart(files.get(notesPath))
    if (notesPath) read.add(notesPath)
    if (!content && !notes) continue
    if (result.value) result.append('\n\n')
    result.append('Slide ' + count + '\n' + content)
    if (notes) result.append('\nSpeaker notes: ' + notes)
    if (result.full) break
  }
  return result.value
}

export function openOffice(bytes: Buffer, expected?: string) {
  const files = archive(bytes)
  const word = files.has('word/document.xml')
  const sheet = [...files.keys()].some((k) => k.startsWith('xl/worksheets/'))
  const deck = [...files.keys()].some((k) => k.startsWith('ppt/slides/slide'))
  const kind = word ? 'docx' : sheet ? 'xlsx' : deck ? 'pptx' : undefined
  check(
    kind && (!expected || kind === expected) && Number(word) + Number(sheet) + Number(deck) === 1,
    'Choose a valid Office document with the matching file extension.',
  )
  return { kind, files }
}

export function officeText(bytes: Buffer, expected?: string) {
  const { kind, files } = openOffice(bytes, expected)
  if (kind === 'docx') return documentText(files)
  if (kind === 'xlsx') return workbook(files)
  return presentation(files)
}
