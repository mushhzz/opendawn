import type { ArtifactKind } from '../shared/app.ts'

export const formats: Record<ArtifactKind, string> = {
  document:
    'Output a complete Markdown document. Start with a single # heading. Use meaningful sections, concise paragraphs and lists as appropriate.',
  sheet:
    'Output only valid comma-separated values with one header row, optional quoted fields, consistent column count, and real numeric cells. Do not use a Markdown table.',
  data: 'Output valid CSV. Use clear first row labels, numeric cells wherever possible and one observation per row. Never invent data about a real person or business.',
  slides:
    'Create an actual slide deck as Markdown. Start every slide with # and its meaningful title on one line. Separate slides with a line containing only --- . Use a short subtitle on the cover slide. Limit content to 3–5 short bullets per subsequent slide. Use 5–8 slides unless the user says otherwise.',
  page: '',
  design:
    'Design a polished standalone graphic as complete HTML5 with embedded CSS. Use expressive type, a distinctive focal point, and clean negative space. Preserve all supplied copy, spelling, time ranges including BOTH endpoints, dates, numbers and locations verbatim. Never add a year or invented details. Fit the whole composition on one screen at 390 × 585 and 1024 × 768 with zero overflow: border-box, body margin:0, main width:100%, height:100dvh, internal grid using minmax(0,1fr), gaps and font sizes scaled by vmin, all children min-width:0, min-height:0. Limit headings to 11vmin. For portrait use a centered max-width based on height. No fixed pixel widths or heights, giant margins, hidden content, absolute positioning, negative z-index, decorative captions or scrollbars. Put artwork in flow in its own grid row, give any SVG a viewBox, painted visible fills and width and height of 100%. No scripts, forms, comments, remote images or external resources. Start with <!DOCTYPE html>, include a viewport meta tag and descriptive title, end with </html>.',
  motion:
    'Start with <!DOCTYPE html> and include a title, viewport meta and an explicit body. Close with </html>. Make a self-contained animated HTML composition with CSS keyframes. Use considered spacing, varied timing, a seamless loop and a reduced motion fallback. No scripts, remote assets, forms or network calls.',
  whiteboard:
    'Arrange a whiteboard in Markdown. First line a # title, then 3–6 sections with ## headers. Use one short bullet per idea or sticky note. No other prose.',
}
