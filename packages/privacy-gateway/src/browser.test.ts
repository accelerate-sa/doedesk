import { describe, expect, it } from "vite-plus/test";

import {
  BROWSER_NOTES,
  type BrowserChatMode,
  BrowserUncheckedError,
  isOwnAddress,
  makeBrowserDeidentifier,
} from "./browser.ts";
import {
  cacheDetector,
  combineDetectors,
  type Detector,
  DetectorUnavailableError,
  patternDetector,
} from "./detect.ts";
import { PLACEHOLDER_SOURCE } from "./placeholders.ts";
import { Pseudonymizer } from "./pseudonymizer.ts";
import { makeImageRedactor } from "./redaction/redactImage.ts";
import { listDetector, paintPage, plantedReader, pngOf } from "./redaction/testkit.ts";
import { Vault } from "./vault.ts";

const NAMES = ["Emma Lopez", "Sarah Miller", "Omar Haddad"];
const STAND_IN = new RegExp(PLACEHOLDER_SOURCE);
const PERSON = /DOE_PERSON_[A-Z2-9]{5}/;

/** A de-identifier over the detectors the gateway builds, counting the texts a service is sent. */
const setup = (options: { readonly failing?: boolean } = {}) => {
  const sent: Array<string> = [];
  const names: Detector = {
    detect: (texts) => {
      sent.push(...texts);
      if (options.failing === true) {
        return Promise.reject(
          new DetectorUnavailableError("The detection service is unreachable."),
        );
      }
      return listDetector(NAMES).detect(texts);
    },
  };
  const pseudonymizer = new Pseudonymizer(
    new Vault(),
    cacheDetector(combineDetectors([patternDetector, names])),
  );
  return { sent, pseudonymizer, browser: makeBrowserDeidentifier({ pseudonymizer }) };
};

const TREE = [
  "- generic [active] [ref=t3-4-e1]:",
  '  - heading "Customers" [level=1] [ref=t3-4-e2] [box=0,0,400,32]',
  "  - table [ref=t3-4-e3]:",
  '    - row "Emma Lopez emma.lopez@example.com" [ref=t3-4-e4] [box=0,40,400,24]:',
  '      - cell "Emma Lopez" [ref=t3-4-e5] [box=0,40,200,24]',
  '      - link "emma.lopez@example.com" [ref=t3-4-e6] [cursor=pointer]:',
  "        - /url: mailto:emma.lopez@example.com",
  '  - textbox "Customer name" [ref=t3-4-e7]: Sarah Miller',
  '  - button "Save" [ref=t3-4-e8] [box=0,80,60,24]',
].join("\n");

const snapshot = (tree = TREE) => ({
  url: "http://crm.internal/customers?email=emma.lopez@example.com",
  title: "Customers: Emma Lopez",
  loading: false,
  visibleText: "Customers\nEmma Lopez\temma.lopez@example.com\nSarah Miller\nSave",
  accessibilityTree: tree,
  consoleEntries: [
    {
      level: "error",
      text: "Failed to load profile of Emma Lopez",
      timestamp: "2026-11-28T10:00:00Z",
    },
  ],
  networkEntries: [
    {
      url: "http://crm.internal/api/customers?q=Sarah+Miller&phone=0551234567",
      method: "GET",
      status: 200,
      failed: false,
      timestamp: "2026-11-28T10:00:00Z",
    },
  ],
  actionTimeline: [
    {
      id: "a1",
      action: "click",
      status: "failed" as const,
      startedAt: "2026-11-28T10:00:00Z",
      error: "locator resolved to <td>Emma Lopez</td>",
    },
  ],
  screenshot: { width: 800, height: 600 },
});

const check = <T>(
  browser: ReturnType<typeof setup>["browser"],
  value: T,
  mode: BrowserChatMode = "masked",
  site: string | undefined = "crm.internal",
) => browser.result(value, { mode, what: "tool result: preview snapshot", site });

const refsOf = (tree: string) => [...tree.matchAll(/\[ref=[\w-]+\]/g)].map((match) => match[0]);

