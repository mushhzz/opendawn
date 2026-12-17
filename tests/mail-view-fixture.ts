// Two distinct representations of the same message, including a folded list
// in the plain alternative and a small inline PNG in the HTML alternative.
export const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
export const plainPart =
  '*Please confirm these details:*\r\n\r\n*1. Print schedule*\r\n\r\n   - Can we collect the\r\n     proofs on Friday?'
export const htmlPart = `<!doctype html><html><head><style>body { display:none }</style></head><body>
<div dir="ltr"><p>Hi Alex,</p>
<p><strong>Please confirm these details:</strong></p>
<p><b>1. Print schedule</b></p>
<ul><li>Can we collect the proofs on <em>Friday</em>?</li><li>Who will sign off the final version?</li></ul>
<h3>2. Quantities &amp; delivery</h3>
<table><tbody><tr><th>Item</th><th>Quantity</th></tr>
<tr><td>Invitations</td><td>240</td></tr><tr><td>Place cards</td><td>95</td></tr></tbody></table>
<p>See the <a href="https://example.org/proofs?job=42&amp;v=3">proofs</a> before replying.</p>
<p>Thank you,<br>Jo <img src="cid:dot@fixture" alt="Print shop" width="12"></p>
<blockquote type="cite"><p>On Monday, Alex wrote:</p>
<p>We’ll be ready for the last print run.</p></blockquote></div>
<img src="https://remote.example.org/open" width="1" height="1">
</body></html>`

export function multipart(html = htmlPart) {
  return [
    'MIME-Version: 1.0',
    'Content-Type: multipart/related; boundary=related',
    '',
    '--related',
    'Content-Type: multipart/alternative; boundary=alternative',
    '',
    '--alternative',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    plainPart,
    '--alternative',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html).toString('base64'),
    '--alternative--',
    '--related',
    'Content-Type: image/png',
    'Content-ID: <dot@fixture>',
    'Content-Disposition: inline',
    'Content-Transfer-Encoding: base64',
    '',
    pixel,
    '--related--',
    '',
  ].join('\r\n')
}
