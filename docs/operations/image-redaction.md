# Images sent redacted

Written 19 November 2026. Numbers are from that day, with the detection and reading engines that
DoeDesk Cloud used then.
Re-run the corpus after a change to the reader, the detector or `packages/privacy-gateway/src/redaction`.

## What it does

In a Masked or Redacted chat a picture reaches the AI as a file in the chat's de-identified
copy: the picture itself, with a black box over each personal detail and the detail's stand-in,
or the redaction label, written on the box in white. That holds for a picture in the person's
folder and for one attached to a message, which is put in the copy like any file. A picture with
a part that could not be checked, and that nobody reviewed in the De-identification Studio, is
not put in the copy; the chat lists it under "Not given to your AI". There is no setting for
this, and no picture is changed on its way to an AI company.

## The risk this path has that the text path does not

Text the reader does not read never leaves on the text path. On this path it stays in the pixels.
So a miss by the reader, a misreading, or a box drawn a letter short is a leak. Every rule below
exists for that reason, and none of them removes the risk: see "What still leaks".

## The rules

Code: `packages/privacy-gateway/src/redaction/`. Each number is in `DEFAULT_REDACTION_POLICY`.

1. **Only pixels.** The file is opened as what its first bytes say it is, never as what the
   request calls it. EXIF orientation is applied, transparency is flattened onto white, only the
   first frame or page is taken, and the result is written again from the pixels. EXIF, GPS,
   thumbnails, XMP, colour profiles and PNG text chunks do not survive, and nothing can be read
   back through an alpha channel. SVG, PDF, text, BMP and damaged files are refused.
2. **Two sizes, one set of positions.** The reader sees the picture at up to 4000 pixels on its
   long side; the model gets it at up to 1568 pixels and 1.15 megapixels. Positions found in the
   first are scaled into the second.
3. **Boxes follow the reader's own outline of each word**: four corners, so a box is turned and
   skewed as the text is. Each is padded (6% of the line's height along the text, 25% across,
   plus 1 and 2 pixels), made at least as tall as its line, joined with its neighbours of the
   same value, and grown along the text to the nearest clear gap.
4. **Detection runs on text, and is mapped back to words.** The page is given to the same
   detector and vault as any text, twice: line by line, as any document is, and as one line, so
   that a value that wraps is one value. A line that stops short of the lines set like it was
   ended on purpose: a value the local rules find on it does not run on into the line under it
   (a phone number above a date, a name above a job title). Lines the reader returns in an order or spacing that
   hides a value are given once more, rewritten: left-to-right runs on an Arabic page put back
   in order (the reader returns a spaced IBAN last group first), letter-spaced writing joined
   up, letters written one under another joined up, a word hyphenated across a line joined up.
   A word found in any version is covered. Reversing the groups is a second reading, not
   always a correction: a phone may already start with its plus, and the two lines of a
   wrapped IBAN may run in different directions. The checksum helps choose a reading,
   never whether a number deserves protection.
5. **Stand-ins are the vault's.** A value gets the stand-in it has in text. Every part of a value
   that wraps or is split across cells carries the same one on the picture. The accompanying
   text uses one stand-in for a wrapped mention, so it restores once. Separate mentions still
   repeat. Identifiers the vault already knows are found whatever the spacing.
6. **What cannot be read is covered.** A word the reader gives less than 0.6 confidence and a
   word less than 14 pixels high in the picture the reader saw are covered and marked `?` or
   `[UNREADABLE]`. A letter-spaced run with any covered piece is covered whole. Four
   narrower limits keep crisp Arabic legal print from being covered wholesale, each measured on
   the reader's own scores (4 December 2026):
   - A printed word of Arabic letters alone (no digit, no letter of another script, not
     handwriting) is covered below 0.4. The reader gives crisp Arabic print 0.40 to 0.59,
     lower with a hyphen or comma attached, and a word it has misread about 0.15.
   - A printed word that is one whole calendar date or clock time (separators written, a
     four-digit year, a month and day that exist) is covered below 0.35. Any other number keeps
     0.6: an ID, a phone number or an account has no such shape.
   - A word between 9 and 14 pixels high is read when the middle word of its line is 14 pixels
     or more: digits stand lower than the letters beside them. A line that is fine print
     throughout, or but for one tall word, is covered as before.
   - A sign standing alone (a dash, a comma) is never covered for being low or unsure; a long
     unsure stretch read as signs alone is. An unread word no longer passes its box to the
     numbers and signs beside it; a covered value still does.

   Marks the reader returned no word for (letter-sized marks in a row or column, a code that
   would not decode, a drawing) are left open by default (`coverUnreadInk: false`, since
   v2026.12.9): covering them hid stamps, signatures and graphics people needed the AI to see.
   The user turns covering on for every file in Settings, Privacy, or for one file in the
   De-identification Studio; the per-file choice is kept on the file's layer and wins. When on,
   one kind of mark is still let be: fewer than a dozen large marks in colour, each where one
   flat tone meets another, which is the outline of a logo's shapes. Marks that are many,
   small, black on white or blurred are covered.