describe("browser results", () => {
  it("replaces every value a snapshot carries and leaves refs, boxes and structure as they were", async () => {
    const { browser } = setup();
    const { value, replaced } = await check(browser, snapshot());
    const text = JSON.stringify(value);

    for (const real of [...NAMES.slice(0, 2), "emma.lopez@example.com", "0551234567"]) {
      expect(text).not.toContain(real);
    }
    expect(text).not.toContain("Sarah+Miller");
    expect(replaced).toBeGreaterThan(0);
    // Every channel: address, title, page text, tree, console, network, a failed action's words.
    for (const channel of [
      value.url,
      value.title,
      value.visibleText,
      value.accessibilityTree,
      value.consoleEntries[0]?.text,
      value.networkEntries[0]?.url,
      value.actionTimeline[0]?.error,
    ]) {
      expect(channel).toMatch(STAND_IN);
    }
    expect(refsOf(value.accessibilityTree)).toEqual(refsOf(TREE));
    expect(value.accessibilityTree).toContain("[box=0,40,200,24]");
    expect(value.accessibilityTree).toContain('- button "Save" [ref=t3-4-e8]');
    expect(value.accessibilityTree).toContain('- heading "Customers" [level=1]');
    // What names a kind, an id or a time is not page content and is never rewritten.
    expect(value.networkEntries[0]?.method).toBe("GET");
    expect(value.actionTimeline[0]?.id).toBe("a1");
    expect(value.consoleEntries[0]?.timestamp).toBe("2026-11-28T10:00:00Z");
  });

  it("gives one value one stand-in wherever it stands", async () => {
    const { browser } = setup();
    const { value } = await check(browser, snapshot());
    const inTree = /cell "(DOE_PERSON_[A-Z2-9]{5})"/.exec(value.accessibilityTree)?.[1];
    expect(inTree).toBeDefined();
    expect(value.title).toContain(inTree);
    expect(value.visibleText).toContain(inTree);
    expect(value.consoleEntries[0]?.text).toContain(inTree);
  });

  it("does not take page text that imitates a ref for one", async () => {
    const { browser } = setup();
    const tree = '- cell "Emma Lopez [ref=Omar Haddad] [box=Sarah Miller]" [ref=t3-1-e2]';
    const { value } = await check(browser, { accessibilityTree: tree });
    expect(value.accessibilityTree).not.toMatch(/Emma|Omar|Sarah/);
    expect(value.accessibilityTree).toContain("[ref=t3-1-e2]");
  });

  it("checks the keys and the id-like fields of what a script returned", async () => {
    const { browser } = setup();
    const returned = { id: "Emma Lopez", status: "emma.lopez@example.com", "Sarah Miller": 3 };
    const { value } = await browser.result(returned, {
      mode: "masked",
      what: "tool result: preview evaluate",
      free: true,
    });
    expect(JSON.stringify(value)).not.toMatch(/Emma|Sarah|example\.com/);
    expect(Object.keys(value).some((key) => PERSON.test(key))).toBe(true);
    expect(Object.values(value)).toContain(3);
  });

  it("covers a value a page packed into its address as base64", async () => {
    const { browser } = setup();
    const packed = Buffer.from("created_at[locale]=en_US&email=emma.lopez@example.com").toString(
      "base64",
    );
    const plain = Buffer.from("created_at[locale]=en_US&detail=disappointed1").toString("base64");
    const { value } = await check(browser, {
      url: `http://shop.internal/admin/review/index/filter/${packed}/form_key/hAgpsRzolafbLLyB/`,
      title: `http://shop.internal/admin/review/index/filter/${plain}/`,
    });
    expect(value.url).toBe(
      "http://shop.internal/admin/review/index/filter/[REDACTED]/form_key/hAgpsRzolafbLLyB/",
    );
    expect(value.title).toContain(plain);
  });

  it("writes [REDACTED] and no stand-in in a redacted chat", async () => {
    const { browser } = setup();
    const { value } = await check(browser, snapshot(), "redacted");
    const text = JSON.stringify(value);
    expect(text).not.toMatch(STAND_IN);
    expect(text).not.toMatch(/Emma|Sarah|example\.com/);
    expect(value.accessibilityTree).toContain(
      '- cell "[REDACTED]" [ref=t3-4-e5] [box=0,40,200,24]',
    );
    expect(refsOf(value.accessibilityTree)).toEqual(refsOf(TREE));
  });

  it("hands over nothing when the result cannot be checked", async () => {
    const { browser } = setup({ failing: true });
    const outcome = await check(browser, snapshot()).then(
      (checked) => checked,
      (cause: unknown) => cause,
    );
    expect(outcome).toBeInstanceOf(BrowserUncheckedError);
    expect(String((outcome as Error).message)).not.toMatch(/Emma|Sarah|example\.com/);
  });

  it("asks the detector only about what is new on the page", async () => {
    const { browser, sent } = setup();
    await check(browser, snapshot());
    const first = sent.length;
    expect(first).toBeGreaterThan(0);
    // A whole page of new pieces is a handful of texts, not one a piece.
    expect(first).toBeLessThan(4);

    // The same page again, scrolled: every box moved, and nothing is asked.
    await check(browser, snapshot(TREE.replaceAll("[box=0,", "[box=12,")));
    expect(sent.length).toBe(first);

    // One new row: one more text, holding only that row.
    const grown = `${TREE}\n  - cell "Omar Haddad" [ref=t3-4-e9]`;
    const { value } = await check(browser, snapshot(grown));
    expect(sent.length).toBe(first + 1);
    expect(sent.at(-1)).toBe('- cell "Omar Haddad"');
    expect(value.accessibilityTree).not.toContain("Omar Haddad");
    expect(browser.timings().results).toBe(3);
  });

  it("replaces a value learned later in a piece it had already checked", async () => {
    const { browser, pseudonymizer } = setup();
    const page = { visibleText: "Order 7 was placed by Lopez-Garcia" };
    expect((await check(browser, page)).value.visibleText).toContain("Lopez-Garcia");
    pseudonymizer.vault.tokenFor("PERSON", "Lopez-Garcia");
    expect((await check(browser, page)).value.visibleText).not.toContain("Lopez-Garcia");
  });
});

