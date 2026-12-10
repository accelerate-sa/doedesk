import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  type FoundCategory,
  foundCategoryLabel,
  foundCategorySummaries,
  foundGroupCategory,
  type FoundValueGroup,
  foundValueGroups,
  foundValueLabel,
  hiddenValueCount,
  isPrecautionaryCategory,
  reviewedOfSentence,
  reviewStopRows,
  reviewStopWaiting,
} from "@t3tools/client-runtime/state/chat-copy";
import type {
  DeidentifyAction,
  DeidentifyFileRef,
  DeidentifyLayer,
  DeidentifyWorkspaceFile,
} from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages, plural, part } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import {
  heldForReview,
  type NeverHideScope,
  type ReviewStopRequest,
  settleReviewStop,
  useReviewStopComputer,
} from "../../state/review-stop";
import { neverHideRefusalSentence } from "../privacy/privacy.logic";

type StopTarget = { readonly requestId: string };

/** `plain`: named only: a file that cannot be opened here, checked on the computer when sent. */
type RowStatus = "checking" | "ready" | "stale" | "reviewed" | "plain";

interface WaitingFile {
  readonly id: string;
  readonly name: string;
  readonly ref: DeidentifyFileRef;
}

interface AttachmentFound {
  readonly status: RowStatus;
  readonly count: number;
}

/** More values than a phone lists one by one. Such a file is reviewed on the computer. */
const MAX_LISTED_VALUES = 150;

const WORKSPACE_ID = "workspace:";

const isUnread = (group: FoundValueGroup) => isPrecautionaryCategory(foundGroupCategory(group));

const fileStatus = (file: DeidentifyWorkspaceFile | undefined, counted: boolean): RowStatus => {
  if (file === undefined || file.status === "skipped" || file.status === "notScanned") {
    return counted ? "plain" : "checking";
  }
  if (file.status === "reviewed") return "reviewed";
  return file.status === "stale" ? "stale" : "ready";
};

function StopRow(props: {
  readonly name: string;
  readonly folder: boolean;
  readonly note: string | null;
  readonly status: RowStatus | null;
  readonly count: number;
}) {
  const gt = useGT();
  return (
    <View className="flex-row items-center gap-3 border-b border-border py-3">
      <SymbolView
        name={props.folder ? "folder" : "doc.text"}
        size={15}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
      <View className="min-w-0 flex-1">
        <Text selectable className="text-sm text-foreground">
          {props.name}
        </Text>
        {props.note === null ? null : (
          <Text className="text-xs text-foreground-muted">{props.note}</Text>
        )}
      </View>
      {props.status === "checking" ? <AppActivityIndicator /> : null}
      {props.status === "reviewed" ? (
        <SymbolView name="checkmark" size={14} tintColorClassName="accent-success" />
      ) : null}
      {props.count > 0 && props.status !== "reviewed" && props.status !== "checking" ? (
        <Text className="text-xs text-foreground-muted">
          {gt`${plural({ count: props.count }, { one: part`${{ count: props.count }} found`, other: part`${{ count: props.count }} found` })}`}
        </Text>
      ) : null}
    </View>
  );
}

