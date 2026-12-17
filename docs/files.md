# Attachments and file exports

## What an attachment includes

The app keeps the original bytes in the local workspace. A text preview or a small set of page images provides context for the selected model. A model request uses a limited excerpt of indexed text. Choosing an online provider can send ordinary attachment text and directly attached images to that provider.

- Text files can use UTF-8 or UTF-16 with a byte-order mark. Up to 100,000 characters are indexed per attachment.
- PNG, JPEG and WebP uploads must be single-frame images up to 8 MiB, 24 megapixels and 8,192 pixels on either side. Container checks catch common damage and oversize images. An image can still fail in a particular decoder.
- DOCX extraction preserves paragraph boundaries, list markers, hard breaks, tabs and table cells. Tracked deletions are skipped. Complex layouts, floating elements and custom numbering may read differently.
- XLSX extraction follows visible workbook sheets and named sheet order. Tab-separated rows preserve blank columns. Large row gaps get row labels. Shared strings, inline text, booleans, common date formats and cached formula results are supported. Formulas without a cached result are shown as text. The importer never recalculates an uploaded workbook.
- PPTX extraction follows presentation order and includes speaker notes. It reads text and tables. Diagrams, photos, transitions and embedded objects are outside text extraction.
- PDF extraction reads selectable text from up to 120 pages and uses the fonts and character maps bundled with PDF.js. For mixed documents with missing text on some pages, attach those pages as images for visual review.

Each file is limited to 15 MiB. Office and PDF uploads run in bounded workers. Office extraction reads only recognized XML parts and rejects corrupt ZIP entries, expanded XML over 20 MiB and document type declarations. It never runs macros or fetches linked documents. Use an unencrypted file in a modern Office format.

## Scanned PDF attachments in chat

A PDF with no selectable text gets up to three local JPEG previews, each up to 1,440 pixels on the longer side. An attachment warning identifies the coverage. The request can include up to three scanned pages in total. To review later pages, attach a smaller PDF containing those pages.

Use a local vision model such as the default Qwen model through Ollama. The app blocks scanned PDF previews for the Claude Code and Codex providers. A local OpenAI-compatible server must support images and be configured for on-device inference. Previews are rendered locally with PDF.js and its native canvas dependency. They provide visual context without generating OCR text or a searchable transcript. Connected-folder indexing reads only selectable text. Removing the attachment record also removes its cached previews.

## Import an editable copy

Open **Import a copy** in Make or import a supported attachment. Review the preview and conversion notes, select a worksheet if needed, and choose **Create copy**. Previewing a local file does not save it as an attachment. Creating the copy saves a separate editable version in the local workspace. The original file stays unchanged. Import runs on this computer without calling a chat model.

| Source | Editable result |
| --- | --- |
| Word (.docx) | A Markdown document with body paragraphs, standard headings, emphasis, lists and simple tables. Tables use their first row as headers. Pictures, headers, footers, embedded objects and page layout are omitted. |
| PDF (.pdf) | A document made from selectable text and, on supported Macs, text recognized in scans. Headings, paragraph breaks and lists are estimated. Images and forms are omitted. Pages with no readable text are marked. Check reading order in columns and tables. |
| PowerPoint (.pptx) | A deck in presentation order with editable titles, text and speaker notes. Slides without readable text get a numbered placeholder. Graphics, animations and master layouts are omitted. |
| Excel (.xlsx) | One visible worksheet at a time, in workbook order. Blank positions, common dates and percentages are preserved. Hidden sheets, charts, merged layout and most formatting are omitted. |
| CSV or TSV | An editable sheet with the first row displayed as headers. Short rows get blank cells. Quoted fields can contain line breaks. CSV supports comma and semicolon delimiters. |
| Plain text (.txt) | A document with literal Markdown punctuation and preserved line breaks. |
| Markdown (.md or .markdown) | A document with Markdown formatting. Raw HTML is shown as text and images may appear as their alternate text. |

Excel formulas import as their last saved values, which can be stale. If a cell has no cached value, the expression is copied as inactive text when available. Formula-like text in imported tables gets a leading apostrophe. Enter a formula yourself to calculate it locally.

The converter reads the original bytes even if the attachment index is shorter. An editable copy can contain up to 900,000 characters. Tables in sheets must fit within 2,000 rows and 256 columns. Documents with nested Word tables, decks above 120 slides and PDFs above 120 pages need to be simplified or split first. If the converter finds incomplete input, missing referenced slides or sheets, or unsupported sizes, it stops and shows an import error.