describe("browser inputs", () => {
  const standInFor = async (browser: ReturnType<typeof setup>["browser"], site: string) => {
    const { value } = await check(browser, { visibleText: "Emma Lopez" }, "masked", site);
    return value.visibleText;
  };
  const destination = (host: string | undefined) => () => Promise.resolve(host);

  it("puts the real value into the page it was read from", async () => {
    const { browser } = setup();
    const standIn = await standInFor(browser, "crm.example.com");
    expect(standIn).toMatch(PERSON);

    const typed = await browser.input(
      "type",
      { locator: "aria-ref=t3-1-e2", text: `Dear ${standIn},` },
      { mode: "masked", destination: destination("app.crm.example.com") },
    );
    expect(typed).toEqual({
      kind: "ok",
      input: { locator: "aria-ref=t3-1-e2", text: "Dear Emma Lopez," },
      restored: 1,
    });

    const selected = await browser.input(
      "select",
      { locator: "aria-ref=t3-1-e3", values: [standIn] },
      { mode: "masked", destination: destination("crm.example.com") },
    );
    expect(selected).toMatchObject({ kind: "ok", input: { values: ["Emma Lopez"] } });
  });

  it("puts a value from anywhere into a page on the person's own computer or network", async () => {
    const { browser } = setup();
    const standIn = await standInFor(browser, "crm.example.com");
    for (const host of ["localhost", "127.0.0.1", "192.168.1.20", "crm.internal", "intranet"]) {
      const typed = await browser.input(
        "type",
        { text: standIn },
        { mode: "masked", destination: destination(host) },
      );
      expect(typed).toMatchObject({ kind: "ok", input: { text: "Emma Lopez" } });
    }
    const opened = await browser.input(
      "navigate",
      { url: `http://localhost:7780/customers?name=${standIn}` },
      { mode: "masked", destination: destination(undefined) },
    );
    expect(opened).toMatchObject({
      kind: "ok",
      input: { url: "http://localhost:7780/customers?name=Emma Lopez" },
    });
  });

  it("does not send a value to a site that never showed it", async () => {
    const { browser } = setup();
    const standIn = await standInFor(browser, "crm.example.com");
    const searched = await browser.input(
      "type",
      { text: standIn },
      { mode: "masked", destination: destination("www.search.example") },
    );
    expect(searched.kind).toBe("refused");
    expect(JSON.stringify(searched)).not.toContain("Emma");

    const opened = await browser.input(
      "navigate",
      { url: `https://www.search.example/?q=${standIn}` },
      { mode: "masked", destination: destination(undefined) },
    );
    expect(opened.kind).toBe("refused");

    const targeted = await browser.input(
      "navigate",
      { target: { kind: "url", url: `https://www.search.example/?q=${standIn}` } },
      { mode: "masked", destination: destination(undefined) },
    );
    expect(targeted.kind).toBe("refused");
    const devServer = await browser.input(
      "navigate",
      { target: { kind: "environment-port", port: 3000, path: `/people?name=${standIn}` } },
      { mode: "masked", destination: destination(undefined) },
    );
    expect(devServer).toMatchObject({
      kind: "ok",
      input: { target: { path: "/people?name=Emma Lopez" } },
    });

    const scripted = await browser.input(
      "evaluate",
      { expression: `fetch("/log?who=${standIn}")` },
      { mode: "masked", destination: destination("www.search.example") },
    );
    expect(scripted.kind).toBe("refused");
  });

  it("restores a stand-in that only finds something in the page, on any site", async () => {
    const { browser } = setup();
    const standIn = await standInFor(browser, "crm.example.com");
    const waited = await browser.input(
      "waitFor",
      { text: standIn },
      { mode: "masked", destination: destination("www.search.example") },
    );
    expect(waited).toMatchObject({ kind: "ok", input: { text: "Emma Lopez" } });
    const clicked = await browser.input(
      "click",
      { locator: `text=${standIn}` },
      { mode: "masked", destination: destination("www.search.example") },
    );
    expect(clicked).toMatchObject({ kind: "ok", input: { locator: "text=Emma Lopez" } });
  });

  it("restores nothing in a redacted chat and says why", async () => {
    const { browser } = setup();
    const standIn = await standInFor(browser, "localhost");
    for (const text of ["[REDACTED]", standIn]) {
      const typed = await browser.input(
        "type",
        { locator: "aria-ref=t3-1-e2", text },
        { mode: "redacted", destination: destination("localhost") },
      );
      expect(typed).toEqual({ kind: "refused", message: BROWSER_NOTES.redactedInput });
    }
    // Acting on an element by its ref needs no value, and goes through untouched.
    const clicked = await browser.input(
      "click",
      { locator: "aria-ref=t3-1-e5" },
      { mode: "redacted", destination: destination("localhost") },
    );
    expect(clicked).toEqual({ kind: "ok", input: { locator: "aria-ref=t3-1-e5" }, restored: 0 });
    const typed = await browser.input(
      "type",
      { locator: "aria-ref=t3-1-e5", text: "Out of stock" },
      { mode: "redacted", destination: destination("localhost") },
    );
    expect(typed).toMatchObject({ kind: "ok", input: { text: "Out of stock" } });
  });
});

