import { type MaskingCore, MaskingRefusedError, type MaskingRoute } from "../core.ts";

const route = (what: string): MaskingRoute => ({ frontEnd: "De-identified copy", what });

export interface ClaudeHookInput {
  readonly hook_event_name: string;
  readonly tool_name?: string;
  readonly tool_input?: unknown;
  readonly tool_response?: unknown;
}

type ClaudeHookOutput = Record<string, unknown>;

const isImageResult = (
  value: unknown,
): value is { type: "image"; file: { base64: string; type?: string } } =>
  typeof value === "object" &&
  value !== null &&
  (value as { type?: unknown }).type === "image" &&
  typeof (value as { file?: { base64?: unknown } }).file?.base64 === "string";

/** Every string replaced by `note`, keeping the shape the tool promised. */
const blank = (value: unknown, note: string): unknown =>
  typeof value === "string"
    ? note
    : Array.isArray(value)
      ? value.map((child) => blank(child, note))
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value).map(([key, child]) => [
              key,
              key === "type" ? child : blank(child, note),
            ]),
          )
        : value;

/**
 * A Claude Agent SDK `PostToolUse` callback that masks what a tool returned before the model
 * sees it. For a tool that runs outside the copy: the app's own MCP server. A result that cannot
 * be checked is replaced by a note.
 */
export const maskClaudeToolResult =
  (core: MaskingCore) =>
  async (input: ClaudeHookInput): Promise<ClaudeHookOutput> => {
    const what = `tool result: ${input.tool_name ?? "tool"}`;
    const replace = (updatedToolOutput: unknown): ClaudeHookOutput => ({
      hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput },
    });
    try {
      const response = input.tool_response;
      if (isImageResult(response)) {
        const text = await core.readAttachment(
          {
            bytes: Buffer.from(response.file.base64, "base64"),
            mediaType: response.file.type ?? "image/png",
          },
          "image",
          route(what),
        );
        const lines = text.split("\n").length;
        return replace({
          type: "text",
          file: { filePath: "", content: text, numLines: lines, startLine: 1, totalLines: lines },
        });
      }
      return replace(await core.maskNew(response, route(what)));
    } catch (cause) {
      const note = cause instanceof MaskingRefusedError ? cause.message : String(cause);
      return replace(blank(input.tool_response, `[${note}]`));
    }
  };
