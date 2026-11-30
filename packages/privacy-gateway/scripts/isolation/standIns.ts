/**
 * Stand-ins for the AI company's model, on this computer: each answers the real program's
 * requests with one scripted tool call after another and records what the tool returned. No
 * account is used and nothing leaves this computer. One per wire format: Anthropic's Messages
 * (Claude Code), OpenAI's Responses (Codex), Google's Gemini (Antigravity).
 */
import * as NodeHttp from "node:http";

export interface Step {
  readonly what: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  /** What the tool returned, once the program sent it back. */
  result?: string;
}

export interface StandIn {
  readonly url: string;
  readonly port: number;
  /** Every request body the program wrote, as the AI company would have received it. */
  readonly written: ReadonlyArray<string>;
  /** The `Authorization` header of every request: which sign-in the program used. */
  readonly authorizations: ReadonlyArray<string>;
  readonly close: () => Promise<void>;
}

const listen = async (
  handler: (url: string, body: string, response: NodeHttp.ServerResponse) => void,
): Promise<{
  server: NodeHttp.Server;
  port: number;
  written: Array<string>;
  authorizations: Array<string>;
}> => {
  const written: Array<string> = [];
  const authorizations: Array<string> = [];
  const server = NodeHttp.createServer((request, response) => {
    authorizations.push(request.headers.authorization ?? "");
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      written.push(body);
      handler(request.url ?? "", body, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { server, port, written, authorizations };
};

const closing = (server: NodeHttp.Server) => () =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

const parse = <T>(body: string): T => {
  try {
    return JSON.parse(body) as T;
  } catch {
    return {} as T;
  }
};

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .map((block: { text?: string }) =>
            typeof block?.text === "string" ? block.text : JSON.stringify(block),
          )
          .join("")
      : JSON.stringify(content ?? "");

const sse = (event: string, data: object): string =>
  `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;

/**
 * Anthropic's Messages API. Steps are served in order to every request that offers tools, a
 * subagent's included, so a subagent's own steps follow the step that starts it.
 */
export const anthropicStandIn = async (steps: ReadonlyArray<Step>): Promise<StandIn> => {
  let next = 0;
  const asked = new Map<string, Step>();
  const { server, port, written, authorizations } = await listen((url, body, response) => {
    if (!url.includes("/v1/messages") || url.includes("count_tokens")) {
      response.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}');
      return;
    }
    const request = parse<{
      stream?: boolean;
      tools?: ReadonlyArray<unknown>;
      messages?: ReadonlyArray<{ role: string; content: unknown }>;
    }>(body);
    for (const message of request.messages ?? []) {
      if (message.role !== "user" || !Array.isArray(message.content)) continue;
      for (const block of message.content as ReadonlyArray<{
        type?: string;
        tool_use_id?: string;
        content?: unknown;
      }>) {
        const step = block.type === "tool_result" ? asked.get(block.tool_use_id ?? "") : undefined;
        if (step !== undefined) step.result = textOf(block.content);
      }
    }
    const message = {
      id: `msg_${next}`,
      type: "message",
      role: "assistant",
      model: "local-stand-in",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    // A request that offers no tools is a side question (a title, a summary): answered in a word.
    const step = (request.tools?.length ?? 0) > 0 ? steps[next] : undefined;
    if (request.stream !== true) {
      response.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          ...message,
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
        }),
      );
      return;
    }
    if (step !== undefined) next += 1;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(
      sse("message_start", { message: { ...message, content: [], stop_reason: null } }),
    );
    if (step === undefined) {
      response.write(
        sse("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
      );
      response.write(
        sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: "done" } }),
      );
    } else {
      const id = `toolu_step${next}`;
      asked.set(id, step);
      response.write(
        sse("content_block_start", {
          index: 0,
          content_block: { type: "tool_use", id, name: step.tool, input: {} },
        }),
      );
      response.write(
        sse("content_block_delta", {
          index: 0,
          delta: { type: "input_json_delta", partial_json: JSON.stringify(step.input) },
        }),
      );
    }
    response.write(sse("content_block_stop", { index: 0 }));
    response.write(
      sse("message_delta", {
        delta: { stop_reason: step === undefined ? "end_turn" : "tool_use", stop_sequence: null },
        usage: { output_tokens: 1 },
      }),
    );
    response.end(sse("message_stop", {}));
  });
  return { url: `http://127.0.0.1:${port}`, port, written, authorizations, close: closing(server) };
};

/**
 * OpenAI's Responses API, streamed, as Codex calls it. A step's `tool` is the function name Codex
 * declared; its `input` becomes the call's arguments. Results come back as `function_call_output`.
 */
export const responsesStandIn = async (
  steps: ReadonlyArray<Step>,
  /** A subagent's own steps: served to a conversation whose input holds `marker`. */
  subagent?: { readonly marker: string; readonly steps: ReadonlyArray<Step> },
): Promise<StandIn> => {
  const served = { main: 0, sub: 0 };
  const asked = new Map<string, Step>();
  const { server, port, written, authorizations } = await listen((url, body, response) => {
    if (!url.includes("/responses")) {
      response.writeHead(200, { "content-type": "application/json" }).end('{"data":[]}');
      return;
    }
    const request = parse<{
      input?: ReadonlyArray<{ type?: string; call_id?: string; output?: unknown }>;
      tools?: ReadonlyArray<{ name?: string; type?: string }>;
    }>(body);
    for (const item of request.input ?? []) {
      const step =
        item.type === "function_call_output" || item.type === "custom_tool_call_output"
          ? asked.get(item.call_id ?? "")
          : undefined;
      if (step !== undefined) step.result = textOf(item.output);
    }
    // A subagent's conversation opens with the marker as the person's words; the main one holds
    // it only inside the call that started the subagent.
    const isSub =
      subagent !== undefined &&
      (request.input ?? []).some(
        (item) =>
          (item as { role?: string }).role === "user" &&
          textOf((item as { content?: unknown }).content).includes(subagent.marker),
      );
    const script = isSub ? (subagent?.steps ?? []) : steps;
    const which = isSub ? "sub" : "main";
    const step = (request.tools?.length ?? 0) > 0 ? script[served[which]] : undefined;
    if (step !== undefined) served[which] += 1;
    const id = `resp_${which}${served[which]}_${written.length}`;
    const callId = `call_${which}${served[which]}_${written.length}`;
    if (step !== undefined) asked.set(callId, step);
    const item =
      step === undefined
        ? {
            type: "message",
            id: `msg_${id}`,
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "done", annotations: [] }],
          }
        : {
            type: "function_call",
            id: `fc_${id}`,
            call_id: callId,
            ...(step.tool.includes(".")
              ? { namespace: step.tool.split(".")[0], name: step.tool.split(".")[1] }
              : { name: step.tool }),
            arguments: JSON.stringify(step.input),
            status: "completed",
          };
    const usage = {
      input_tokens: 1,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 1,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 2,
    };
    const event = (type: string, data: object) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(
      event("response.created", { response: { id, status: "in_progress", output: [] } }),
    );
    response.write(event("response.output_item.added", { output_index: 0, item }));
    response.write(event("response.output_item.done", { output_index: 0, item }));
    response.end(
      event("response.completed", { response: { id, status: "completed", output: [item], usage } }),
    );
  });
  return {
    url: `http://127.0.0.1:${port}/v1`,
    port,
    written,
    authorizations,
    close: closing(server),
  };
};

