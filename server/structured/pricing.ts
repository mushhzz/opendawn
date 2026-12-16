import { requireFormat, label, type GeneratedFile } from './validate.ts'
import type { Job } from '../store.ts'

interface Rate {
  amount: number
  literal: string
  symbol: string
}
interface Option {
  text: string
  price: Rate
  each: boolean
}

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
const money = /(?:\b(?:AU|US|NZ|CA)?\$|\$|[€£])\s*\d+(?:,\d{3})*(?:\.\d{1,2})?(?!\d|\.\d)/gi
function rate(raw: string): Rate {
  const n = raw.replaceAll(',', '').match(/[\d.]+/)!
  return { amount: Math.round(Number(n[0]) * 100), literal: raw, symbol: raw.slice(0, n.index).trim() }
}

/** Explicit one-quantity prices and optional add-ons. Requests with tax,
 * discounts, free-form calculations or formula edits use normal generation. */
export function pricingPlan(j: Job) {
  const c = j.compose,
    text = c.text
  if (
    j.mode !== 'artifact' ||
    c.kind !== 'page' ||
    c.artifact ||
    c.attachments?.length ||
    c.sourceId ||
    c.quote ||
    c.skill ||
    c.browser ||
    j.reference ||
    j.extraContext ||
    text.length > 1350
  )
    return
  if (
    !/\b(?:calculator|price estimator|cost estimator|total estimator|order total)\b/i.test(text) ||
    !/\b(?:each|per (?!order\b)|apiece|every (?:person|unit))\b/i.test(text)
  )
    return
  if (
    /%|\b(?:tax|gst|vat|surcharge|discount|tier|free|bundles?|minimum spend|refund|deposit|adult[s]? and (?:kids|children)|slider|radio|dropdown|select menu|stepper|table|log ?in|checkout|pay(?:ment)?|export|submit|coupon|promo|chart|discount|formula|night mode|dark (?:theme|mode)|two (?:number |numeric )?inputs?|pre-?checked|checked by default|initially (?:checked|on|selected)|html|react|tailwind)\b/i.test(
      text,
    )
  )
    return
  const prices = (text.match(money) ?? []).map(rate)
  if (
    prices.length < 1 ||
    prices.length > 4 ||
    new Set(prices.map((p) => p.symbol)).size !== 1 ||
    prices.some((p) => p.amount < 1 || p.amount > 100000000)
  )
    return
  if (prices.length > 1 && !/\b(?:optional|add[- ]?ons?|check\s?box(?:es)?|toggle)\b/i.test(text)) return
  if (prices.length === 1 && /\b(?:optional|add[- ]?ons?|check\s?box(?:es)?|toggle)\b/i.test(text)) return
  const range =
    text.match(/\b(\d{1,6})\s*(?:to|through|–|—|-)\s*(\d{1,6})\b/i) ??
    text.match(/\bbetween (\d{1,6}) and (\d{1,6})\b/i)
  const min = Number(range?.[1] ?? text.match(/\bmin(?:imum)?(?: of| is)?[:=]?\s*(\d{1,6})\b/i)?.[1] ?? 1)
  const max = Number(
    range?.[2] ?? text.match(/\b(?:max(?:imum)?|up to)(?: of| is)?[:=]?\s*(\d{1,6})\b/i)?.[1] ?? 1000000,
  )
  const initial = Number(
    text.match(
      /\b(?:initial(?:ly)?|start(?:s|ing)?(?: with| at)?|default(?:s to)?)(?: (?:number|value|quantity))?(?: of| is)?[:=]?\s*(\d{1,6})\b/i,
    )?.[1] ??
      (min || 1),
  )
  if (min >= max || initial < min || initial > max) return
  const reset =
    !/\b(?:no|without|omit)\s+(?:a\s+)?(?:reset|buttons?)\b/i.test(text) &&
    /\b(?:reset|start over|clear button)\b/i.test(text)
  const extras = prices.slice(1).map((_, i) => 'extra' + (i + 1))
  const fields = ['title', 'quantity', 'unitPrice', ...extras]
  return {
    fields,
    guide: [
      'Prepare a pricing calculator in JSON. The application builds the HTML, calculations, controls and styling. Return just these string fields: ' +
        fields.join(', ') +
        '.',
      'title is a specific short name for this calculator. quantity is a short label for the number input. unitPrice is ONLY the exact price of one base unit, with currency symbol. Use each supplied amount once: ' +
        prices.map((p) => p.literal).join(', ') +
        '.',
      extras.length
        ? 'Each extraN string is an optional addition, in this format: short label | price with currency symbol | once or each. Use once for a flat fee and each only for a fee repeated per unit. Do not put the amount into a label.'
        : '',
    ].join(' '),
    read(data: Record<string, unknown>): GeneratedFile {
      const title = label(data.title, 'calculator title', 96)
      const quantity = label(data.quantity, 'number label', 60)
      const remaining = [...prices]
      function take(value: unknown) {
        const text = typeof value === 'string' ? value.trim() : ''
        const amount = text.match(money)?.[0]
        const position = amount
          ? remaining.findIndex((p) => rate(amount).amount === p.amount && rate(amount).symbol === p.symbol)
          : -1
        requireFormat(position >= 0, 'Use each supplied price with the correct currency exactly once.')
        return remaining.splice(position, 1)[0]
      }
      const unit = take(data.unitPrice)
      const options: Option[] = extras.map((field) => {
        const [text, price, per] = label(data[field], 'optional price', 160).split(/\s*\|\s*/)
        requireFormat(
          text && price && per && /^(?:once|each|per (?:order|unit|person|item))$/i.test(per),
          'For each add-on use label | price | once or each.',
        )
        return { text, price: take(price), each: !/(?:once|order)/i.test(per) }
      })
      const body = calculator({ title, quantity, min, max, initial, unit, options, reset })
      return { title, body }
    },
  }
}

