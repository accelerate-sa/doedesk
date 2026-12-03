import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type {
  EnvironmentId,
  PrivacySealedProvenanceSpan,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { useSealedOutput } from "../../state/privacy";
import {
  highlightValueInQuote,
  sealedOutputMimeType,
  segmentOutputWithProvenance,
} from "./privacy.logic";
import { reviseSealedOutput } from "./SealedOutputCard";
import { shareTextFile } from "./shareTextFile";

type ViewerTarget = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly name: string;
  /** The chat whose message box Revise writes in. Absent when opened from Settings. */
  readonly threadId?: ThreadId;
};

function Fact(props: { readonly label: string; readonly value: string; readonly mono?: boolean }) {
  return (
    <View className="flex-row gap-3">
      <Text className="w-16 text-xs text-foreground-muted">{props.label}</Text>
      <Text
        selectable
        className={cn("min-w-0 flex-1 text-xs text-foreground", props.mono && "font-mono")}
      >
        {props.value}
      </Text>
    </View>
  );
}

/** Where one value of a finished file came from: its quote in a sealed file, or its program. */
function SpanDetails(props: { readonly span: PrivacySealedProvenanceSpan }) {
  const gt = useGT();
  const { span } = props;
  const quoted =
    span.quote === undefined ? null : (highlightValueInQuote(span.quote, span.written) ?? null);
  return (
    <View className="gap-2 rounded-2xl border border-border bg-card-alt p-3.5">
      <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
        {span.kind === "document" ? gt("From sealed file") : gt("Calculated locally")}
      </Text>
      <Text selectable className="font-t3-medium text-base text-foreground">
        {span.written}
      </Text>
      <Fact label={gt("File")} value={span.documentName} />
      {span.line === undefined ? null : <Fact label={gt("Line")} value={`${span.line}`} />}
      <Fact label={gt("Field")} value={span.reference ?? span.field} mono />
      {span.quote === undefined ? null : (
        <Text selectable className="border-s-2 border-border ps-2 text-sm text-foreground">
          {quoted === null ? (
            span.quote
          ) : (
            <>
              {quoted.before}
              <Text className="bg-success/12 font-t3-medium text-sm text-foreground">
                {quoted.match}
              </Text>
              {quoted.after}
            </>
          )}
        </Text>
      )}
      {span.program === undefined ? null : (
        <Text selectable className="rounded-xl bg-card p-2.5 font-mono text-xs text-foreground">
          {span.program}
        </Text>
      )}
      {(span.inputs ?? []).map((input) => (
        <View
          key={`${input.handle}|${input.field}|${input.written}`}
          className="gap-1 border-t border-border-subtle pt-2"
        >
          <Text selectable className="text-sm text-foreground">
            {input.written}
          </Text>
          <Text className="text-xs text-foreground-muted">
            {`${input.documentName} · \u2066${input.field}\u2069`}
          </Text>
          {input.quote === undefined ? null : (
            <Text selectable className="border-s-2 border-border ps-2 text-xs text-foreground">
              {input.quote}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}

/**
 * A finished file as the person reads it: its text with every sealed value marked, and for the
 * value they tap, the quote in the sealed file it was read from or the program that worked it
 * out. The text is read from the computer when the sheet opens and is gone when it closes.
 */
export function SealedOutputViewerSheet({ route }: StaticScreenProps<ViewerTarget>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const { environmentId, projectId, name, threadId } = route.params;
  const state = useSealedOutput(environmentId, projectId, name);
  const [selected, setSelected] = useState<number | null>(null);
  const [sharing, setSharing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => navigation.goBack();

  const output = state.kind === "shown" ? state.output : null;
  const segments =
    output === null ? [] : segmentOutputWithProvenance(output.text, output.provenance);
  const spans = segments.flatMap((segment) => (segment.kind === "span" ? [segment] : []));
  const current = selected === null ? null : (spans[selected] ?? null);
  const step = (by: number) => {
    if (spans.length === 0) return;
    setSelected(((selected ?? (by > 0 ? -1 : 0)) + by + spans.length) % spans.length);
  };

  const share = async () => {
    if (output === null) return;
    setSharing(true);
    setProblem(null);
    const shared = await shareTextFile(name, output.text, sealedOutputMimeType(name));
    setSharing(false);
    if (!shared) setProblem(gt("The file could not be shared from this device."));
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={name} subtitle={gt("Finished file")} onClose={close} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-3 px-5"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {output === null ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">
              {state.kind === "loading"
                ? gt("Loading…")
                : state.kind === "gone"
                  ? gt("This finished file is no longer stored.")
                  : gt("This finished file could not be read from the computer.")}
            </Text>
          ) : (
            <>
              <View className="flex-row flex-wrap items-center gap-2">
                <Button
                  size="compact"
                  tone="primary"
                  icon="square.and.arrow.up"
                  loading={sharing}
                  label={gt("Share", { $context: "verb, hands a file to the share sheet" })}
                  onPress={() => void share()}
                />
                {threadId === undefined || !output.hasTemplate ? null : (
                  <Button
                    size="compact"
                    label={gt("Revise", {
                      $context: "button, asks the AI to change a finished file",
                    })}
                    onPress={() => {
                      reviseSealedOutput(environmentId, threadId, gt("Revise {name}: ", { name }));
                      close();
                    }}
                  />
                )}
              </View>
              {problem === null ? null : (
                <Text accessibilityLiveRegion="polite" className="text-xs text-danger-foreground">
                  {problem}
                </Text>
              )}
              {spans.length === 0 ? null : (
                <View className="flex-row items-center gap-2">
                  <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
                    {selected === null
                      ? gt(
                          "{count, plural, one {{count} verified value} other {{count} verified values}}",
                          { count: spans.length },
                        )
                      : gt("{position} / {total}", {
                          position: selected + 1,
                          total: spans.length,
                        })}
                  </Text>
                  <Button
                    size="compact"
                    tone="text"
                    label={gt("Previous value")}
                    onPress={() => step(-1)}
                  />
                  <Button
                    size="compact"
                    tone="text"
                    label={gt("Next value")}
                    onPress={() => step(1)}
                  />
                </View>
              )}
              {current === null ? (
                spans.length === 0 ? null : (
                  <Text className="text-xs text-foreground-muted">
                    {gt("Select any highlighted value to check its source quote or calculation.")}
                  </Text>
                )
              ) : (
                <SpanDetails span={current.span} />
              )}
              <Text selectable className="text-sm leading-relaxed text-foreground">
                {segments.map((segment) =>
                  segment.kind === "text" ? (
                    segment.text
                  ) : (
                    <Text
                      key={`span-${segment.index}`}
                      accessibilityRole="button"
                      accessibilityLabel={gt("Where this value came from")}
                      className={cn(
                        "text-sm text-foreground underline",
                        segment.index === selected ? "bg-success/30" : "bg-success/12",
                      )}
                      onPress={() => setSelected(segment.index)}
                    >
                      {segment.text}
                    </Text>
                  ),
                )}
              </Text>
            </>
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