### Read scans as editable text on a Mac

Choose **Import a copy** for the PDF. On macOS, Make uses Apple Vision for image-only pages and for scans with a little selectable text, such as a page number. It keeps the existing text and adds recognized lines in estimated reading order. Pages with more than five selectable lines or 100 selectable characters skip recognition. A PDF can contain up to 12 pages that need recognition, anywhere in the file. Split longer scans before importing.

The preview names the pages read by Vision and flags pages where the result may be incomplete. **Check names, dates and numbers against the original.** Handwriting, small print, unsupported languages, skewed images and complex layouts can lead to mistakes or omissions. If Vision or the built-in macOS script runner is unavailable, Make can still copy selectable text from mixed PDFs and identifies skipped scans. For an image-only PDF on those systems, first create a searchable PDF.

Recognition runs only during an editable import. It leaves the chat attachment, its previews and the connected-folder index unchanged. A separate process runs the bundled helper with `/usr/bin/osascript` and receives one local JPEG at a time through a pipe. No additional downloads, account or app automation permissions are needed. Each page is limited to 2,200 pixels on its long edge, 3.2 MB of JPEG data and eight seconds of recognition. The recognition stage has a 30-second limit. Closing the import stops pending work. After you save, the copy is an ordinary document. If you share its text with an online provider, the provider can receive that text.

## Exports from Make

- **Word** creates an editable DOCX with native headings, paragraphs, nested lists, task markers, links, tables, quote styling and monospaced code. HTTP and HTTPS links remain clickable. Remote images use their alternate text. Download Markdown to keep the original source.
- **Excel** keeps supported, successfully calculated local formulas editable and saves their current results inside the workbook. It preserves numeric amounts, percentages and leading-zero identifiers, freezes the header and adds filters for complete headers. A trailing total stays outside the filter. Formulas with errors export as their diagnostic text. The original expression remains editable in OpenDawn.
- **CSV** downloads contain values. Formula-like text gets a protective apostrophe. Percentage formulas export their underlying decimal value.
- **PowerPoint** exports editable widescreen slides. Long sections continue on additional slides. The export supports up to 120 output slides.
- **PDF** creates a printable copy of a document, whiteboard or presentation. Open **Download file** in the editor or the file’s menu in Make. To print an earlier revision, select it in **Version history** before downloading.

## Printing to PDF

Documents use A4 pages with selectable text, heading levels, nested lists, checkboxes, quotes, code blocks and tables. Table headings repeat across page breaks. Whiteboards use landscape A4 sheets with up to three columns per sheet. Cards continue under their column heading on later sheets. Presentations use 16:9 pages and **exclude speaker notes**. A long slide can span additional pages.

Printing runs locally in a fresh, sandboxed Chromium process with networking and page scripts disabled. Chromium uses the bundled Inter and Source Serif fonts and falls back to installed fonts for other scripts. Links print as text. Images can appear as their descriptions. The exporter does not retrieve linked files or run embedded HTML. If the print engine is missing, install it once with `npx playwright install --only-shell chromium`.

Each PDF can contain up to 120 pages and 15 MiB. The exporter accepts up to 300,000 source characters and tables up to 10 columns wide. Complex layouts, large boards and excessively long headings may need splitting. If printing fails, Make reports the problem without downloading an error file. Run `node --test tests/files-pdf-export*.test.ts` as a regular user with Chromium installed to check saved revisions, offline isolation, page layout, text extraction and download controls.

## Speaker notes

Try “Create a four-slide workshop briefing with a short speaker note per slide.” Include the names, times and quantities that matter. If the deck must stick to supplied facts, say so explicitly. Make checks up to 16 common times, amounts and counts on the visible slides. Review the generated wording and assignments before presenting.

For a short event schedule, give the topic first. Use separate sentences for the guest count, timed activities and team assignments. For example, “Create a three-slide deck for the gallery opening. Include a speaker note per slide. There are 24 visitors in four groups. Entry starts at 9:15 am, tours begin at 11 am. Lena guides visitors and Sam checks tickets. Use no additional event facts.”

