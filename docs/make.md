# Make and file revisions

**Make** lists recent files and offers blank files and starter templates. Describe a result, choose a format or let an ordinary chat request select one. Documents and whiteboards use Markdown, sheets and data use CSV, decks use Markdown with sections for slides and speaker notes, and designs, pages and motion use standalone HTML. Each file belongs to a channel.

Use **Edit** or **Edit source** to make a change. Save it to create a revision. Open **Version history** to inspect an earlier revision, download it, or restore it as the current version. The toolbar protects unsaved edits. Unsaved comment drafts stay in memory only while the file is open. Use **Comments** to send an individual note to the assistant. Check the updated content before using it.

## Bring an existing file

Drop a supported file onto Make or start from a file attached to a message. Review the import and choose a worksheet when needed. The editable copy is independent of the original. See [File formats](files.md) for text extraction, preview limits, formulas, scanned PDFs and downloads.

A quote or an open file identifies the revision for a follow-up. A clear reference to the preceding assistant response in the same conversation can also select a recent file. An edit based on a stale revision fails if the file changed in the meantime. A conversion creates a separate file. Follow-up questions about the contents can leave the file unchanged.

Try “Turn that proposal into a three-slide deck. Include the updated budget.” OpenDawn can use the proposal’s current revision directly. If a direct conversion names a file type that doesn’t match the latest result, chat asks for the source. Reply to the message with that file or attach it again.

A clear follow-up such as “Make a chart from this CSV” can reuse the preceding upload within 90 minutes when history is enabled. Check the repeated attachment chip. The app requires attaching it again after a model change. An ordinary model reply can include selected data, so choose a local model before adding sensitive material.

## Precise edits

These standalone instructions use local operations on the selected file. They do not need a model to reconstruct its other contents.

| File | Examples |
| --- | --- |
| Document or whiteboard | `Replace "June" with "July".` · `Replace all "Draft" with "Reviewed".` |
| Presentation | `Move slide 4 before slide 2.` · `Rename slide 2 to "What changed".` · `Duplicate slide 3.` |
| Sheet or data | `Set C4 to =SUM(C2:C3).` · `Set B3 to "Approved".` · `Insert a row after row 3.` · `Clear C5.` |

Replacement text is case sensitive. If it appears several times, choose **replace all** or edit the desired occurrence by hand. Slide operations retain each slide’s notes. Sheet operations validate the supported formula syntax and reject changes that cannot safely preserve references. Descriptive rewrites and complex transformations can use the chosen model.

## Check a table

Attach the included [workshops.csv](../examples/workshops.csv) or paste the block below in a sheet’s source editor.

```csv
Session,Site,Booked,Capacity
Morning glazes,North,14,20
Paper florals,South,17,18
Bookbinding,North,9,16
```

- “Which session has the fewest seats left? Quote the exact row and give total bookings.” The expected result is Paper florals, one place remaining, 40 total bookings.
- “Make a line chart of Booked from this CSV.” Switch between the table and chart, choose a series, or download a PNG. Charts show at most 200 non-total rows.
- “Build a dashboard of Booked from this CSV, with Site filters.” In the saved web page, choose **Run → Run offline**. Filter to North for two sessions and 23 bookings. Select Capacity for 36 places, search for a session, select a column heading to sort, or reset.

Simple questions about a single rectangular table can use exact local arithmetic. This includes whole-column sums, means, tied minima and maxima, and some paired differences such as capacity minus bookings. The parser can quote the original CSV record. Ambiguous questions, filters, missing values, mixed units and compound research tasks can go to the model. Check the input and the answer before relying on them.

## Interactive dashboards

For a direct request using one CSV, TSV, worksheet or saved sheet, OpenDawn can create an independent web page from a snapshot of the data. It retains the displayed values, without requiring the model to retype them. It uses locally evaluated formulas for a saved sheet. Imported workbook formulas rely on cached values. The dashboard does not refresh when the source changes.

- Use one header row, unique column names and at least one complete numeric column with consistent units. Separate row labels and measures. Labeled totals are excluded. Remove subtotals first.
- The fixed layout supports up to 48 columns, 25,000 data cells and 900,000 characters of output. The input sheet limit still applies. One low-cardinality category can provide filter buttons. Search covers all displayed columns. Ranking shows up to eight records. Bar lengths use absolute magnitudes and the labels preserve signs.
- A selected percentage column with literal % values reports an unweighted mean. Other numeric measures show the sum. The dashboard does not infer business semantics or weighting. Amounts are formatted to at most 12 significant digits. Source rows remain available in the table.
- Download the HTML to keep a portable copy. It includes the records, even when you filter them out of the display. Treat it as sensitive if the original was sensitive. Custom chart layouts and new calculations can use general page generation and need independent checking.

## Generated pages, designs and motion

A small local model can be inconsistent with JavaScript and layout. A simple pricing calculator with one quantity and explicit prices uses a tested form. The model supplies labels and assigns the unit amount and optional charges. The app checks the prices against the request, uses cents and validates the quantity. Check the distinction between per-unit and per-order fees. More complex pricing rules use the general generator.

Simple portrait event posters can use a responsive print layout. The model supplies the copy, palette, type choice and optional vector artwork. Dates and time ranges in supported formats are checked against visible text. Check titles, locations, dense copy and artwork. Other design requests use generated HTML and CSS.

General page generation checks HTML completeness, script syntax and some common offline compatibility issues. A malformed Ollama response can get one correction attempt. Hosted subscription requests are never automatically repeated for format repair. These checks inspect source only. They cannot verify every interaction, factual claim, layout, or program. Inspect an interactive revision before pressing **Run offline**. [How previews work](preview.md)
