import { useNavigation } from "@react-navigation/native";
import { turnPrivacyHeadline } from "@t3tools/client-runtime/state/thread-privacy";
import type { RunId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages, plural, part } from "gt-react-native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useThreadRunPrivacy } from "../../state/privacy";
import {
  sealedFilesAskedCount,
  turnBadgeText,
  turnHeadlineIsCalm,
  turnHeadlineText,
} from "./privacy.logic";
import { TURN_HEADLINE_SYMBOLS } from "./privacySymbols";

/**
 * A quiet badge under a turn's final answer: what was done for its privacy in a word or two,
 * and how many sealed files its agent asked about. The detail opens on a tap. Nothing is shown
 * for a turn without a record.
 */
export function TurnPrivacyLine(props: {
  readonly threadRef: ScopedThreadRef;
  readonly runId: RunId;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const record = useThreadRunPrivacy(props.threadRef).find(
    (turn) => turn.runId === props.runId,
  )?.privacy;
  if (record === undefined) return null;
  const headline = turnPrivacyHeadline(record);
  if (headline === null) return null;
  const calm = turnHeadlineIsCalm(headline);
  const asked = sealedFilesAskedCount(record);
  const sentence =
    asked === 0
      ? turnHeadlineText(headline, m)
      : `${turnHeadlineText(headline, m)} · ${gt`${plural({ count: asked }, { one: part`${{ count: asked }} sealed file asked`, other: part`${{ count: asked }} sealed files asked` })}`}`;
  const tint = calm ? "accent-icon-subtle" : "accent-warning-foreground";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={sentence}
      accessibilityHint={gt`Opens what was done for privacy in this turn`}
      hitSlop={8}
      onPress={() =>
        navigation.navigate("ThreadTurnPrivacy", {
          environmentId: props.threadRef.environmentId,
          threadId: props.threadRef.threadId,
          runId: props.runId,
        })
      }
      className="min-w-0 shrink flex-row items-center gap-1 rounded-md px-1 py-0.5 active:opacity-60"
    >
      <SymbolView name={TURN_HEADLINE_SYMBOLS[headline.kind]} size={12} tintColorClassName={tint} />
      <Text
        numberOfLines={1}
        className={
          calm
            ? "shrink font-t3-medium text-xs tabular-nums text-foreground-secondary"
            : "shrink font-t3-medium text-xs tabular-nums text-warning-foreground"
        }
      >
        {turnBadgeText(headline, m)}
      </Text>
      {asked === 0 ? null : (
        <>
          <SymbolView name="doc.text" size={12} tintColorClassName={tint} />
          <Text className="font-t3-medium text-xs tabular-nums text-foreground-secondary">
            {`${asked}`}
          </Text>
        </>
      )}
    </Pressable>
  );
}
