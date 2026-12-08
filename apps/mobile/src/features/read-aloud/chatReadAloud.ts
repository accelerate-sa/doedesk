import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ReadAloudSettings } from "@t3tools/contracts";
import { msg } from "gt-react-native";

import { useThreadShell } from "../../state/entities";

export const CLOUD_READ_ALOUD_BLOCKED = msg(
  "Cloud read-aloud is unavailable in Masked and Redacted chats. Use a system voice or a local model in Settings → Voice.",
);

const CLOUD_PROVIDERS: ReadonlySet<ReadAloudSettings["provider"]> = new Set([
  "xai",
  "openrouter",
  "elevenlabs",
]);

/**
 * A hosted voice is sent the reply with its real values, so only an Unmasked chat reads with one.
 * `id` is a reading's id, `environment:chat:message` as the feed builds it; a chat that cannot be
 * found reads as masked.
 */
export function useCloudReadAloudBlocked(id: string, settings: ReadAloudSettings): boolean {
  const [environmentId, threadId] = id.split(":");
  const shell = useThreadShell(
    environmentId && threadId
      ? scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId))
      : null,
  );
  return CLOUD_PROVIDERS.has(settings.provider) && (shell?.privacyMode ?? "masked") !== "unmasked";
}