7. **The picture is read again before it is sent.** The bytes that would be sent are read by the
   reader a second time, and the detector is run on what is visible. Two things can follow.
   Something shows that the first reading did not account for (a value outside every word read
   before, or beside a box): it is covered where it was found, every box is widened by 60%, and
   the result is read a third time; if something still shows, the image is not sent. Or the
   detector, seeing the page without the values already found, now flags a word it passed
   before: that word is covered too, and the image is sent without another reading, because it
   is the picture just read with black added.
8. **Labels.** The stand-in is written on the box when it fits at 14 pixels high or more. A
   smaller box gets a number, and the numbers are explained in a text block after the image,
   which also lists every stand-in written on a box. A box too small for a number is listed
   there without one. Labels are drawn from a fixed dot face that holds only capital letters,
   digits, brackets, underscore and `?`: a label cannot be made from what its box hides.
9. **When it cannot be done, the image is not sent.** A reader that is down, late, or answers
   without word positions; positions that do not match the text; a file that is not an image;
   a failed re-read: each ends with the masked text of the image and a line saying why, or, if
   the image cannot be read as text either, with the withheld note. Never with the image.

The same image is read once: its result is kept in memory and reused on every turn while the
vault marks the same words in it, so each turn sends the same bytes.

## Measured

Three sets of generated images with pixel-accurate ground truth (the evaluation repository,
`audit/redaction`), run with the real reader and detector. "Legible" means the value, or a telling
part of it, is in the text the reader returns for the sent image outside its boxes, or in the
text of a second, unrelated reader (Tesseract, English only).

| Set                                                                 | Images sent                                          | Sensitive values legible in a sent image | Sensitive ink outside boxes                      | Other text covered |
| ------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------- | ------------------------------------------------ | ------------------ |
| Main corpus, 119 files. The rules were set while looking at it      | 111 of 112 valid images; 7 of 7 broken files refused | 0 of 940                                 | 0.01% (129 of 879,060 pixels; 6 values have any) | 15%                |
| First unseen set, 35 images, as first run                           | 35 of 35                                             | **14 of 238 (5.9%)**                     | 6.4%                                             | 17%                |
| The same set after two rules were changed because of it             | 35 of 35                                             | 0 of 238                                 | 0.18% (a title beside a name)                    | 19%                |
| Second unseen set, 28 images, written after those changes, run once | 28 of 28                                             | 0 of 182                                 | 0 of 145,733 pixels                              | 17%                |

The first unseen run is the number to remember. All 14 were names the detector did not flag.
Two causes were this code's: the page was given to the detector as one line, and the detector
finds names in line-broken text that it misses in a single line; and a name the detector found
only on the re-read was discarded as a word already judged. Both are fixed (rules 4 and 7). The
third cause is the detector's own recall, which no rule here changes.

What that leaves as evidence for the rules as they are now: one unseen set of 28 images, 182
mentions, none legible. With none in 182, the rate could still be as high as about 1.6% (95%).

|                                                |                                                                         |
| ---------------------------------------------- | ----------------------------------------------------------------------- |
| Images withheld after redaction failed         | 1 of 175 valid images across the three sets (a strongly angled photo)   |
| Metadata, alpha, extra frames in what was sent | none in 174                                                             |
| Reader pages for a new image                   | 2 for 171 of 174, 3 for the rest. The text path uses 1                  |
| Time added for a new image                     | median 2.6 s, 90th percentile 3.3 s, with two reads of about 1.2 s each |
| Time added on later turns                      | none for the reader; the kept result is reused                          |

