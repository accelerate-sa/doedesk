import { describe, expect, it } from "vite-plus/test";

import { makeValueMatcher, valueKey, writtenAfter } from "./valueMatch.ts";
import { Vault } from "./vault.ts";

// Every name here is made up.
const found = (
  values: ReadonlyArray<string | { surface: string; anyCase: boolean }>,
  text: string,
  exact = false,
): ReadonlyArray<string> =>
  (
    makeValueMatcher(
      values.map((value, index) =>
        typeof value === "string"
          ? { surface: value, id: String(index) }
          : { ...value, id: String(index) },
      ),
    )?.find(text, exact) ?? []
  ).map((match) => text.slice(match.start, match.end));

describe("finding a value in the spellings a reader takes for it", () => {
  it("finds an Arabic name behind attached words, and after ل without its ا", () => {
    const text = "دفعت الشركة للمنصوري والمنصوري وبالمنصوري ثم المنصوري، لا المنصورية.";
    expect(found(["المنصوري"], text)).toEqual(["لمنصوري", "المنصوري", "المنصوري", "المنصوري"]);
  });

  it("finds it written with its marks or without, and with any form of its alef", () => {
    expect(found(["المدعية"], "حضرت المدّعيةُ أمس")).toEqual(["المدّعيةُ"]);
    expect(found(["أحمد الحربي"], "راتب احمد الحربي وإحمد الحربي")).toEqual([
      "احمد الحربي",
      "إحمد الحربي",
    ]);
  });

  it("takes ى for ي and ه for ة only where the value is too long to be an ordinary word", () => {
    expect(found(["علي"], "الخطاب على الطاولة عند علي")).toEqual(["علي"]);
    expect(found(["مصطفى"], "وقّع مصطفي")).toEqual(["مصطفي"]);
    expect(found(["فاطمة الزهراني"], "راجعت فاطمه الزهراني الملف")).toEqual(["فاطمه الزهراني"]);
  });

  it("finds a name in capitals, and not an ordinary word that is a name in lower case", () => {
    expect(found(["Dunecrest"], "DUNECREST and Dunecrest, not dunecrest")).toEqual([
      "DUNECREST",
      "Dunecrest",
    ]);
    expect(found(["Will"], "They will sign. Will signed.")).toEqual(["Will"]);
    expect(found(["Layla Al-Mansour"], "LAYLA AL-MANSOUR, layla al-mansour")).toEqual([
      "LAYLA AL-MANSOUR",
      "layla al-mansour",
    ]);
  });

  it("finds a value the person asked for in any case", () => {
    expect(found([{ surface: "Sidr", anyCase: true }], "project sidr, Project SIDR")).toEqual([
      "sidr",
      "SIDR",
    ]);
  });

  it("leaves a name in capitals inside an identifier, and a word that only holds the value", () => {
    expect(found(["Sara"], "SARA_LIMIT and Sara_Limit and Sarah")).toEqual(["Sara"]);
  });

  it("finds a possessive, and a value whose words are several spaces apart", () => {
    expect(found(["Al-Mansour"], "Al-Mansour's claim")).toEqual(["Al-Mansour"]);
    expect(found(["Layla Al-Mansour"], "Layla   Al-Mansour\nLayla\nAl-Mansour")).toEqual([
      "Layla   Al-Mansour",
    ]);
  });

  it("finds only the given spelling where the text is not prose", () => {
    expect(found(["SAR 4500"], "sar 4500 and SAR 4500", true)).toEqual(["SAR 4500"]);
  });

  it("keeps the longest value where one holds another, and none shorter than three letters", () => {
    expect(found(["Layla", "Layla Al-Mansour", "Al"], "Layla Al-Mansour met Layla at Al")).toEqual([
      "Layla Al-Mansour",
      "Layla",
    ]);
  });

  it("gives one key to the spellings it takes for one value", () => {
    expect(valueKey("DUNECREST  Logistics")).toBe(valueKey("Dunecrest Logistics"));
    expect(valueKey("المدّعية")).toBe(valueKey("المدعيه"));
    expect(valueKey("Layla")).not.toBe(valueKey("Leila"));
  });

  it("writes a value after an attached ل without its ا", () => {
    expect(writtenAfter("المنصوري", "دفعت ل")).toBe("لمنصوري");
    expect(writtenAfter("المنصوري", "دفعت ول")).toBe("لمنصوري");
    expect(writtenAfter("المنصوري", "دفعت إلى ")).toBe("المنصوري");
    expect(writtenAfter("منصور", "دفعت ل")).toBe("منصور");
  });
});

describe("the vault's known values", () => {
  it("masks a value after ل and gives it back as it was written", () => {
    const vault = new Vault();
    const token = vault.tokenFor("PERSON", "المنصوري");
    const written = "حُوّل المبلغ للمنصوري ثم إلى المنصوري.";
    const masked = vault.maskKnown(written);
    expect(masked).toBe(`حُوّل المبلغ ل${token} ثم إلى ${token}.`);
    expect(vault.unmask(masked)).toBe(written);
  });

  it("hides a pinned value in any case, in every text from then on", () => {
    const vault = new Vault();
    expect(vault.rulesRevision).toBe(0);
    const token = vault.pin("OTHER", "Project Sidr");
    expect(vault.isPinned("project sidr")).toBe(true);
    expect(vault.rulesRevision).toBe(1);
    expect(vault.maskKnown("About PROJECT SIDR and project sidr.")).toBe(
      `About ${token} and ${token}.`,
    );
    expect(vault.unpin(token)).toBe(true);
    expect(vault.isPinned("Project Sidr")).toBe(false);
    expect(vault.maskKnown("About Project Sidr.")).toBe(`About ${token}.`);
  });

  it("stops masking a word that was never masked, and masks it again when it is pinned", () => {
    const vault = new Vault();
    const released = vault.releaseValue("LOCATION", "Riyadh");
    expect(released?.releasedAt).toBeDefined();
    expect(vault.isReleased("RIYADH")).toBe(true);
    expect(vault.releaseValue("LOCATION", "riyadh")).toBeUndefined();
    expect(vault.maskKnown("In Riyadh.")).toBe("In Riyadh.");
    expect(vault.findReleased("In RIYADH and Riyadh.").map((span) => span.start)).toEqual([3, 14]);
    const token = vault.pin("LOCATION", "Riyadh");
    expect(token).toBe(released?.token);
    expect(vault.isReleased("Riyadh")).toBe(false);
    expect(vault.maskKnown("In Riyadh.")).toBe(`In ${token}.`);
  });

  it("never releases a value of a sealed document by its spelling", () => {
    const vault = new Vault();
    vault.sealedTokenFor("PERSON", "Noura Alqahtani", true);
    expect(vault.releaseValue("PERSON", "Noura Alqahtani")).toBeUndefined();
    expect(vault.isReleased("Noura Alqahtani")).toBe(false);
  });

  it("leaves the words a caller names as written, known or not", () => {
    const vault = new Vault();
    const token = vault.tokenFor("LOCATION", "Jeddah");
    expect(vault.maskKnown("Jeddah port", false, new Set(["jeddah"]))).toBe("Jeddah port");
    expect(vault.maskKnown("Jeddah port")).toBe(`${token} port`);
  });
});
