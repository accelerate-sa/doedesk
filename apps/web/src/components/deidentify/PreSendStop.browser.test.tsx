import "~/index.css";

import type { NewlyGiven } from "@t3tools/client-runtime/state/chat-copy";
import type {
  ChatPrivacyMode,
  DeidentifyFileRef,
  DeidentifyPolicy,
  DeidentifyWorkspaceFile,
} from "@t3tools/contracts";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { type Locator, page, userEvent } from "vite-plus/test/browser";

import type { DeidentifyClient } from "~/privacy/deidentifyClient";
import { rememberDeidentifyPolicy } from "~/privacy/deidentifyPolicy";

import { act, render } from "../../../test/render";
import { PreSendDeidentificationHost } from "./PreSendDeidentificationHost";
import { type PreSendAttachment, usePreSendDeidentification } from "./usePreSendDeidentification";
import { WorkspaceDeidentifyDrawer } from "./WorkspaceDeidentifyDrawer";

// Whether the files of this chat can be opened from here: they can on the chat's own computer.
const here = vi.hoisted(() => ({ offered: true }));
vi.mock("./useDeidentificationOffered", () => ({
  useDeidentificationPlace: () => (here.offered ? "here" : "elsewhere"),
  useDeidentificationOffered: () => here.offered,
}));

// The studio itself has its own tests: here it is the file's name and the person's review of it.
const studio = vi.hoisted(() => ({ reviewed: (_file: unknown) => {} }));
vi.mock("./DeidentifyStudioDialog", () => ({
  DeidentifyStudioDialog: (props: {
    file: DeidentifyFileRef | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onReviewed?: () => void;
  }) =>
    props.open && props.file !== null ? (
      <div data-studio={props.file.kind === "workspace" ? props.file.path : props.file.name}>
        <button
          type="button"
          onClick={() => {
            studio.reviewed(props.file);
            props.onReviewed?.();
            props.onOpenChange(false);
          }}
        >
          Mark reviewed
        </button>
      </div>
    ) : null,
}));

const environmentId = EnvironmentId.make("environment-here");

const DEFAULT: DeidentifyPolicy = {
  defaultMode: "mask",
  requireReviewBeforeAi: false,
  alwaysReviewBeforeSend: true,
};

type FileStatus = DeidentifyWorkspaceFile["status"];

/** The computer the chat runs on: its folder's files, what was found in each, and its policy. */
const fakeServer = (
  folder: Readonly<Record<string, { readonly status: FileStatus; readonly found: number }>> = {},
  policy: DeidentifyPolicy = DEFAULT,
) => {
  const files = new Map(Object.entries(folder));
  const attachments = new Map<string, "unreviewed" | "reviewed">();
  const state = { policy, scans: [] as Array<ReadonlyArray<string>>, listings: 0 };
  const listing = (): ReadonlyArray<DeidentifyWorkspaceFile> =>
    [...files].map(([path, file]) => ({
      path,
      family: "docx",
      status: file.status,
      itemCount: file.status === "notScanned" ? 0 : file.found,
      defaultMode: null,
    }));
  const client: DeidentifyClient = {
    inspect: async (file) => ({
      ok: true,
      name: file.kind === "workspace" ? file.path : (file.name ?? ""),
      canReveal: false,
      layer: {
        family: "docx",
        revision: "1",
        fileRevision: "1",
        unchecked: false,
        defaultMode: "mask",
        reviewState:
          file.kind === "attachment"
            ? (attachments.get(file.attachmentId) ?? "unreviewed")
            : "unreviewed",
        items: [1, 2, 3].map((index) => ({
          id: `found-${index}`,
          source: "auto",
          action: "mask",
          kind: "NAME",
          label: "Name",
          preview: "Sara",
          target: { type: "text", start: index, end: index + 1 },
        })),
      },
      preview: { type: "text", text: "Sara Sara Sara" },
    }),
    update: async () => ({ ok: false, reason: "unavailable" }),
    layout: async () => ({ ok: false, reason: "invalid" }),
    picture: async () => null,
    download: async () => true,
    reveal: async () => true,
    stage: async () => ({ ok: false, reason: "unsupported" }),
    workspace: async () => {
      state.listings += 1;
      return { ok: true, policy: state.policy, files: listing(), truncated: false };
    },
    scan: async (_projectId, paths) => {
      state.scans.push(paths ?? []);
      for (const path of paths ?? []) {
        const file = files.get(path);
        if (file !== undefined) files.set(path, { ...file, status: "unreviewed" });
      }
      return { ok: true, policy: state.policy, files: listing(), truncated: false };
    },
    policy: async (request) => {
      const next = request.policy;
      if (next !== undefined) {
        state.policy = {
          defaultMode: next.defaultMode ?? state.policy.defaultMode,
          requireReviewBeforeAi: next.requireReviewBeforeAi ?? state.policy.requireReviewBeforeAi,
          alwaysReviewBeforeSend:
            next.alwaysReviewBeforeSend ?? state.policy.alwaysReviewBeforeSend,
        };
      }
      return state.policy;
    },
    rules: async () => ({ ok: true, neverHide: [] }),
    everywhere: async () => ({ ok: true }),
  };
  studio.reviewed = (file) => {
    const ref = file as DeidentifyFileRef;
    if (ref.kind === "attachment") attachments.set(ref.attachmentId, "reviewed");
    if (ref.kind === "workspace") {
      const entry = files.get(ref.path);
      if (entry !== undefined) files.set(ref.path, { ...entry, status: "reviewed" });
    }
  };
  return { client, state };
};

