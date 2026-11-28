import type { PrivacyRedaction } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/** One line saying what a record holds. Labels and descriptions above resolve the same way. */
export const describeRedaction = (
  record: PrivacyRedaction,
  resolve: MessageResolver = m,
): string => {
  const image = record.kind === "image";
  if (record.outcome === "redacted") {
    const count = record.valueBoxes + record.unreadableBoxes;
    return image
      ? resolve(
          msg(
            "{count, plural, one {Image sent redacted, {count} box} other {Image sent redacted, {count} boxes}}",
            { count },
          ),
        )
      : resolve(
          msg(
            "{count, plural, one {Document sent redacted, {count} box} other {Document sent redacted, {count} boxes}}",
            { count },
          ),
        );
  }
  if (record.outcome === "text") {
    return resolve(image ? msg("Image sent as masked text") : msg("Document sent as masked text"));
  }
  return resolve(image ? msg("Image withheld") : msg("Document withheld"));
};