interface GeminiPart {
  readonly text?: string;
  readonly functionResponse?: { readonly name?: string; readonly response?: unknown };
}

/**
 * Google's Gemini API, as Antigravity calls it with a key: one function call a turn, then
 * "finished". An MCP tool is declared under a name the program makes from the server's and the
 * tool's, so a step names the end of it.
 */
export const geminiStandIn = async (steps: ReadonlyArray<Step>): Promise<StandIn> => {
  const { server, port, written, authorizations } = await listen((_url, body, response) => {
    const asked = parse<{
      contents?: ReadonlyArray<{ parts?: ReadonlyArray<GeminiPart> }>;
      tools?: ReadonlyArray<{ functionDeclarations?: ReadonlyArray<{ name: string }> }>;
    }>(body);
    const answered = (asked.contents ?? []).flatMap((content) =>
      (content.parts ?? []).filter((part) => part.functionResponse !== undefined),
    );
    answered.forEach((part, at) => {
      const step = steps[at];
      const response = part.functionResponse?.response as
        | { readonly output?: unknown; readonly error?: unknown }
        | undefined;
      if (step !== undefined) {
        step.result =
          typeof response?.output === "string"
            ? response.output
            : typeof response?.error === "string"
              ? response.error
              : textOf(response);
      }
    });
    const declared = (asked.tools ?? []).flatMap((tool) =>
      (tool.functionDeclarations ?? []).map((declaration) => declaration.name),
    );
    const next = declared.length === 0 ? undefined : steps[answered.length];
    const name =
      next === undefined
        ? undefined
        : (declared.find((each) => each === next.tool) ??
          declared.find((each) => each.endsWith(next.tool)) ??
          next.tool);
    const part =
      next === undefined || name === undefined
        ? { text: "finished" }
        : { functionCall: { name, args: next.input } };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      `data: ${JSON.stringify({
        candidates: [{ content: { role: "model", parts: [part] }, finishReason: "STOP", index: 0 }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
      })}\r\n\r\n`,
    );
  });
  return { url: `http://127.0.0.1:${port}`, port, written, authorizations, close: closing(server) };
};
