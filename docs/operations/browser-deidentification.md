# Browser tools in a Masked or Redacted chat

Written 28 November 2026. Numbers are from that day. Re-measure after a change to
`packages/privacy-gateway/src/browser.ts`, to the browser tools' results, or to the detector.

## What it does, and where

In a Masked or Redacted chat everything DoeDesk's own browser tools (`preview_*`,
`t3_preview_list`) hand an agent is de-identified in the tool handler, before the result exists
anywhere an agent's program can read it. Nothing on the network is involved: the tool returns
what `makeBrowserDeidentifier` gives it. It uses the gateway's detector and vault, so a value has
the stand-in it has everywhere else, and it does not need the gateway in the path of any request.

The browser runs where the tab is: in this server's headless Chromium, or in a desktop app
connected to it. De-identification always runs on the server the chat runs on, where the vault
is. A result from a desktop browser crosses between the person's own two programs as written and
is de-identified on arrival.

`guardOf` (`apps/server/src/mcp/toolkits/preview/privacy.ts`) decides per call: the chat's stored
mode, read from the thread; nothing when privacy is off, the chat is Unmasked, or the chat's
provider is switched to direct, which the chat shows as Unmasked.

## Channels

| Channel                                                                             | Covered          | How                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Page text (`visibleText`)                                                           | Yes              | Checked line by line                                                                                                                                                                                   |
| Accessibility tree: names, values, link targets                                     | Yes              | Checked between the attributes; `[ref=…]`, `[box=…]` and the other attributes are never part of what is checked, so a ref survives                                                                     |
| Title and address, of the tab and of every listed tab                               | Yes              | An address is also checked as it reads once decoded (`%40`, `+`)                                                                                                                                       |
| What a script returned (`preview_evaluate`)                                         | Yes, as text     | Keys and values; no key is taken for an identifier. A value in an encoding (character codes, base64) is not recognized                                                                                 |
| Console and network entries, the action timeline                                    | Yes              |                                                                                                                                                                                                        |
| Dialog message and default text, file chooser, downloads (name, address, path)      | Yes              | The downloaded file itself is a file on disk and is not changed                                                                                                                                        |
| A failed action's own message (Playwright's log quotes the element)                 | Yes              | De-identified like a result; left out when that fails                                                                                                                                                  |
| `select` result (the options now selected)                                          | Yes              |                                                                                                                                                                                                        |
| The tool card's site icon address                                                   | Yes              | Dropped when the page's address holds a value                                                                                                                                                          |
| Screenshot (`includeImage`, `save`)                                                 | Yes              | The image redactor, in the chat's mode. No reader that places words, or a redaction that fails: no pixels, and a note. The saved file is the covered one. Pixels the agent did not ask for are dropped |
| Recording (`preview_recording_*`)                                                   | Refused          | A video cannot be checked                                                                                                                                                                              |
| What the agent types, selects, opens, runs (Masked)                                 | Restored by rule | Below                                                                                                                                                                                                  |
| Device tools (`device_*`), a provider's own web tools, another MCP server's browser | No               | Not these tools                                                                                                                                                                                        |

## The restore rule

A stand-in in a tool's input is turned back into its value:

- always, where the input only finds something in the page: a locator, a selector, the text or
  address `preview_wait_for` waits for, an upload's path;
- where the input goes into the page (typed text, selected values, a dialog's answer, a script,
  an address to open) only if the page is on the person's own computer or network (`isOwnAddress`:
  loopback, private and link-local ranges, Tailscale's range and names, single-label and
  `.local`/`.internal`/`.lan` names), or the site itself showed that value in a browser result
  earlier in this run of the server (same host, or a parent or child of it);
- an address that is one stand-in and nothing else is opened as it was shown: that is a link
  followed.