const attachment = (name: string): PreSendAttachment => ({
  id: name,
  name,
  uploadedAttachmentId: name,
});

interface ChatProps {
  readonly client: DeidentifyClient;
  readonly projectId?: string | null;
  readonly attachments?: ReadonlyArray<PreSendAttachment>;
  readonly items?: ReadonlyArray<NewlyGiven>;
  readonly givenBefore?: ReadonlyArray<string>;
  readonly mode?: ChatPrivacyMode;
  readonly deidentified?: boolean;
  readonly onSent: () => void;
}

/** A message box reduced to Send and what the message would give the AI. */
function Chat(props: ChatProps) {
  const controller = usePreSendDeidentification({
    client: props.client,
    environmentId,
    projectId: props.projectId === undefined ? "project-1" : props.projectId,
    attachments: props.attachments ?? [],
    ...(props.givenBefore === undefined ? {} : { givenBefore: props.givenBefore }),
  });
  const send = () => {
    const goes = controller.guardSend(send, props.mode ?? "masked", {
      deidentified: props.deidentified ?? true,
      items: props.items ?? [],
    });
    if (goes) props.onSent();
  };
  return (
    <div>
      <button type="button" onClick={send} data-send>
        Send message
      </button>
      <PreSendDeidentificationHost chatMode="mask" controller={controller} />
    </div>
  );
}

// A real pointer click waits for animation frames, which a test browser in the background
// does not paint; the element's own click reaches the same handlers.
const press = async (locator: Locator) => {
  await expect.element(locator).toBeInTheDocument();
  (locator.element() as HTMLElement).click();
};

const sendMessage = () => document.querySelector<HTMLElement>("[data-send]")?.click();

const policyKnown = async (projectId: string, policy: DeidentifyPolicy = DEFAULT) => {
  // The message box has heard the folder's policy before the person can press Send.
  rememberDeidentifyPolicy(projectId, policy);
};