Ollama and named models on the local OpenAI-compatible server can retry a malformed draft once. For a new, self-contained schedule of two to eight slides, Make can keep each time with its activity and each person with their task by quoting the supplied statements. If the second draft still mixes them up and the whole schedule fits, Make can assemble the slides and notes directly from those statements. This recovery is unavailable for existing versions, attachments and linked sources. For an ordinary new deck with a blank subtitle, Make can use the first few slide headings as a cover outline.

In **Edit**, use the **Speaker notes** field below the slide. The **Notes** button shows or hides this area. Moving or duplicating a slide carries its notes with it. Ask “Add speaker notes to every slide” or “Rewrite the speaker note for slide 2” to revise the notes while keeping the visible slide text. Model-generated decks and full-deck note requests support up to 24 slides.

**Present** hides the notes. Both PowerPoint and Markdown downloads include them, so remove anything you don’t want recipients to read. PowerPoint stores each note in its speaker notes area. If a long slide continues across multiple pages, the first page carries its notes. Markdown keeps each note at the end of its slide in a comment such as `<!-- speaker notes: Bring the sample tray. -->`. An editable copy of a PowerPoint file restores the notes to their slides as plain text.

Run `OPENDAWN_TEST_SLIDE_NOTES=1 node --env-file-if-exists=.env --test tests/slide-notes-live.test.ts` to exercise local generation, the PowerPoint round trip and a single-note revision. The test uses the default Ollama model unless you set `OPENDAWN_TEST_AGENT_MODEL` to a model ID from your local OpenAI-compatible server.

## Working with formulas

Ask Make for a calculation explicitly. For example, try “Build a budget with rows for venue, catering and travel. Use columns for budget, actual and variance. Use formulas for actual minus budget and a totals row.” Blank templates wait for both amounts before displaying a difference. Totals use available numeric amounts. A profit sheet can calculate revenue minus expenses and divide total profit by total revenue for its overall margin. Check generated inputs and labels against your source, especially on less structured requests.

In **Edit**, select a cell to see its expression in the formula bar and the calculated result beside it. A green corner marks a formula. The **Formula actions** menu can sum or average the cells above an empty cell. **Fill formula down** copies through consecutive empty cells until the next value or total. Inserting rows or columns moves cell references. **Add row** inserts before a trailing total and extends its ranges. Deleting a referenced cell can leave `#REF!`. Select a cell with an error for an explanation or undo the edit.

| Calculation | Example |
| --- | --- |
| Actual minus budget | `=C2-B2` |
| Amount with a fixed tax rate in F2 | `=ROUND(D2*(1+$F$2),2)` |
| Margin with a blank result for zero revenue | `=IFERROR((B2-C2)/B2,"")` |
| Total for one category | `=SUMIF(A2:A12,"Travel",C2:C12)` |
| Quantity times unit price across all rows | `=SUMPRODUCT(B2:B12,C2:C12)` |
| Monthly payment for a fixed annual rate | `=-PMT(6%/12,360,300000)` |

The local calculator supports one sheet, A1 references, rectangular ranges in aggregate functions, arithmetic, percentages, comparisons, quoted text, `TRUE` and `FALSE`. Available functions are `SUM`, `COUNT`, `MIN`, `MAX`, `AVERAGE`, `ABS`, `ROUND`, `IF`, `IFERROR`, `AND`, `OR`, `SUMIF`, `COUNTIF`, `SUMPRODUCT` and `PMT`. Use commas between arguments and a decimal point in numbers. Bare blank references act like zero in arithmetic. Use `ROUND` to set currency precision. Wildcard criteria, other sheets, named ranges, external data, scripts and macros are unsupported.

The editor supports 2,000 rows including the header and 256 columns. Each formula can use up to 1,000 characters, 256 tokens, 40 nesting levels and 16,000 cells per range. The calculator bounds dependency depth, total work and text output. `#LIMIT!` means a formula or the sheet exceeded a limit. Charts omit rows labeled Total, display up to 200 records, and require nonnegative data for donut charts.

## Verification

Run `node --test --test-concurrency=2 'tests/files*.test.ts' 'tests/sheet*.test.ts' tests/structured.test.ts` for generated fixtures, round trips, corrupt inputs, preview cleanup, provider restrictions, spreadsheet calculations, generation and editor interaction. The sheet UI test uses Playwright Chromium. The import tests cover both original bytes and editable copies, including blank sheets, literal formulas, mixed PDFs and missing Office parts. The tests use isolated local storage without model inference. The connected-folder regression can be checked with `node --test --test-name-pattern='PDF and Office' tests/connectors.test.ts`.
