import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  appliableChanges,
  type ChatFileRow,
  chatFileNote,
  chatFilesOf,
  copyRefusalSentence,
  givenPathsOf,
  type HeldAction,
  type HeldChange,
  HELD_KIND_LABELS,
  heldActionLabel,
  heldChangesOf,
  heldPreviewLines,
  type HeldPreviewLine,
  heldReasonSentence,
  isGivenPath,
  LEFT_OUT_REASONS,
  notMadeSentence,
  settledChangesOf,
  settledSentence,
  type WorkingCopyAttachedFile,
} from "@t3tools/client-runtime/state/chat-copy";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Alert, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import {
  useChatCopyStatus,
  useChatFilesUpdate,
  useHeldPreview,
  useSettleHeldChanges,
} from "../../state/chat-copy";
import { useEnvironmentServerConfig, useProject, useThreadShell } from "../../state/entities";
import { useComposerPathSearch } from "../../state/queries";
import { ChatModeSection } from "../privacy/ChatModeSection";
import { SealFromPhone } from "../privacy/SealFromPhone";
import { useChatMode } from "../privacy/useChatMode";

type PrivacyTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

const LINE_CLASS: Readonly<Record<HeldPreviewLine["kind"], string>> = {
  same: "text-foreground-muted",
  added: "bg-success/12 text-foreground",
  removed: "bg-danger/10 text-foreground line-through",
  gap: "text-foreground-muted",
};

const LINE_MARK: Readonly<Record<HeldPreviewLine["kind"], string>> = {
  same: " ",
  added: "+",
  removed: "−",
  gap: "⋯",
};

/**
 * What a waiting change does to the file's text, with the person's real values, asked of the
 * computer the chat runs on when the person opens it.
 */
function ChangePreview(props: { readonly threadRef: ScopedThreadRef; readonly id: string }) {
  const gt = useGT();
  const state = useHeldPreview(props.threadRef, props.id);
  if (state.kind === "loading") {
    return <Text className="text-xs text-foreground-muted">{gt("Loading…")}</Text>;
  }
  const lines = state.kind === "shown" ? heldPreviewLines(state.preview) : null;
  if (lines === null) {
    return (
      <Text className="text-xs text-foreground-muted">
        {state.kind === "failed"
          ? gt("This change could not be shown.")
          : gt("This change cannot be shown as text. Open the file to see it.")}
      </Text>
    );
  }
  return (
    <View className="gap-1">
      <View className="rounded-xl border border-border bg-card py-1.5">
        {lines.map((line, index) => (
          <View
            // oxlint-disable-next-line react/no-array-index-key -- the lines of one preview never reorder, and two may read alike
            key={index}
            className="flex-row gap-2 px-2.5"
          >
            <Text className="w-3 text-center font-mono text-xs text-foreground-muted">
              {LINE_MARK[line.kind]}
            </Text>
            <Text
              selectable
              className={cn("min-w-0 flex-1 font-mono text-xs", LINE_CLASS[line.kind])}
            >
              {line.text}
            </Text>
          </View>
        ))}
      </View>
      {state.kind === "shown" && state.preview.truncated ? (
        <Text className="text-xs text-foreground-muted">
          {gt("The file is long: only its beginning is shown.")}
        </Text>
      ) : null}
    </View>
  );
}

