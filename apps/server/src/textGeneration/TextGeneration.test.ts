import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import type { AppTextMasking } from "@t3tools/provider-core/server/textGeneration";
import * as Effect from "effect/Effect";

import { deidentifiedTitleInput } from "./TextGeneration.ts";

const NAME = "Layla Haddad";
const STAND_IN = "DOE_PERSON_R43U2";

const masking: AppTextMasking = {
  mask: (text) => Promise.resolve(text.replaceAll(NAME, STAND_IN)),
  restore: (value) => JSON.parse(JSON.stringify(value).replaceAll(STAND_IN, NAME)) as typeof value,
};

const input = {
  cwd: "/Users/ada/clients",
  message: `Draft the invoice for ${NAME}`,
  projectTitle: `${NAME} matters`,
  previousTitle: `Invoice: ${NAME}`,
  linkedContext: `Issue #4: ${NAME} asked for a copy`,
  instructions: `Never shorten ${NAME}`,
  forkSource: { title: `About ${NAME}`, history: `user: who is ${NAME}?` },
  attachments: [
    {
      type: "image" as const,
      id: "attachment-1",
      name: `${NAME} passport.png`,
      mimeType: "image/png",
      sizeBytes: 5,
    },
  ],
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "haiku" },
};

describe("deidentifiedTitleInput", () => {
  it.effect("hands a provider no text of the person's as written, and no image", () =>
    Effect.gen(function* () {
      const handed = yield* deidentifiedTitleInput(input, masking);

      expect(JSON.stringify(handed)).not.toContain(NAME);
      expect(handed).toMatchObject({
        // The folder is where the program would start; the runner starts it elsewhere.
        deidentified: true,
        message: `Draft the invoice for ${STAND_IN}\n\nAttached: ${STAND_IN} passport.png`,
        projectTitle: `${STAND_IN} matters`,
        previousTitle: `Invoice: ${STAND_IN}`,
        linkedContext: `Issue #4: ${STAND_IN} asked for a copy`,
        instructions: `Never shorten ${STAND_IN}`,
        forkSource: { title: `About ${STAND_IN}`, history: `user: who is ${STAND_IN}?` },
      });
      // The picture itself is not handed over: nothing here can de-identify it.
      expect("attachments" in handed).toBe(false);
      // What the provider answers is given back to the person with the value in place.
      expect(masking.restore({ title: `Invoice for ${STAND_IN}` })).toEqual({
        title: `Invoice for ${NAME}`,
      });
    }),
  );

  it.effect("hands nothing over when a text cannot be checked", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        deidentifiedTitleInput(input, {
          ...masking,
          mask: () =>
            Promise.reject(new Error("DoeDesk did not send this. Detection is unreachable.")),
        }),
      );
      expect(refused.operation).toBe("generateThreadTitle");
      expect(refused.detail).toBe("DoeDesk did not send this. Detection is unreachable.");
      expect(refused.detail).not.toContain(NAME);
    }),
  );
});