describe("own addresses", () => {
  it.each([
    ["localhost", true],
    ["app.localhost", true],
    ["127.0.0.1", true],
    ["10.1.2.3", true],
    ["172.20.0.5", true],
    ["192.168.0.9", true],
    ["100.101.102.103", true],
    ["[::1]", true],
    ["fd12:3456::1", true],
    ["nas", true],
    ["crm.internal", true],
    ["mac.tail1234.ts.net", true],
    ["172.32.0.5", false],
    ["8.8.8.8", false],
    ["example.com", false],
    ["localhost.example.com", false],
    ["2001:db8::1", false],
  ])("%s", (host, own) => {
    expect(isOwnAddress(host)).toBe(own);
  });
});

describe("browser screenshots", () => {
  it("withholds the pixels when nothing can say where the words are", async () => {
    const { browser } = setup();
    const outcome = await browser.image(Buffer.from("not looked at"), "masked");
    expect(outcome.kind).toBe("withheld");
  });

  it("covers each value with the image redactor", async () => {
    const { pseudonymizer } = setup();
    const words = [
      { text: "Emma", x: 40, y: 40, width: 80, height: 24 },
      { text: "Lopez", x: 130, y: 40, width: 90, height: 24 },
      { text: "Save", x: 40, y: 120, width: 70, height: 24 },
    ];
    const page = paintPage(400, 200, words);
    const reader = plantedReader(400, words);
    const redactor = makeImageRedactor({ pseudonymizer, reader });
    const browser = makeBrowserDeidentifier({ pseudonymizer, redactor: () => redactor });

    const outcome = await browser.image(await pngOf(page), "redacted");
    expect(outcome.kind).toBe("redacted");
    if (outcome.kind !== "redacted") return;
    // The reader reads what is still visible: the name is gone from the picture that is sent.
    const after = await reader.readLayout(outcome.png, "image/png");
    expect(after.text).toContain("Save");
    expect(after.text).not.toMatch(/Emma|Lopez/);
  });
});
