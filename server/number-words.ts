// Bounded English cardinals. Indices are the corresponding values, 0–99.
const small = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
]

export const amountNames = [
  ...small,
  ...['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'].flatMap((tens) => [
    tens,
    ...small.slice(1, 10).map((unit) => tens + ' ' + unit),
  ]),
]
export const countWords = [...amountNames].reverse().join('|').replaceAll(' ', '[ -]')
