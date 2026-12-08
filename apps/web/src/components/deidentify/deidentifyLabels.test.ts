import { DEIDENTIFY_REDACTED_LABEL, type DeidentifyItem } from "@t3tools/contracts";
import { getCurrentMessages, initializeGT } from "gt-react/testing";
import { describe, expect, it } from "vite-plus/test";

import { m, type MessageResolver, setActiveLocale } from "~/i18n/messages";
import { DEFAULT_LOCALE } from "~/i18n/locales";
import arabic from "~/i18n/translations/ar.json";

import { redactedAsShown } from "~/privacy/redactedShown";

import { itemLabel, REDACTED_SHOWN } from "./deidentifyLabels";

initializeGT({ defaultLocale: DEFAULT_LOCALE, locale: "ar", translations: { ar: arabic } });
/** Says a message as the shipped Arabic catalog has it. */
const inArabic: MessageResolver = getCurrentMessages();

const code = (said: NonNullable<DeidentifyItem["code"]>, label: string): DeidentifyItem => ({
  id: "c1",
  source: "auto",
  action: "mask",
  kind: "OTHER",
  label,
  origin: "code",
  code: said,
  target: { type: "region", page: 0, polygon: [] },
});

describe("what a code is called in the list", () => {
  const phone = code(
    { symbology: "barcode", holds: "values", kinds: ["PHONE", "EMAIL"] },
    "Barcode: holds a phone number, an email address",
  );
  const card = code({ symbology: "qr", holds: "contact-card" }, "QR code: contact card");
  const link = code(
    { symbology: "qr", holds: "verification-link", host: "alah.li" },
    "QR code: verification link (alah.li)",
  );

  it("names what the code holds as the list names it, never by the server's word for a kind", () => {
    expect(itemLabel(phone, m)).toBe("Barcode: Phone number and Email address");
    expect(itemLabel(card, m)).toBe("QR code: contact card");
    expect(itemLabel(link, m)).toBe("QR code: verification link (alah.li)");
  });

  it("is said in Arabic when the app is", () => {
    setActiveLocale("ar");
    using _english = { [Symbol.dispose]: () => setActiveLocale("en") };
    expect(itemLabel(phone, inArabic)).toBe("باركود: رقم هاتف وبريد إلكتروني");
    expect(itemLabel(card, inArabic)).toBe("رمز QR: بطاقة جهة اتصال");
    expect(itemLabel(link, inArabic)).toBe("رمز QR: رابط تحقق (alah.li)");
  });

  it("says in Arabic what a person reads, and leaves what the copy holds as it is", () => {
    const iban: DeidentifyItem = {
      id: "v1",
      source: "auto",
      action: "redact",
      kind: "IBAN",
      label: "IBAN",
      target: { type: "region", page: 0, polygon: [] },
    };
    expect(itemLabel(iban, inArabic)).toBe("آيبان");
    expect(inArabic(REDACTED_SHOWN)).toBe("[مطموس]");
    expect(m(REDACTED_SHOWN)).toBe(DEIDENTIFY_REDACTED_LABEL);
  });

  it("shows the marker in a reply in Arabic, and in English as it was written", () => {
    const reply = "الآيبان [REDACTED] والجوال [REDACTED].";
    expect(redactedAsShown(reply, inArabic)).toBe("الآيبان [مطموس] والجوال [مطموس].");
    expect(redactedAsShown(reply, m)).toBe(reply);
  });

  it("falls back to the server's words for a code it was told nothing more about", () => {
    const old = { ...card, code: undefined };
    expect(itemLabel(old, inArabic)).toBe("QR code: contact card");
    expect(itemLabel(code({ symbology: "qr", holds: "new-word" }, "QR code: new"), m)).toBe(
      "QR code: new",
    );
  });
});
