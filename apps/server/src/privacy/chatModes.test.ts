import { describe, expect, it } from "vite-plus/test";

import { makeChatModes } from "./chatModes.ts";

describe("which mode a model request is sent in", () => {
  it("answers only for a chat it knows, and masks whatever it cannot tell", () => {
    const chats = makeChatModes();
    chats.setMode("thread-unmasked", "unmasked");
    chats.name("thread-unmasked", ["session-a", ""]);
    // Named, and nobody chose a mode for it: masked, like every chat until a person says otherwise.
    chats.name("thread-new", ["session-b"]);

    expect(chats.modeOf(["session-a"])).toBe("unmasked");
    expect(chats.modeOf(["session-b"])).toBe("masked");
    // No answer: the gateway masks. An empty name never stands for a chat.
    expect(chats.modeOf(["session-nobody-registered"])).toBeUndefined();
    expect(chats.modeOf([""])).toBeUndefined();
    expect(chats.modeOf([])).toBeUndefined();

    // A request that answers to two chats takes the more protective of their modes.
    chats.setMode("thread-redacted", "redacted");
    chats.name("thread-redacted", ["session-c"]);
    expect(chats.modeOf(["session-a", "session-c"])).toBe("redacted");
    expect(chats.modeOf(["session-a", "session-b"])).toBe("masked");

    // Switched back mid-chat: the next request of the same conversation is masked again.
    chats.setMode("thread-unmasked", "masked");
    expect(chats.modeOf(["session-a"])).toBe("masked");

    chats.clear();
    expect(chats.modeOf(["session-c"])).toBeUndefined();
  });
});