describe("the stop before a message gives the AI new files", () => {
  it("stops once by default, shows what was found in the file, and sends when the person says so", async () => {
    here.offered = true;
    const { client } = fakeServer();
    await policyKnown("project-default");
    const onSent = vi.fn();
    await using _screen = await render(
      <Chat
        client={client}
        projectId="project-default"
        attachments={[attachment("Settlement.docx")]}
        onSent={onSent}
      />,
    );
    sendMessage();
    await expect
      .element(page.getByRole("heading", { name: "Review before sending" }))
      .toBeVisible();
    expect(onSent).not.toHaveBeenCalled();
    const row = page.getByRole("list", { name: "Files to review" }).getByRole("listitem");
    await expect.element(row.getByRole("img", { name: "3 personal details found" })).toBeVisible();
    expect(row.element().textContent).toContain("Settlement");
    await expect
      .element(page.getByText("Files you have not opened are checked automatically."))
      .toBeVisible();
    // Review is the main action; Send goes with what was found automatically. A real pointer
    // reaches it: nothing lies over the dialog.
    await expect.element(page.getByRole("button", { name: "Review" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSent).toHaveBeenCalledOnce();
    await expect
      .element(page.getByRole("heading", { name: "Review before sending" }))
      .not.toBeInTheDocument();
  });

  it("goes through the file in the Studio, then is ready to send, and does not ask again", async () => {
    here.offered = true;
    const { client } = fakeServer();
    await policyKnown("project-review");
    const onSent = vi.fn();
    await using _screen = await render(
      <Chat
        client={client}
        projectId="project-review"
        attachments={[attachment("Settlement.docx")]}
        onSent={onSent}
      />,
    );
    sendMessage();
    await press(page.getByRole("button", { name: "Review" }));
    await expect.element(page.getByRole("button", { name: "Mark reviewed" })).toBeVisible();
    expect(document.querySelector("[data-studio]")?.getAttribute("data-studio")).toBe(
      "Settlement.docx",
    );
    await press(page.getByRole("button", { name: "Mark reviewed" }));
    await expect.element(page.getByRole("heading", { name: "Ready to send?" })).toBeVisible();
    expect(onSent).not.toHaveBeenCalled();
    await press(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSent).toHaveBeenCalledOnce();
    // The file has the person's review now: the next message with it is not stopped.
    sendMessage();
    expect(onSent).toHaveBeenCalledTimes(2);
  });

  it("stops a chat that has no folder for its attachment, as any other", async () => {
    here.offered = true;
    const { client } = fakeServer();
    const onSent = vi.fn();
    await using _screen = await render(
      <Chat
        client={client}
        projectId={null}
        attachments={[attachment("Settlement.docx")]}
        onSent={onSent}
      />,
    );
    sendMessage();
    await expect.element(page.getByRole("img", { name: "3 personal details found" })).toBeVisible();
    expect(onSent).not.toHaveBeenCalled();
    await press(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSent).toHaveBeenCalledOnce();
  });

  it("cancels a pending review and checks the same attachment on the next Send", async () => {
    here.offered = true;
    const strict = { ...DEFAULT, requireReviewBeforeAi: true };
    const { client } = fakeServer({}, strict);
    const inspect = vi.fn(client.inspect).mockImplementationOnce(
      (_file, options) =>
        new Promise((resolve) => {
          options?.signal?.addEventListener("abort", () =>
            resolve({ ok: false, reason: "unavailable" }),
          );
        }),
    );
    await policyKnown("project-cancel", strict);
    const onSent = vi.fn();
    await using _screen = await render(
      <Chat
        client={{ ...client, inspect }}
        projectId="project-cancel"
        attachments={[attachment("Settlement.docx")]}
        onSent={onSent}
      />,
    );
    sendMessage();
    await expect.element(page.getByRole("button", { name: "Review" })).toBeDisabled();
    await press(page.getByRole("button", { name: "Cancel" }));
    await expect
      .element(page.getByRole("heading", { name: "Review before sending" }))
      .not.toBeInTheDocument();
    expect(inspect.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    sendMessage();
    await expect.element(page.getByRole("button", { name: "Review" })).toBeEnabled();
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(onSent).not.toHaveBeenCalled();
  });

  it("has no sending without the review where the folder requires it", async () => {
    here.offered = true;
    const strict = { ...DEFAULT, requireReviewBeforeAi: true };
    const { client } = fakeServer({}, strict);
    await policyKnown("project-strict", strict);
    const onSent = vi.fn();
    await using _screen = await render(
      <Chat
        client={client}
        projectId="project-strict"
        attachments={[attachment("Settlement.docx")]}
        onSent={onSent}
      />,
    );
    sendMessage();
    await expect
      .element(page.getByRole("heading", { name: "Review before sending" }))
      .toBeVisible();
    await expect
      .element(page.getByText("This folder requires your review before anything in it is sent."))
      .toBeVisible();
    expect(page.getByRole("button", { name: "Send", exact: true }).query()).toBeNull();
    await press(page.getByRole("button", { name: "Review" }));
    await press(page.getByRole("button", { name: "Mark reviewed" }));
    await expect.element(page.getByRole("heading", { name: "Ready to send?" })).toBeVisible();
    await press(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSent).toHaveBeenCalledOnce();
  });

  it("does not stop where the folder says not to ask, in an Unmasked chat, or without de-identification", async () => {
    here.offered = true;
    const off = { ...DEFAULT, alwaysReviewBeforeSend: false };
    const { client } = fakeServer({}, off);
    await policyKnown("project-off", off);
    await policyKnown("project-ask");
    for (const props of [
      { projectId: "project-off" },
      { projectId: "project-ask", mode: "unmasked" as const },
      { projectId: "project-ask", deidentified: false },
    ]) {
      const onSent = vi.fn();
      await using _screen = await render(
        <Chat
          client={client}
          attachments={[attachment("Settlement.docx")]}
          items={[{ path: "", kind: "folder" }]}
          onSent={onSent}
          {...props}
        />,
      );
      sendMessage();
      expect(onSent).toHaveBeenCalledOnce();
      expect(page.getByRole("heading", { name: "Review before sending" }).query()).toBeNull();
    }
  });

  it("checks a file the message names, and says what was found in it", async () => {
    here.offered = true;
    const { client, state } = fakeServer({
      "contracts/lease.docx": { status: "notScanned", found: 2 },
      "contracts/annex.docx": { status: "reviewed", found: 5 },
    });
    await policyKnown("project-named");
    const onSent = vi.fn();
    await using _screen = await render(
      <Chat
        client={client}
        projectId="project-named"
        items={[
          { path: "contracts/lease.docx", kind: "unknown" },
          { path: "contracts/annex.docx", kind: "file" },
        ]}
        onSent={onSent}
      />,
    );
    sendMessage();
    const rows = page.getByRole("list", { name: "Files to review" }).getByRole("listitem");
    await expect
      .element(rows.first().getByRole("img", { name: "2 personal details found" }))
      .toBeVisible();
    // Only the file that was never checked is checked now; the reviewed one keeps its review.
    expect(state.scans).toEqual([["contracts/lease.docx"]]);
    expect(rows.nth(1).element().getAttribute("data-status")).toBe("reviewed");
    await press(page.getByRole("button", { name: "Review" }));
    expect(document.querySelector("[data-studio]")?.getAttribute("data-studio")).toBe(
      "contracts/lease.docx",
    );
    await press(page.getByRole("button", { name: "Mark reviewed" }));
    await expect.element(page.getByRole("heading", { name: "Ready to send?" })).toBeVisible();
  });

  it("sums up a whole folder instead of listing it, and never waits for it", async () => {
    here.offered = true;
    const folder = Object.fromEntries(
      Array.from({ length: 300 }, (_unused, index) => [
        `evidence/exhibit-${index}.docx`,
        { status: index < 12 ? ("reviewed" as const) : ("notScanned" as const), found: 1 },
      ]),
    );
    const { client, state } = fakeServer(folder);
    await policyKnown("project-folder");
    const onSent = vi.fn();
    await using _screen = await render(
      <Chat
        client={client}
        projectId="project-folder"
        items={[{ path: "", kind: "folder" }]}
        onSent={onSent}
      />,
    );
    sendMessage();
    await expect.element(page.getByText("The whole folder")).toBeVisible();
    await expect.element(page.getByText("12 of 300 reviewed by you")).toBeVisible();
    await expect
      .element(page.getByText("Files you have not opened are checked automatically."))
      .toBeVisible();
    // One line for the folder, and none of its 300 files is checked while the person waits.
    expect(document.querySelectorAll("[data-review-stop] li").length).toBe(1);
    expect(state.scans).toEqual([]);
    // Review opens the folder's own list of files.
    await press(page.getByRole("button", { name: "Review" }));
    await expect.element(page.getByRole("heading", { name: "Review files" })).toBeVisible();
    // A file opened from the list and closed brings the person straight back to the question,
    // with the count moved on: no second step to leave the list.
    await vi.waitFor(() => expect(document.querySelector("[data-path]")).not.toBeNull());
    document.querySelector<HTMLElement>("[data-path]")?.click();
    await press(page.getByRole("button", { name: "Mark reviewed" }));
    await expect.element(page.getByText("13 of 300 reviewed by you")).toBeVisible();
    expect(page.getByRole("heading", { name: "Review files" }).query()).toBeNull();
    await press(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSent).toHaveBeenCalledOnce();
  });

  it("stops once more for a file the chat holds that changed since its review", async () => {
    here.offered = true;
    const { client, state } = fakeServer({
      "contracts/lease.docx": { status: "stale", found: 2 },
      "contracts/annex.docx": { status: "reviewed", found: 1 },
      "other/letter.docx": { status: "stale", found: 4 },
    });
    await policyKnown("project-changed");
    const onSent = vi.fn();
    await using _screen = await render(
      <Chat
        client={client}
        projectId="project-changed"
        givenBefore={["contracts"]}
        onSent={onSent}
      />,
    );
    // The folder is read when the chat opens, so the message does not wait for it.
    await vi.waitFor(() => expect(state.listings).toBeGreaterThan(0));
    await act(async () => {});
    sendMessage();
    await expect
      .element(page.getByRole("heading", { name: "Review before sending" }))
      .toBeVisible();
    expect(onSent).not.toHaveBeenCalled();
    // Only the changed file of what the chat holds: not the reviewed one, not one never given.
    // It is checked again as it stands now, and waits for a look.
    await vi.waitFor(() =>
      expect(
        [...document.querySelectorAll<HTMLElement>("[data-review-stop] li")].map((row) => [
          row.dataset.status,
          row.textContent?.includes("lease"),
        ]),
      ).toEqual([["ready", true]]),
    );
    expect(state.scans).toEqual([["contracts/lease.docx"]]);
    await press(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSent).toHaveBeenCalledOnce();
    // Said once: the next message goes, though the file still waits for its review.
    sendMessage();
    expect(onSent).toHaveBeenCalledTimes(2);
  });

  it("sums up more single files than fit a short list", async () => {
    here.offered = true;
    const names = Array.from({ length: 20 }, (_unused, index) => `letters/letter-${index}.docx`);
    const { client, state } = fakeServer(
      Object.fromEntries(
        names.map((name, index) => [
          name,
          { status: index < 3 ? ("reviewed" as const) : ("unreviewed" as const), found: 1 },
        ]),
      ),
    );
    await policyKnown("project-many");
    await using _screen = await render(
      <Chat
        client={client}
        projectId="project-many"
        items={names.map((path) => ({ path, kind: "file" as const }))}
        onSent={() => {}}
      />,
    );
    sendMessage();
    await expect.element(page.getByText("20 files", { exact: true })).toBeVisible();
    await expect.element(page.getByText("3 of 20 reviewed by you")).toBeVisible();
    expect(state.scans).toEqual([]);
  });

  it("stops a chat on another computer too, names what goes, and offers no review it cannot give", async () => {
    here.offered = false;
    const { client } = fakeServer();
    const onSent = vi.fn();
    await using _screen = await render(
      <Chat
        client={client}
        projectId="project-elsewhere"
        attachments={[attachment("Settlement.docx")]}
        items={[{ path: "contracts", kind: "folder" }]}
        onSent={onSent}
      />,
    );
    sendMessage();
    await expect
      .element(page.getByRole("heading", { name: "Review before sending" }))
      .toBeVisible();
    expect(onSent).not.toHaveBeenCalled();
    // The attachment and the folder by name: nothing of them is counted or opened from here.
    const rows = [...document.querySelectorAll<HTMLElement>("[data-review-stop] li")];
    expect(rows.map((row) => row.dataset.status ?? row.dataset.folder)).toEqual([
      "plain",
      "folder",
    ]);
    expect(rows[0]?.textContent).toContain("Settlement");
    expect(rows[1]?.textContent).toContain("contracts");
    expect(
      document.querySelector(
        "[data-review-stop] [role=status], [data-review-stop] svg.animate-spin",
      ),
    ).toBeNull();
    // Said plainly, with the one way to review them.
    await expect
      .element(
        page.getByText(
          "This chat runs on another computer, so its files cannot be opened for review from here. They are checked automatically on that computer. To review them first, open DoeDesk there.",
        ),
      )
      .toBeVisible();
    expect(page.getByRole("button", { name: "Review" }).query()).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Send", exact: true }));
    expect(onSent).toHaveBeenCalledOnce();
    // A message that gives nothing new goes without a stop.
    here.offered = true;
  });
});

describe("the folder's choice of what happens before new files are given", () => {
  it("reads as one of three, and turning the stop off reaches the message box at once", async () => {
    here.offered = true;
    const { client, state } = fakeServer({ "notes.docx": { status: "unreviewed", found: 1 } });
    const onSent = vi.fn();
    await using _screen = await render(
      <div>
        <Chat
          client={client}
          projectId="project-choice"
          attachments={[attachment("Settlement.docx")]}
          onSent={onSent}
        />
        <WorkspaceDeidentifyDrawer
          client={client}
          onOpenChange={() => {}}
          open
          projectId="project-choice"
        />
      </div>,
    );
    const choice = page.getByRole("radiogroup", {
      name: "Before a message gives your AI new files",
    });
    await expect.element(choice).toBeVisible();
    // The default: the person is asked each time.
    await expect.element(page.getByRole("radio", { name: /Ask me each time/ })).toBeChecked();
    await press(page.getByRole("radio", { name: /Always require my review/ }));
    await vi.waitFor(() =>
      expect(state.policy).toMatchObject({
        requireReviewBeforeAi: true,
        alwaysReviewBeforeSend: true,
      }),
    );
    await press(page.getByRole("radio", { name: /Do not ask/ }));
    await vi.waitFor(() =>
      expect(state.policy).toMatchObject({
        requireReviewBeforeAi: false,
        alwaysReviewBeforeSend: false,
      }),
    );
    await expect.element(page.getByRole("radio", { name: /Do not ask/ })).toBeChecked();
    // The message box of this folder's chat no longer stops.
    sendMessage();
    await vi.waitFor(() => expect(onSent).toHaveBeenCalledOnce());
    // And the way back is the same control.
    await press(page.getByRole("radio", { name: /Ask me each time/ }));
    await vi.waitFor(() => expect(state.policy.alwaysReviewBeforeSend).toBe(true));
  });
});
