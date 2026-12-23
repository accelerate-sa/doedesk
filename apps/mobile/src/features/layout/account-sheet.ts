import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";

// Apart from the views: the app bar and environment state open the sheet, and the account view uses both.

// iOS shows the account in a sheet of its own: the iPhone Duo's side rail never takes the bars
// of the account view inside a native-stack screen.
export const accountSheetAtom = Atom.make<"closed" | "open" | "closing">("closed").pipe(
  Atom.keepAlive,
);

export const accountSheetPresentedAtom = Atom.make((get) => get(accountSheetAtom) !== "closed");

/** Opens sign-in, or the account profile when signed in. */
export function openAccount() {
  appAtomRegistry.set(accountSheetAtom, "open");
}
