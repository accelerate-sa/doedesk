import type { PrivacySealedDocument } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/** Why a sealed file cannot be asked about yet, in the person's language. */
export const unreadReason = (
  unread: NonNullable<PrivacySealedDocument["unread"]>,
  resolve: MessageResolver = m,
): string => {
  switch (unread.kind) {
    case "unsupported":
      return resolve(msg("DoeDesk cannot read this kind of file."));
    case "noText":
      return resolve(msg("No text was found in it."));
    case "tooLarge":
      return resolve(msg("It is too large to be read."));
    case "service":
      return resolve(msg("The reading service did not answer when it was sealed."));
  }
};