/** One value and every place it stands at in the file: one choice decides them all. */
function ValueRow(props: {
  readonly group: FoundValueGroup;
  readonly busy: boolean;
  readonly onChoose: (action: DeidentifyAction) => void;
  /** Stops hiding this value's words from now on. */
  readonly onNeverHide: (scope: NeverHideScope, words: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { group } = props;
  const [item] = group.items;
  if (item === undefined) return null;
  const label = foundValueLabel(item, m);
  const places = group.items.length;
  return (
    <View className="gap-2 border-b border-border py-3">
      <View>
        {/* The value itself, as it stands in the person's file. It is shown on their devices only. */}
        <Text selectable className="text-sm text-foreground">
          {group.words ?? label}
        </Text>
        {group.words === undefined && places === 1 ? null : (
          <Text className="text-xs text-foreground-muted">
            {places === 1
              ? label
              : gt`${{ label }} · ${plural({ count: places }, { one: part`${{ count: places }} place`, other: part`${{ count: places }} places` })}`}
          </Text>
        )}
        {group.rule === "keep" ? (
          <Text className="text-xs text-foreground-muted">
            {gt`Sent as written: on your list of what is never hidden.`}
          </Text>
        ) : null}
      </View>
      <View pointerEvents={props.busy ? "none" : "auto"}>
        <SegmentedControl
          size="compact"
          role="button"
          // Nothing is chosen where the places of one value are not treated alike.
          selected={group.action ?? undefined}
          onSelect={props.onChoose}
          options={[
            {
              value: "mask",
              label: gt({ context: "verb, replaces a value with a stand-in" })`Mask`,
            },
            {
              value: "redact",
              label: gt({ context: "verb, removes a value for good" })`Redact`,
            },
            { value: "keep", label: gt({ context: "verb, leaves a value as it is" })`Keep` },
          ]}
        />
      </View>
      {group.words === undefined || group.rule === "keep" ? null : (
        <View className="flex-row flex-wrap gap-x-2">
          <Button
            size="compact"
            tone="text"
            disabled={props.busy}
            label={gt`Never hide in this folder`}
            onPress={() => props.onNeverHide("folder", group.words ?? "")}
          />
          <Button
            size="compact"
            tone="text"
            disabled={props.busy}
            label={gt`Never hide everywhere`}
            onPress={() => props.onNeverHide("everywhere", group.words ?? "")}
          />
        </View>
      )}
    </View>
  );
}

/**
 * The stop before a message from the phone gives the AI files it has not been given before:
 * what will be given, and a way to go through what was found in each file. The phone shows the
 * found values by name, not the document; the whole file is reviewed on the computer.
 */
export function ThreadReviewStopSheet({ route }: StaticScreenProps<StopTarget>) {
  const navigation = useNavigation();
  const { requestId } = route.params;
  const [request] = useState(() => heldForReview(requestId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a sheet the person swipes away lets the held message go
  useEffect(
    () => navigation.addListener("beforeRemove", () => settleReviewStop(requestId, false)),
    [navigation, requestId],
  );
  if (request === null) return <GoneStop onClose={() => navigation.goBack()} />;
  return (
    <HeldStop
      request={request}
      onCancel={() => navigation.goBack()}
      onSend={() => {
        settleReviewStop(requestId, true);
        navigation.goBack();
      }}
    />
  );
}

/** The app was restarted with the sheet open: the message it held is in the message box again. */
function GoneStop(props: { readonly onClose: () => void }) {
  const gt = useGT();
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Review before sending`} onClose={props.onClose} />
      <ScreenContent>
        <Text className="px-5 pt-6 text-sm text-foreground-muted">
          {gt`This message was not sent. Send it again from the chat.`}
        </Text>
      </ScreenContent>
    </View>
  );
}

function HeldStop(props: {
  readonly request: ReviewStopRequest;
  readonly onCancel: () => void;
  readonly onSend: () => void;
}) {
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const { request } = props;
  const computer = useReviewStopComputer(request.environmentId, request.projectId);
  const [files, setFiles] = useState(request.files);
  const [counted, setCounted] = useState(false);
  const [attached, setAttached] = useState<Readonly<Record<string, AttachmentFound>>>({});
  const [reviewing, setReviewing] = useState<{
    readonly queue: ReadonlyArray<WaitingFile>;
    readonly index: number;
  } | null>(null);
  const [layer, setLayer] = useState<DeidentifyLayer | "loading" | "failed">("loading");
  const [activeCategory, setActiveCategory] = useState<FoundCategory | null>(null);
  /** Null until the person opens or closes what could not be read. */
  const [unreadExpanded, setUnreadExpanded] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [listProblem, setListProblem] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the computer to check the files this message gives, once, when the sheet opens
  useEffect(() => {
    let live = true;
    const unchecked = reviewStopRows(request.items, request.files).single.filter((path) => {
      const status = request.files.find((file) => file.path === path)?.status;
      return status === "notScanned" || status === "stale";
    });
    void (async () => {
      const next = unchecked.length === 0 ? null : await computer.scan(unchecked);
      if (!live) return;
      if (next !== null) setFiles(next);
      setCounted(true);
    })();
    for (const attachment of request.attachments) {
      const { ref } = attachment;
      if (ref === null) continue;
      void computer.found(ref).then((found) => {
        if (!live) return;
        setAttached((current) => ({
          ...current,
          [attachment.id]:
            found === null
              ? { status: "plain", count: 0 }
              : {
                  status:
                    found.reviewState === "reviewed"
                      ? "reviewed"
                      : found.reviewState === "stale"
                        ? "stale"
                        : "ready",
                  count: hiddenValueCount(found.items),
                },
        }));
      });
    }
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The held message is fixed for the life of the sheet, and its files are checked once.
  }, []);

  const rows = reviewStopRows(request.items, files);
  const attachmentRows = request.attachments.map((attachment) => {
    const found: AttachmentFound =
      attachment.ref === null
        ? { status: "plain", count: 0 }
        : (attached[attachment.id] ?? { status: "checking", count: 0 });
    return { attachment, ...found };
  });
  const fileRows = rows.single.map((path) => {
    const file = files.find((entry) => entry.path === path);
    return { path, status: fileStatus(file, counted), count: file?.itemCount ?? 0 };
  });
  const waiting: ReadonlyArray<WaitingFile> = [
    ...attachmentRows.flatMap(({ attachment, status }) =>
      attachment.ref !== null && (status === "ready" || status === "stale")
        ? [{ id: attachment.id, name: attachment.name, ref: attachment.ref }]
        : [],
    ),
    ...reviewStopWaiting(request.items, files).map((path) => ({
      id: `${WORKSPACE_ID}${path}`,
      name: fileBasename(path),
      ref: { kind: "workspace", projectId: request.projectId, path } satisfies DeidentifyFileRef,
    })),
  ];
  const checking =
    attachmentRows.some((row) => row.status === "checking") ||
    fileRows.some((row) => row.status === "checking");
  const allReviewed =
    attachmentRows.every((row) => row.status === "reviewed") &&
    fileRows.every((row) => row.status === "reviewed") &&
    rows.folders.every((folder) => folder.files !== null && folder.reviewed === folder.files);

  const open = (queue: ReadonlyArray<WaitingFile>, index: number) => {
    const file = queue[index];
    if (file === undefined) {
      setReviewing(null);
      return;
    }
    setReviewing({ queue, index });
    setLayer("loading");
    setActiveCategory(null);
    setUnreadExpanded(null);
    void computer.found(file.ref).then(async (found) => {
      // A chat sends everything one way, so a file reviewed for it starts that way too. What
      // the person chose for single values stays.
      const agrees =
        found === null || found.defaultMode === request.mode
          ? found
          : await computer.update(file.ref, [{ type: "setDefaultMode", mode: request.mode }]);
      setLayer(agrees ?? found ?? "failed");
    });
  };

  const current = reviewing?.queue[reviewing.index];

  const choose = async (group: FoundValueGroup, action: DeidentifyAction) => {
    const [item] = group.items;
    if (current === undefined || item === undefined || action === group.action) return;
    setBusy(true);
    // A value written at several places is decided at all of them.
    const next = await computer.update(current.ref, [
      group.value !== undefined && group.items.length > 1
        ? { type: "setValueAction", value: group.value, action }
        : { type: "setItemAction", id: item.id, action },
    ]);
    setBusy(false);
    if (next !== null) setLayer(next);
  };

  const chooseAll = async (groups: ReadonlyArray<FoundValueGroup>, action: DeidentifyAction) => {
    if (current === undefined) return;
    const changes = groups
      .flatMap((group) => group.items)
      .filter((item) => item.action !== action)
      .map((item) => ({ type: "setItemAction" as const, id: item.id, action }));
    if (changes.length === 0) return;
    setBusy(true);
    const next = await computer.update(current.ref, changes);
    setBusy(false);
    if (next !== null) setLayer(next);
  };

  const neverHide = (scope: NeverHideScope, words: string) => {
    if (current === undefined) return;
    const file = current;
    Dialog.confirm({
      title: gt`Never hide “${{ value: words }}”?`,
      message:
        scope === "folder"
          ? gt`From now on these words are sent to your AI company as written, in this folder's files and in the messages of its chats.`
          : gt`From the next message on, these words reach your AI company as written, in every chat on this computer.`,
      confirmText: gt`Never hide`,
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        setListProblem(null);
        void computer.neverHide(scope, words).then(async (refusal) => {
          // The file is read again: its places for these words are now sent as written.
          const next = refusal === null ? await computer.found(file.ref) : null;
          setBusy(false);
          if (refusal !== null) setListProblem(neverHideRefusalSentence(refusal, m));
          else if (next !== null) setLayer(next);
        });
      },
    });
  };

  const alwaysHide = async () => {
    const words = phrase.trim();
    if (current === undefined || words.length === 0) return;
    setBusy(true);
    setListProblem(null);
    const next = await computer.update(current.ref, [
      { type: "hideValue", phrase: words, action: request.mode },
    ]);
    setBusy(false);
    if (next === null) {
      setListProblem(gt`These words could not be hidden. Check them and try again.`);
      return;
    }
    setPhrase("");
    setLayer(next);
  };

  const markReviewed = async () => {
    if (current === undefined || reviewing === null) return;
    setBusy(true);
    const next = await computer.update(current.ref, [
      { type: "setReviewState", state: "reviewed" },
    ]);
    setBusy(false);
    if (next === null) {
      setLayer("failed");
      return;
    }
    if (current.id.startsWith(WORKSPACE_ID)) {
      const path = current.id.slice(WORKSPACE_ID.length);
      setFiles((entries) =>
        entries.map((file) => (file.path === path ? { ...file, status: "reviewed" } : file)),
      );
    } else {
      setAttached((entries) => ({ ...entries, [current.id]: { status: "reviewed", count: 0 } }));
    }
    open(reviewing.queue, reviewing.index + 1);
  };

  const bottom = { paddingBottom: Math.max(insets.bottom, 16) + 8 };

  if (reviewing !== null && current !== undefined) {
    const items = foundValueGroups(typeof layer === "string" ? [] : layer.items);
    const tooMany = items.length > MAX_LISTED_VALUES;
    const summaries = foundCategorySummaries(items);
    // A category the file no longer holds falls back to everything.
    const category = summaries.some((summary) => summary.category === activeCategory)
      ? activeCategory
      : null;
    const filtered =
      category === null
        ? items.filter((group) => !isUnread(group))
        : items.filter((group) => foundGroupCategory(group) === category);
    const listed = filtered.slice(0, MAX_LISTED_VALUES);
    // Hidden as a precaution, not found: under everything they stand apart, below what was found.
    const unread = category === null ? items.filter(isUnread) : [];
    const unreadOpen = unreadExpanded ?? filtered.length === 0;
    const together = category === null ? [] : filtered.filter((group) => group.rule !== "keep");
    const [firstTogether] = together;
    const valueRow = (group: FoundValueGroup) => (
      <ValueRow
        key={group.key}
        group={group}
        busy={busy}
        onChoose={(action) => void choose(group, action)}
        onNeverHide={neverHide}
      />
    );
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader
          title={current.name}
          subtitle={
            reviewing.queue.length > 1
              ? gt`File ${{ position: reviewing.index + 1 }} of ${{ total: reviewing.queue.length }}`
              : undefined
          }
          onCancel={() => setReviewing(null)}
          accessibilityLabel={gt`Back to the files`}
        />
        <ScreenContent>
          <ScrollView
            nestedScrollEnabled
            className="flex-1"
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="px-5"
            contentContainerStyle={bottom}
          >
            {layer === "loading" ? (
              <Text className="pt-6 text-center text-sm text-foreground-muted">
                {gt`Checking this file…`}
              </Text>
            ) : layer === "failed" ? (
              <Text className="pt-6 text-sm leading-normal text-foreground-muted">
                {gt`This file could not be opened for review from here. It is checked automatically when the message is sent.`}
              </Text>
            ) : (
              <>
                {layer.unchecked ? (
                  <View className="mt-2 mb-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2">
                    <Text className="text-xs leading-normal text-warning-foreground">
                      {layer.family === "pdf"
                        ? gt`Some pages could not be read, so they are covered to protect your data.`
                        : gt`Some parts could not be checked, so they stay hidden until you decide.`}
                      {layer.uncheckedReason ? ` ${layer.uncheckedReason}` : ""}
                    </Text>
                  </View>
                ) : null}
                <Text className="pt-1 pb-2 text-sm leading-normal text-foreground-muted">
                  {items.length === 0
                    ? gt`No personal details were found in this file.`
                    : gt`These are the personal details found in this file, as they stand in it. Choose what your AI gets in place of each one.`}
                </Text>
                {summaries.length > 1 ||
                summaries.some((summary) => isPrecautionaryCategory(summary.category)) ? (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerClassName="gap-2 pb-1"
                  >
                    <Chip
                      label={gt({
                        context: "filter chip: every personal detail found in a file",
                      })`All ${{ count: items.length }}`}
                      selected={category === null}
                      onPress={() => setActiveCategory(null)}
                    />
                    {summaries.map((summary) => (
                      <Chip
                        key={summary.category}
                        label={`${foundCategoryLabel(summary.category, m)} ${summary.groups}`}
                        selected={summary.category === category}
                        onPress={() =>
                          setActiveCategory(summary.category === category ? null : summary.category)
                        }
                      />
                    ))}
                  </ScrollView>
                ) : null}
                {together.length > 1 ? (
                  <View
                    className="gap-2 border-b border-border py-3"
                    pointerEvents={busy ? "none" : "auto"}
                  >
                    <Text className="text-xs text-foreground-muted">
                      {gt`Choose for all ${{ count: together.length }} at once`}
                    </Text>
                    <SegmentedControl
                      size="compact"
                      role="button"
                      selected={
                        together.every((group) => group.action === firstTogether?.action)
                          ? (firstTogether?.action ?? undefined)
                          : undefined
                      }
                      onSelect={(action) => void chooseAll(together, action)}
                      options={[
                        {
                          value: "mask",
                          label: gt({ context: "verb, replaces a value with a stand-in" })`Mask`,
                        },
                        {
                          value: "redact",
                          label: gt({ context: "verb, removes a value for good" })`Redact`,
                        },
                        {
                          value: "keep",
                          label: gt({ context: "verb, leaves a value as it is" })`Keep`,
                        },
                      ]}
                    />
                  </View>
                ) : null}
                {listed.map(valueRow)}
                {unread.length === 0 ? null : (
                  <>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: unreadOpen }}
                      className="min-h-11 flex-row items-center justify-between border-b border-border py-3 active:opacity-70"
                      onPress={() => setUnreadExpanded(!unreadOpen)}
                    >
                      <Text className="font-t3-medium text-sm text-foreground">
                        {`${foundCategoryLabel("unreadable", m)} ${unread.length}`}
                      </Text>
                      <SymbolView
                        name={unreadOpen ? "chevron.up" : "chevron.down"}
                        size={14}
                        tintColorClassName="accent-chevron"
                        type="monochrome"
                      />
                    </Pressable>
                    {unreadOpen
                      ? unread.slice(0, MAX_LISTED_VALUES - listed.length).map(valueRow)
                      : null}
                  </>
                )}
                <View className="gap-2 pt-4">
                  <Text className="font-t3-medium text-sm text-foreground">
                    {gt`Always hide a word or phrase`}
                  </Text>
                  <Text className="text-xs leading-normal text-foreground-muted">
                    {gt`For something the check missed. It is hidden wherever it stands: in this file now, and in every file and message from now on.`}
                  </Text>
                  <TextInput
                    accessibilityLabel={gt`Words to always hide`}
                    placeholder={gt`A word or a few words`}
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={200}
                    value={phrase}
                    onChangeText={(value) => {
                      setPhrase(value);
                      setListProblem(null);
                    }}
                  />
                  <Button
                    size="compact"
                    disabled={busy || phrase.trim().length === 0}
                    label={gt`Always hide`}
                    onPress={() => void alwaysHide()}
                  />
                </View>
                {listProblem === null ? null : (
                  <Text
                    accessibilityLiveRegion="polite"
                    className="pt-2 text-sm text-danger-foreground"
                  >
                    {listProblem}
                  </Text>
                )}
                <Text className="pt-3 text-xs leading-normal text-foreground-muted">
                  {tooMany
                    ? gt`This file holds ${{ count: items.length }} personal details, more than a phone can list. Review it in DoeDesk on a computer.`
                    : gt`The phone lists what was found and does not show the file. To read the whole file and mark anything that was missed, review it in DoeDesk on a computer.`}
                </Text>
              </>
            )}
            <View className="gap-2 pt-4">
              {typeof layer === "string" || tooMany ? (
                <Button
                  fullWidth
                  tone="secondary"
                  disabled={layer === "loading"}
                  label={
                    reviewing.index + 1 < reviewing.queue.length
                      ? gt`Next file`
                      : gt`Back to the files`
                  }
                  onPress={() => open(reviewing.queue, reviewing.index + 1)}
                />
              ) : (
                <Button
                  fullWidth
                  tone="primary"
                  disabled={busy}
                  label={gt`Mark as reviewed`}
                  onPress={() => void markReviewed()}
                />
              )}
            </View>
          </ScrollView>
        </ScreenContent>
      </View>
    );
  }

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={allReviewed ? gt`Ready to send?` : gt`Review before sending`}
        onCancel={props.onCancel}
      />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="px-5"
          contentContainerStyle={bottom}
        >
          {attachmentRows.map(({ attachment, status, count }) => (
            <StopRow
              key={attachment.id}
              name={attachment.name}
              folder={false}
              note={null}
              status={status}
              count={count}
            />
          ))}
          {fileRows.map((row) => (
            <StopRow
              key={row.path}
              name={fileBasename(row.path)}
              folder={false}
              note={null}
              status={row.status}
              count={row.count}
            />
          ))}
          {rows.folders.map((folder) => (
            <StopRow
              key={folder.id}
              name={
                folder.kind === "wholeFolder"
                  ? gt`The whole folder`
                  : folder.kind === "files"
                    ? gt`${plural({ count: folder.files ?? 0 }, { one: part`${{ count: folder.files ?? 0 }} file`, other: part`${{ count: folder.files ?? 0 }} files` })}`
                    : fileBasename(folder.path ?? "")
              }
              folder
              note={
                folder.files === null || folder.reviewed === null
                  ? null
                  : reviewedOfSentence(folder.reviewed, folder.files, m)
              }
              status={null}
              count={0}
            />
          ))}
          {allReviewed ? null : (
            <Text className="pt-3 text-xs leading-normal text-foreground-muted">
              {request.kind === "strict"
                ? gt`This folder requires your review before anything in it is sent.`
                : gt`Files you have not opened are checked automatically.`}
            </Text>
          )}
          <View className="gap-2 pt-4">
            {allReviewed ? (
              <Button fullWidth tone="primary" label={gt`Send`} onPress={props.onSend} />
            ) : (
              <>
                {waiting.length === 0 ? null : (
                  <Button
                    fullWidth
                    tone="primary"
                    disabled={checking}
                    label={gt({
                      context: "verb, opens the files a message gives the AI, to go through them",
                    })`Review`}
                    onPress={() => open(waiting, 0)}
                  />
                )}
                {request.kind === "ask" ? (
                  <Button
                    fullWidth
                    tone={waiting.length === 0 ? "primary" : "secondary"}
                    label={gt`Send`}
                    onPress={props.onSend}
                  />
                ) : null}
              </>
            )}
          </View>
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