function calculator({
  title,
  quantity,
  min,
  max,
  initial,
  unit,
  options,
  reset,
}: {
  title: string
  quantity: string
  min: number
  max: number
  initial: number
  unit: Rate
  options: Option[]
  reset: boolean
}) {
  const symbol = unit.symbol
  const format = (value: number) => symbol + (value / 100).toFixed(2)
  const caption = (s: string) => escape(s[0].toUpperCase() + s.slice(1))
  const charges = options.map(
    (o) =>
      `<label class="extra"><input type="checkbox" data-price="${o.price.amount}" data-each="${Number(o.each)}"><span>${caption(o.text)}</span><small>+${format(o.price.amount)}${o.each ? ' each' : ''}</small></label>`,
  )
  const limits = max < 1000000 ? min + '–' + max : 'Min ' + min
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)}</title>
  <style>
    * { box-sizing:border-box }
    body { min-height:100dvh; margin:0; padding:clamp(12px,4vmin,52px); display:grid; place-items:center; background:#eef0e9; font:16px/1.35 system-ui,sans-serif; color:#1b322a }
    main { width:min(100%,450px); min-width:0; background:#fff; padding:clamp(20px,6vw,40px); border:1px solid #d8ded4; border-radius:18px; box-shadow:0 8px 25px #143b3011; overflow-wrap:anywhere }
    h1 { font:500 clamp(29px,7vw,42px)/1.06 Georgia,serif; margin:0 0 24px; letter-spacing:-.04em; text-wrap:balance }
    label,.total { display:flex; gap:10px; align-items:center; justify-content:space-between; font-weight:550 }
    label { padding:14px 0; border-top:1px solid #e3e8e1 }
    small { font-size:14px; display:block; color:#56645c; font-weight:400 }
    input[type=number] { width:88px; border:1px solid #bac7be; padding:10px 4px; border-radius:8px; text-align:center; color:inherit; font:600 19px/1.2 system-ui }
    input[type=checkbox] { accent-color:#256448; width:20px; height:20px; margin:0; flex-shrink:0 }
    .extra { cursor:pointer }
    .extra span { flex:1 }
    .total { margin-top:12px; padding:18px 16px; border-radius:10px; background:#1e4d3b; color:white; flex-wrap:wrap }
    output { font-size:30px; line-height:1; letter-spacing:-.04em; font-weight:650; font-variant-numeric:tabular-nums }
    button { width:100%; min-height:44px; margin-top:12px; font:600 15px/1.2 system-ui; border:1px solid #ccd7ce; background:#fff; color:inherit; border-radius:9px; cursor:pointer }
    button:hover { background:#f1f5f0 }
    :focus-visible { outline:3px solid #257051; outline-offset:3px }
  </style>
</head>
<body>
  <main>
    <h1>${escape(title)}</h1>
    <label><span>${caption(quantity)}<small>${format(unit.amount)} each · ${limits}</small></span>
      <input id="quantity" type="number" inputmode="numeric" min="${min}" max="${max}" value="${initial}" step="1" required>
    </label>
    ${charges.join('\n    ')}
    <div class="total">Total <output id="total" aria-live="polite">${format(unit.amount * initial)}</output></div>
    ${reset ? '<button type="button" id="reset">Reset</button>' : ''}
  </main>
  <script>
    const quantity = document.querySelector('#quantity')
    const total = document.querySelector('#total')
    const options = [...document.querySelectorAll('[data-price]')]
    function update() {
      if (!quantity.validity.valid) {
        total.textContent = 'Enter ${limits}'
        return
      }
      const n = quantity.valueAsNumber
      let cents = n * ${unit.amount}
      for (const option of options) {
        if (option.checked) cents += Number(option.dataset.price) * (option.dataset.each === '1' ? n : 1)
      }
      total.textContent = '${symbol}' + (cents / 100).toFixed(2)
    }
    document.addEventListener('input', update)
    document.addEventListener('change', update)
    document.querySelector('#reset')?.addEventListener('click', () => {
      quantity.value = quantity.defaultValue
      for (const option of options) option.checked = false
      update()
    })
    update()
  </script>
</body>
</html>`
}