Otherwise the action is refused, nothing is typed, and the agent is told to ask the person to
type it in the Browser panel. So a name read in the person's CRM can be searched for in that CRM
and is not put into a search box on an outside site. A value the person typed in chat is not put
into a hosted site that has never shown it: there is no list of trusted sites yet, and nothing an
agent can call to add to one.

Which site showed which value is kept in memory only.

While the network gateway is still in a provider's path, it restores stand-ins in a tool call's
input before the tool runs, so the handler receives values and this rule has nothing to decide.
The rule governs wherever a stand-in reaches the tool as written.

In a Redacted chat nothing is restored. An input that holds `[REDACTED]` or a stand-in is
refused with one fixed message that says to act by ref or to tell the person.

## Speed

A page is cut into pieces (a line of text; in the tree, what stands between two attributes). A
piece met before is not sent to the detector again: its de-identified form is remembered, and
read again only when the vault has learned a value since. New pieces are joined, a piece a line,
into texts of up to 3,500 characters, so a page of several hundred new cells is a handful of
texts. A scrolled page moves every box and changes no piece.

Measured with `packages/privacy-gateway/scripts/browser-speed.ts` on three consecutive snapshots
of a Magento admin grid (10,000 to 12,000 characters each), against a Presidio Analyzer on the
same machine:

|                                                        | Median per snapshot | Characters sent to the detector, three snapshots |
| ------------------------------------------------------ | ------------------- | ------------------------------------------------ |
| Each string checked whole, as any other tool result is | 319 ms              | 33,927                                           |
| Cut into pieces, a piece checked once                  | 65 ms               | 7,337                                            |

In the benchmark below, over the 1,100 browser results in 59 real runs: median 0 ms added (more than
half the results held nothing new), 39 to 44 ms on average, 52 to 96 ms at the 90th percentile,
933 ms at worst (a first look at a full grid), about 2% of a run's time. No result went
unchecked. A slower or remote detector moves only the results that hold something new.

## What still leaks

- A value the detector does not flag. In the benchmark below, with Presidio at a minimum score
  of 0.5, no customer name, email or street of the site's tables reached the model in either
  protected arm. Phone numbers written as ten bare digits did (17 distinct numbers in the masked arm, 2 in the redacted), and so did
  7 or 8 of the 35 reviewer nicknames the unmasked arm read, which are single first names.
- A value in an encoding inside a script's result. In an address, base64 that reads as text is
  checked and covered whole (Magento writes a grid's filter that way); other encodings are not.
- Text the reader does not read in a screenshot: see [image-redaction.md](image-redaction.md).
- A value cut by the 20,000-character limit on page text: the last, possibly partial, line of a
  cut text is dropped before the check, so its start does not show.

## Measured: what the modes cost in task success

A pilot, 28 November 2026, on commit `2e12da4e8f`: 30 tasks of WebArena-Verified's
`shopping_admin` site, one run each per mode, Claude Sonnet 5.5 through a DoeDesk chat with these
tools, scored by the benchmark's own checker. 89 of the 90 runs finished; the last masked run
was cut off and is not counted. Counts with a 95% Wilson interval:

| Chat mode | Tasks where no personal value is the answer or an input | Tasks where one is   |
| --------- | ------------------------------------------------------- | -------------------- |
| Unmasked  | 14 of 20 (48% to 85%)                                   | 7 of 10 (40% to 89%) |
| Redacted  | 13 of 20 (43% to 82%)                                   | 0 of 10 (0% to 28%)  |
| Masked    | 14 of 19 (51% to 88%)                                   | 7 of 10 (40% to 89%) |

Masked matched Unmasked on every task both ran. Redacted lost two tasks of the first kind and
gained one; both losses were the detector taking something for a personal value in the task the
person typed (a product named "Olivia", a tracking number), not anything about the browser. It
is a first signal from 30 tasks of one site, not a leaderboard entry. The harness, the sample
and how it differs from the benchmark's standard setup are in the evaluation project,
`doedesk-eval/browser/README.md`.
