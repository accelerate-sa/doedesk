import type { PrivacyRedaction } from "@t3tools/contracts";
import { msg, plural, part } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/** One line saying what a record holds. */
export const describeRedaction = (
  record: PrivacyRedaction,
  resolve: MessageResolver = m,
): string => {
  const image = record.kind === "image";
  if (record.outcome === "redacted") {
    const count = record.valueBoxes + record.unreadableBoxes;
    return image
      ? resolve(
          msg`${plural({ count }, { one: part`Image sent redacted, ${{ count }} box`, other: part`Image sent redacted, ${{ count }} boxes` })}`,
        )
      : resolve(
          msg`${plural({ count }, { one: part`Document sent redacted, ${{ count }} box`, other: part`Document sent redacted, ${{ count }} boxes` })}`,
        );
  }
  if (record.outcome === "text") {
    return resolve(image ? msg("Image sent as masked text") : msg("Document sent as masked text"));
  }
  return resolve(image ? msg("Image withheld") : msg("Document withheld"));
};
