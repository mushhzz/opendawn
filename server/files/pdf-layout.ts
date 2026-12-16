/** Executed by Playwright in the print context. Only this fixed layout code
 * runs. Slide content is already inert text, never source code or markup. */
export async function arrangePages(maxPages: number) {
  await document.fonts.ready
  const body = document.body
  if (body.className === 'document') {
    // Actual pagination, table headers and line breaks are handled by print CSS.
    // Reject obviously oversized layouts before running the print engine.
    if (body.scrollHeight > maxPages * 990) return -1
    return 0
  }
  const deck = body.className === 'slides'
  const frameList = [...body.querySelectorAll<HTMLElement>('.frame')]
  const pages: HTMLElement[] = []
  const flows = (page: HTMLElement) => [...page.querySelectorAll<HTMLElement>('.flow')]
  const fits = (el: HTMLElement) => el.scrollHeight <= el.clientHeight + 1
  for (const original of frameList) {
    if (deck && !fits(flows(original)[0])) original.classList.add('compact')
    const pending = flows(original).map((root) => {
      const items = [...root.children] as HTMLElement[]
      root.replaceChildren()
      return items.reverse()
    })
    const template = original.cloneNode(true) as HTMLElement
    let frame = original
    while (true) {
      if (pages.push(frame) > maxPages) return -1
      const columns = flows(frame)
      for (const [index, column] of columns.entries()) {
        const items = pending[index]
        if (!column.parentElement?.hidden && column.clientHeight < 72) return -2
        if (!items.length) continue
        while (items.length) {
          const next = items.at(-1)!
          column.append(next)
          if (fits(column)) {
            items.pop()
            continue
          }
          if (column.childElementCount > 1) {
            next.remove()
            break
          }
          // An unusually long individual paragraph or board card can exceed
          // an entire page. Find a safe text break using the actual font size.
          const text = Array.from(next.textContent || '')
          let low = 0,
            high = text.length
          while (high - low > 1) {
            const mid = Math.floor((high + low) / 2)
            next.textContent = text.slice(0, mid).join('')
            if (fits(column)) low = mid
            else high = mid
          }
          if (!low) return -2
          const gap = text.lastIndexOf(' ', low)
          if (gap > low * 0.72) low = gap
          next.textContent = text.slice(0, low).join('').trimEnd()
          const rest = next.cloneNode(false) as HTMLElement
          rest.textContent = text.slice(low).join('').trimStart()
          rest.classList.remove('bullet')
          items[items.length - 1] = rest
          break
        }
      }
      if (!pending.some((items) => items.length)) break
      const continued = template.cloneNode(true) as HTMLElement
      continued.classList.remove('cover')
      continued.querySelectorAll<HTMLElement>('.lane').forEach((lane, i) => {
        lane.hidden = !pending[i].length
      })
      frame.after(continued)
      frame = continued
    }
  }
  for (const [i, page] of pages.entries()) {
    const number = document.createElement('div')
    number.className = 'number'
    number.textContent = i + 1 + '  /  ' + pages.length
    page.append(number)
  }
  return pages.length
}