function HeldChangeCard(props: {
  readonly change: HeldChange;
  readonly threadRef: ScopedThreadRef;
  readonly busy: boolean;
  readonly canSettle: boolean;
  readonly onSettle: (action: HeldAction) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [shown, setShown] = useState(false);
  const { change } = props;
  const name = change.path === null ? null : fileBasename(change.path);
  const oldName =
    change.kind === "renamed" && change.from !== null ? fileBasename(change.from) : null;
  return (
    <View className="gap-2 rounded-2xl border border-border bg-card-alt p-3.5">
      <Text className="font-t3-bold text-2xs uppercase tracking-[1.1px] text-foreground-secondary">
        {m(HELD_KIND_LABELS[change.kind])}
      </Text>
      {name === null ? null : (
        <Text selectable className="font-t3-medium text-sm text-foreground">
          {oldName === null ? name : `${oldName} → ${name}`}
        </Text>
      )}
      <Text className="text-sm leading-normal text-foreground-muted">
        {heldReasonSentence(change, m)}
      </Text>
      {change.where === null ? null : (
        // The person's own words at the place the reason is about.
        <Text selectable className="border-s-2 border-border ps-2 text-sm text-foreground">
          {change.where}
        </Text>
      )}
      {change.kind === "link" ? null : (
        <Button
          size="compact"
          tone="text"
          label={shown ? gt("Hide the change") : gt("Show the change")}
          onPress={() => setShown(!shown)}
        />
      )}
      {shown ? <ChangePreview threadRef={props.threadRef} id={change.id} /> : null}
      {props.canSettle ? (
        <View className="flex-row flex-wrap gap-2">
          {change.actions.map((action) => (
            <Button
              key={action}
              size="compact"
              tone={action === "apply" ? "primary" : "secondary"}
              disabled={props.busy}
              label={heldActionLabel(action, change, m)}
              onPress={() => props.onSettle(action)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function FileRow(props: {
  readonly row: ChatFileRow;
  /** Takes the file back from the chat. Absent where this device may not. */
  readonly onRemove?: (() => void) | undefined;
  readonly busy: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { row } = props;
  const name = row.kind === "wholeFolder" ? gt("The whole folder") : fileBasename(row.path);
  const note = chatFileNote(row, m);
  return (
    <View className="flex-row items-center gap-3 border-b border-border py-3">
      <SymbolView
        name={row.kind === "file" ? "doc.text" : "folder"}
        size={15}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
      <View className="min-w-0 flex-1">
        <Text selectable className="text-sm text-foreground">
          {name}
        </Text>
        {note === null ? null : <Text className="text-xs text-foreground-muted">{note}</Text>}
      </View>
      {props.onRemove === undefined ? null : (
        <Button
          size="compact"
          tone="text"
          disabled={props.busy}
          accessibilityLabel={gt("Remove {name} from this chat", { name })}
          label={gt("Remove", { $context: "verb, takes a file back from a chat" })}
          onPress={props.onRemove}
        />
      )}
    </View>
  );
}

/** One file attached to a message of this chat: its name, and whether the AI has it. */
function AttachedFileRow(props: { readonly file: WorkingCopyAttachedFile }) {
  const gt = useGT();
  const m = useMessages();
  const { file } = props;
  return (
    <View className="flex-row items-center gap-3 border-b border-border py-3">
      <SymbolView
        name="doc.text"
        size={15}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
      <View className="min-w-0 flex-1">
        <Text selectable className="text-sm text-foreground">
          {file.name}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {file.withheld !== undefined
            ? gt("Left out: {reason}", { reason: m(LEFT_OUT_REASONS[file.withheld]) })
            : file.reviewed
              ? gt("Attached · Reviewed")
              : gt("Attached")}
        </Text>
      </View>
    </View>
  );
}

/** As many matches as the sheet offers for one search. */
const MAX_OFFERED_FILES = 8;

/**
 * Finds files in the chat's folder by name and gives them to the chat. The computer the chat
 * runs on de-identifies each file before its AI sees it.
 */
function AddFiles(props: {
  readonly environmentId: EnvironmentId;
  /** The chat's folder on its computer. Null while it is not known. */
  readonly cwd: string | null;
  /** What the chat already holds. */
  readonly given: ReadonlyArray<string>;
  readonly busy: boolean;
  readonly onAdd: (path: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const asked = query.trim().length > 0;
  const search = useComposerPathSearch({
    environmentId: props.environmentId,
    cwd: props.cwd,
    query: asked ? query : null,
  });
  const offered = search.entries
    .filter((entry) => !isGivenPath(props.given, entry.path))
    .slice(0, MAX_OFFERED_FILES);
  return (
    <View className="gap-2 pt-3">
      <Text className="text-sm text-foreground">{gt("Add a file or folder")}</Text>
      <TextInput
        accessibilityLabel={gt("Search this folder's files")}
        placeholder={gt("Search by name")}
        autoCapitalize="none"
        autoCorrect={false}
        value={query}
        onChangeText={setQuery}
      />
      {!asked ? null : search.error !== null ? (
        <Text className="text-xs text-danger-foreground">{search.error}</Text>
      ) : offered.length === 0 ? (
        <Text className="text-xs text-foreground-muted">
          {search.isPending ? gt("Searching…") : gt("No file by that name that this chat lacks.")}
        </Text>
      ) : (
        offered.map((entry) => (
          <View
            key={entry.path}
            className="flex-row items-center gap-3 border-b border-border py-2"
          >
            <SymbolView
              name={entry.kind === "directory" ? "folder" : "doc.text"}
              size={15}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
            <View className="min-w-0 flex-1">
              <Text selectable className="text-sm text-foreground">
                {fileBasename(entry.path)}
              </Text>
              <Text numberOfLines={1} className="text-xs text-foreground-muted">
                {entry.path}
              </Text>
            </View>
            <Button
              size="compact"
              tone="text"
              disabled={props.busy}
              accessibilityLabel={gt("Add {name} to this chat", {
                name: fileBasename(entry.path),
              })}
              label={gt("Add", { $context: "verb, gives a file to a chat" })}
              onPress={() => props.onAdd(entry.path)}
            />
          </View>
        ))
      )}
    </View>
  );
}

/**
 * The privacy of one chat, as the computer it runs on reports it: the changes that wait for the
 * person, with what each would do and the ways to settle it, the mode the chat is sent in, and
 * the files the AI has. Files of the chat's folder are given and taken back here; what is
 * attached to a message is listed by name once it is sent.
 */
export function ThreadPrivacySheet({ route }: StaticScreenProps<PrivacyTarget>) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const threadRef = scopeThreadRef(route.params.environmentId, route.params.threadId);
  const status = useChatCopyStatus(threadRef);
  const { allowed, settle } = useSettleHeldChanges(threadRef);
  const filesUpdate = useChatFilesUpdate(threadRef);
  const shell = useThreadShell(threadRef);
  const project = useProject(
    shell === null ? null : scopeProjectRef(threadRef.environmentId, shell.projectId),
  );
  const provider = useEnvironmentServerConfig(threadRef.environmentId)?.providers.find(
    (candidate) => candidate.instanceId === shell?.modelSelection.instanceId,
  );
  const chat = useChatMode({
    environmentId: threadRef.environmentId,
    threadRef,
    projectId: shell?.projectId ?? null,
    draftKey: null,
    provider,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The computer's record of what was done with the AI's changes, on whichever device.
  const record = status === null ? [] : settledChangesOf(status);
  const held = status === null ? [] : heldChangesOf(status);
  const files = status === null ? null : chatFilesOf(status);
  const all = appliableChanges(held);

  const run = async (changes: ReadonlyArray<HeldChange>, action: HeldAction) => {
    setBusy(true);
    setProblem(null);
    const outcome = await settle(changes, action);
    setBusy(false);
    if (!outcome.ok) {
      setProblem(copyRefusalSentence(outcome.failure, m));
      return;
    }
    if (outcome.stillWaiting.length > 0) {
      setProblem(notMadeSentence(outcome.stillWaiting.length, m));
    }
  };
  const changeFiles = async (action: "add" | "remove", path: string) => {
    setBusy(true);
    setProblem(null);
    // The whole folder is the empty path here and `.` to the computer.
    const outcome = await filesUpdate[action]([path === "" ? "." : path]);
    setBusy(false);
    if (!outcome.ok) setProblem(copyRefusalSentence(outcome.failure, m));
  };
  const act = (change: HeldChange, action: HeldAction) => {
    if (action !== "discard") {
      void run([change], action);
      return;
    }
    // Throwing the AI's version away cannot be undone, so it is asked about first.
    Alert.alert(
      change.path === null
        ? gt("Discard your AI's change?")
        : gt("Discard your AI's version of {name}?", { name: fileBasename(change.path) }),
      gt(
        "Your own file stays as it is. Your AI's version is thrown away and cannot be brought back.",
      ),
      [
        { text: gt("Keep it waiting"), style: "cancel" },
        { text: gt("Discard it"), style: "destructive", onPress: () => void run([change], action) },
      ],
    );
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt("Privacy in this chat")} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-3 px-5"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {status === null ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">{gt("Loading…")}</Text>
          ) : null}
          {held.length > 0 ? (
            <View className="gap-2.5">
              <View className="flex-row items-center gap-3">
                <Text className="min-w-0 flex-1 font-t3-bold text-base text-foreground">
                  {gt(
                    "{count, plural, one {{count} change is waiting for you} other {{count} changes are waiting for you}}",
                    { count: held.length },
                  )}
                </Text>
                {allowed && all.length > 1 ? (
                  <Button
                    size="compact"
                    tone="primary"
                    disabled={busy}
                    label={gt("Apply all")}
                    onPress={() => void run(all, "apply")}
                  />
                ) : null}
              </View>
              {held.map((change) => (
                <HeldChangeCard
                  key={change.id}
                  change={change}
                  threadRef={threadRef}
                  busy={busy}
                  canSettle={allowed}
                  onSettle={(action) => act(change, action)}
                />
              ))}
            </View>
          ) : null}
          {problem === null ? null : (
            <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
              {problem}
            </Text>
          )}
          <ChatModeSection chat={chat} />
          {record.length > 0 ? (
            <View className="gap-1">
              <Text className="font-t3-bold text-sm text-foreground">
                {gt("What was done with your AI's changes")}
              </Text>
              {record.map((entry) => (
                <Text key={entry.id} className="text-sm text-foreground-muted">
                  {settledSentence(
                    {
                      outcome: entry.outcome,
                      savedName: entry.savedAs === null ? null : fileBasename(entry.savedAs),
                    },
                    entry.path === null ? null : fileBasename(entry.path),
                    m,
                  )}
                </Text>
              ))}
            </View>
          ) : null}
          {files === null ? null : !files.active ? (
            <Text className="text-sm leading-normal text-foreground-muted">
              {gt(
                "This chat is Unmasked: your AI works in your folder itself and can read every file on your computer, as written.",
              )}
            </Text>
          ) : (
            <View>
              <Text className="font-t3-bold text-base text-foreground">
                {gt("Files your AI can see in this chat")}
              </Text>
              <Text className="pt-1 text-sm leading-normal text-foreground-muted">
                {gt(
                  "Your AI sees only the files you give this chat, with personal details already taken out. It sees nothing else in the folder.",
                )}
              </Text>
              {files.progress === null ? null : (
                <Text className="pt-2 text-sm text-foreground">
                  {gt("Preparing {done} of {total} files…", {
                    done: files.progress.done,
                    total: files.progress.total,
                  })}
                </Text>
              )}
              {files.empty ? (
                <Text className="pt-3 text-sm text-foreground-muted">
                  {gt("Your AI has no files in this chat yet.")}
                </Text>
              ) : null}
              {files.rows.map((row) => (
                <FileRow
                  key={row.path}
                  row={row}
                  busy={busy}
                  onRemove={
                    filesUpdate.allowed ? () => void changeFiles("remove", row.path) : undefined
                  }
                />
              ))}
              {files.attachedFiles.map((file) => (
                <AttachedFileRow key={file.id} file={file} />
              ))}
              {files.attachedFiles.length === 0 && files.attached > 0 ? (
                // A computer on an older version sends the count without the names.
                <Text className="border-b border-border py-3 text-sm text-foreground">
                  {gt(
                    "{count, plural, one {{count} file you attached to a message} other {{count} files you attached to messages}}",
                    { count: files.attached },
                  )}
                </Text>
              ) : null}
              {files.leftOut.length > 0 ? (
                <View className="gap-1 pt-3">
                  <Text className="text-sm text-foreground">{gt("Not given to your AI")}</Text>
                  {files.leftOut.map((file) => (
                    <Text key={file.path} className="text-xs text-foreground-muted">
                      {`${fileBasename(file.path)}: ${m(LEFT_OUT_REASONS[file.reason])}`}
                    </Text>
                  ))}
                </View>
              ) : null}
              {filesUpdate.allowed ? (
                <AddFiles
                  environmentId={threadRef.environmentId}
                  cwd={project?.workspaceRoot ?? null}
                  given={status === null ? [] : givenPathsOf(status)}
                  busy={busy}
                  onAdd={(path) => void changeFiles("add", path)}
                />
              ) : (
                <Text className="pt-3 text-xs text-foreground-muted">
                  {gt("This device may not change the files of this chat.")}
                </Text>
              )}
            </View>
          )}
          {shell === null || chat.status === null || chat.control.kind !== "choose" ? null : (
            <SealFromPhone
              environmentId={threadRef.environmentId}
              projectId={shell.projectId}
              chat={chat}
            />
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
