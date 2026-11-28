import { describe, expect, it } from "vite-plus/test";

import {
  kindOfPlaceholder,
  makePlaceholder,
  partialPlaceholderStart,
  placeholderPattern,
} from "./placeholders.ts";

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

  it("is found with nothing around it, and the bracketed shape of old is not one", () => {
    const text = "report_DOE_PERSON_R43U2_AlDOE_ID_K2M4P.txt and [PERSON_FBJD2], not DATE_RANGE";
    expect(text.match(placeholderPattern())).toEqual(["DOE_PERSON_R43U2", "DOE_ID_K2M4P"]);
    expect(kindOfPlaceholder("DOE_IBAN_FBJD2")).toBe("IBAN");
  });

  it("finds where a stream may have split a stand-in", () => {
    // A code that ends in the letter a stand-in starts with must not be held back for ever.
    expect(partialPlaceholderStart("Dear DOE_PERSON_ABCDD")).toBe(-1);
    expect(partialPlaceholderStart("Dear DOE_PERS")).toBe(5);
    expect(partialPlaceholderStart("Dear [PERSON_AB")).toBe(-1);
    expect(partialPlaceholderStart("the DOE")).toBe(4);
    expect(partialPlaceholderStart("the DOEs")).toBe(-1);
  });
});