## What still leaks, or is not covered

- **A value the detector does not flag is not covered**, and what leaks is the exact pixels.
  This was 14 of 238 on the first unseen set. The re-read gives the detector a second look at
  the page with the found values gone, which caught the rest there; it will not always.
- **A confident misreading.** Print about 8 pixels high came back as "Falsal Al-Harbl" at 0.95
  confidence; no detector takes that for a name. Rule 6 covers print under 14 pixels for this
  reason. Above that height the same failure is possible and was not seen in the corpus.
- **Parts of letters.** Up to 0.18% of sensitive ink: a letter of an account's country code
  run into the previous word, the first stroke of an Arabic name, a title before a name.
- **Faces, ID photos, signatures, logos, drawings, maps.** Not covered automatically; users can draw manual de-identification regions over them in the De-identification Studio.
- **QR codes and barcodes.** Decoded locally (`packages/privacy-gateway/src/redaction/barcodes.ts`, `zxing-wasm`) on every image and rendered PDF page. Codes carrying personal/account identifiers, Saudi ZATCA TLV payloads, contact cards, airline boarding passes (the passenger's name stands in fixed columns), or document-verification links are covered automatically. Any other payload is text and goes through the same detection as text, so a code that only names someone is covered too; if that detection cannot be asked, the code is covered and says it could not be checked. Benign codes are left open and reported so the user can override them in the Studio.
- **Unread marks, by default.** Text-like marks the reader returned no word for are left open
  unless the user turns covering on (rule 6). A value written in them reaches the AI as pixels.
- **PDFs.** See [PDFs](#pdfs).
- **Vertical writing in scripts other than upright Latin letters and digits** was not tested.

## PDFs

File de-identification never trusts a PDF's own text layer (reversed Arabic glyph streams,
missing form values, stamps and signatures that are only pictures). The reader is sent the PDF
file itself in one request (`deidentify/formats/pdf.ts`), and each page is still drawn locally
(`pdfPages.ts`, `pdfjs-dist` + `@napi-rs/canvas`, 300 dots an inch: at 200 the digits of 7 pt
print fall under rule 6's 14 pixels) for the QR and barcode scan, the Studio, and the copy, which
is a new multi-page PDF of the painted pages and nothing else.

The reader's positions (pixels, inches or points) are scaled onto each drawn page. They are used
only when the reader returned every page and each page has the drawn page's shape to within 5%.
Otherwise, and for files over 20 MB, a reader that refuses PDFs, or one that answers without
word positions (remembered until the reader changes or the app restarts, so it is not sent the next PDF whole), each page is
sent as a picture as before. A reader that is down, late, or refuses the key fails the whole
file closed on that one request: every page is hidden until a person looks, with no request per
page.

## The reading tool

`ocr_masked` is offered to agents by default and can be switched off in Settings, Privacy. It
takes the absolute path of an image or PDF and returns the text read from it with stand-ins,
through the same vault. It never returns unmasked text: if the text cannot be checked, it returns
an error. The server reads the file with the user's rights and asks nobody, so it reads only
where the agent could read without asking: inside the calling thread's workspace, or anywhere
for a thread in full access. Links are resolved before the check.

## What the user can download

Settings, Privacy, "What was sent in place of files" lists each recent image or document with
the redacted image, the masked text, or both. They are kept in `<state>/privacy/redactions/`
(folder 0700, files 0600), named by a hash of the original, for seven days or 200 records, and
can all be deleted from the same screen. The original file is never written there. This store is
new with this feature.

## What changed elsewhere

- DoeDesk Cloud: `POST /v1/ocr?layout=1` asks for `layout` (each word's corners, confidence and
  position in the text). It takes `application/pdf` too and answers one layout page per PDF
  page, in inches as Azure Read does (the stand-in in `scripts/packaged-formats.mjs` follows it). Whenever a detection service returns no positions, the app sends masked
  text with a line saying the image could not be redacted. The text is the one that reading returned: the
  image is not read, or counted against the allowance, a second time.
- The server stages `sharp` (libvips) beside its other native packages. HEIC is opened with
  macOS `sips`; elsewhere a HEIC file is refused.

## Running the measurements

The live check with real provider sessions is `packages/privacy-gateway/scripts/redaction-live.ts`.
