import { describe, expect, it } from "vite-plus/test";

import {
  kindOfPlaceholder,
  makePlaceholder,
  partialPlaceholderStart,
  placeholderPattern,
} from "./placeholders.ts";
import { PieceUnmasker } from "./responseUnmasking.ts";
import { Vault } from "./vault.ts";

describe("the shape of a stand-in", () => {
  it("means itself as a pattern, in a shell and as a file name", () => {
    for (let seed = 0; seed < 64; seed += 1) {
      const token = makePlaceholder(
        "PERSON",
        Uint8Array.from({ length: 8 }, (_, at) => seed + at),
      );
      // Nothing a regular expression, a shell or a file system reads as anything but itself.
      expect(token).toMatch(/^[A-Z0-9_]+$/);
      expect(new RegExp(token).exec(`x ${token} y`)?.[0]).toBe(token);
      expect(kindOfPlaceholder(token)).toBe("PERSON");
    }
  });

  it("is found with nothing around it, and the shape written before is still read", () => {
    const text = "report_DOE_PERSON_R43U2_AlDOE_ID_K2M4P.txt and [PERSON_FBJD2], not DATE_RANGE";
    expect(text.match(placeholderPattern())).toEqual([
      "DOE_PERSON_R43U2",
      "DOE_ID_K2M4P",
      "[PERSON_FBJD2]",
    ]);
    expect(kindOfPlaceholder("[IBAN_FBJD2]")).toBe("IBAN");
  });

  it("restores a stand-in of either shape wherever a stream splits it", () => {
    const vault = new Vault();
    const token = vault.tokenFor("PERSON", "Marta Kowalczyk");
    // A code that ends in the letter a stand-in starts with must not be held back for ever.
    const ending = "DOE_PERSON_ABCDD";
    expect(partialPlaceholderStart(`Dear ${ending}`)).toBe(-1);
    expect(partialPlaceholderStart("Dear DOE_PERS")).toBe(5);
    expect(partialPlaceholderStart("Dear [PERSON_AB")).toBe(5);
    expect(partialPlaceholderStart("the DOE")).toBe(4);
    expect(partialPlaceholderStart("the DOEs")).toBe(-1);
    for (let cut = 1; cut < token.length; cut += 1) {
      const stream = new PieceUnmasker(vault, false, false, undefined);
      const shown =
        stream.push(`Dear ${token.slice(0, cut)}`) +
        stream.push(`${token.slice(cut)},`) +
        stream.flush();
      expect(shown, String(cut)).toBe("Dear Marta Kowalczyk,");
    }
  });
});
