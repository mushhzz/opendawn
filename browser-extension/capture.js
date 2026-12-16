// Executed in an isolated world of the active tab's main frame, once. Keep
// this function self-contained. No document content is interpreted as code.
export function captureSelection(includeLabels) {
  const site = location.origin
  const host = location.hostname
  if (
    !['http:', 'https:'].includes(location.protocol) ||
    location.port ||
    host.length > 253 ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host) ||
    /(?:^|\.)(?:localhost|local|private|intranet|corp|corpnet|localdomain|lan|internal|home|onion|arpa|invalid|nip\.io|sslip\.io|localtest\.me|lvh\.me)(?:\.|$)|\.(?:example|test)$|[\da-f]{24,}|[a-z\d]{40,}/i.test(
      host,
    )
  ) {
    return { error: 'Choose an ordinary public website. Local and private addresses are excluded.' }
  }
  const empty = { error: 'Select visible text in the main page, outside forms and editors. Then try again.' }
  const mixed = { error: 'Keep the selection in view and outside forms, editors and hidden areas.' }
  const tooLarge = { error: 'Choose a shorter passage of up to 2,600 characters.' }
  const blocked =
    'form,input,textarea,select,option,button,datalist,output,[contenteditable],[role="textbox"],[role="searchbox"],[role="combobox"],[role="spinbutton"],[role="dialog"],[aria-hidden="true"],[hidden],[inert],dialog,script,style,noscript,template,object,embed,iframe,svg,canvas'
  const selection = window.getSelection()
  if (
    !selection ||
    selection.rangeCount !== 1 ||
    selection.isCollapsed ||
    document.activeElement?.closest(blocked)
  )
    return empty
  const chosen = selection.getRangeAt(0)
  if (chosen.startContainer.getRootNode() !== document || chosen.endContainer.getRootNode() !== document)
    return empty
  const visible = (node) => {
    if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || node.closest(blocked))
      return false
    const style = getComputedStyle(node)
    if (
      !['', 'none'].includes(style.getPropertyValue('-webkit-text-security')) ||
      style.userSelect === 'none' ||
      parseFloat(style.fontSize) < 5
    )
      return false
    for (const color of [style.color, style.getPropertyValue('-webkit-text-fill-color')]) {
      const alpha = color.match(/(?:,|\/)\s*(0(?:\.\d+)?)\s*\)$/)
      if (
        color === 'transparent' ||
        ((color.startsWith('rgba(') || color.includes('/')) && alpha && +alpha[1] < 0.5)
      )
        return false
    }
    for (let element = node; element; element = element.parentElement) {
      const css = getComputedStyle(element)
      if (
        +css.opacity < 0.5 ||
        css.clipPath !== 'none' ||
        css.filter !== 'none' ||
        (css.maskImage && css.maskImage !== 'none')
      )
        return false
    }
    return true
  }
  const credentials = document.querySelectorAll(
    'input[type="password"],input[autocomplete*="password"],input[autocomplete*="cc-"],input[autocomplete="one-time-code"]',
  )
  for (const control of credentials)
    if (control.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
      const rect = control.getBoundingClientRect()
      if (
        rect.width &&
        rect.height &&
        rect.top < innerHeight &&
        rect.bottom > 0 &&
        rect.left < innerWidth &&
        rect.right > 0
      )
        return { error: 'Close sign-in and payment forms before sharing.' }
    }
  // Walk only the chosen text nodes. Never serialize HTML, form values,
  // link addresses or the tab's path, search string or fragment.
  function read(range, limit) {
    const root = range.commonAncestorContainer
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node = root.nodeType === Node.TEXT_NODE ? root : walk.nextNode()
    let result = '',
      last,
      visited = 0
    for (; node; node = walk.nextNode()) {
      if (++visited > 6000) return tooLarge
      if (!range.intersectsNode(node)) continue
      const parent = node.parentElement
      if (!parent || !visible(parent)) continue
      const start = node === range.startContainer ? range.startOffset : 0
      const end = node === range.endContainer ? range.endOffset : node.length
      if (end <= start) continue
      if (end - start > limit + 100) return tooLarge
      const chunk = node.substringData(start, end - start).replace(/\s+/gu, ' ')
      if (!chunk.trim()) {
        if (result && !result.endsWith(' ')) result += ' '
        continue
      }
      const section = document.createRange()
      section.setStart(node, start)
      section.setEnd(node, end)
      const rects = Array.from(section.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0)
      if (!rects.length) continue
      for (const rect of rects) {
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        if (
          rect.height < 5 ||
          rect.left < 0 ||
          rect.top < 0 ||
          rect.right > innerWidth ||
          rect.bottom > innerHeight ||
          !hit ||
          hit !== parent
        )
          return mixed
      }
      const block = parent.closest('p,h1,h2,h3,h4,h5,h6,div,li,blockquote,section,td,th,pre,article')
      if (result && block !== last) result += '\n'
      result += chunk
      if (result.length > limit) return tooLarge
      last = block
    }
    const text = result
      .replace(/ +/g, ' ')
      .replace(/ *\n */g, '\n')
      .trim()
    return text ? { text } : empty
  }
  const passage = read(chosen, 2600)
  if (passage.error) return passage
  const labels = []
  if (includeLabels === true) {
    const anchors = document.querySelectorAll('a[href]')
    for (let i = 0; i < Math.min(anchors.length, 180) && labels.length < 6; i++) {
      const anchor = anchors[i]
      if (!visible(anchor) || anchor.hasAttribute('download') || anchor.querySelector(blocked)) continue
      const rect = anchor.getBoundingClientRect()
      if (rect.bottom <= 0 || rect.top >= innerHeight || rect.left < 0 || rect.right > innerWidth) continue
      const range = document.createRange()
      range.selectNodeContents(anchor)
      const title = read(range, 70).text
      if (
        !title ||
        title.length < 2 ||
        /[\n@]|https?:|www\.|:~:text|[?&#]\S+=|\b(?:login|password|sign[- ]?(?:in|out)|account|profile|billing|payment|private|token|email|delete|unsubscribe)\b/i.test(
          title,
        )
      )
        continue
      if (!labels.includes(title)) labels.push(title)
    }
  }
  const title = document.title.replace(/\s+/gu, ' ').trim()
  return {
    format: 'opendawn-tab-v1',
    url: site + '/',
    title: title.length <= 100 && title ? title : host,
    text: passage.text,
    labels,
  }
}
