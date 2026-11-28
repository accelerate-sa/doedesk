import type { ProviderDriverKind } from "@t3tools/contracts";

import type { SealAi } from "~/privacy/sealPrompt";
import { getDisplayModelName, type ModelEsque } from "../chat/providerIconUtils";

/** The chat's provider and model as a seal confirmation names them: the model as the picker shows it. */
export const sealAiOf = (
  driver: ProviderDriverKind,
  models: ReadonlyArray<ModelEsque>,
  model: string | null | undefined,
): SealAi => {
  const found = model == null ? undefined : models.find((candidate) => candidate.slug === model);
  return { driver, model: found === undefined ? null : getDisplayModelName(found) };
};
