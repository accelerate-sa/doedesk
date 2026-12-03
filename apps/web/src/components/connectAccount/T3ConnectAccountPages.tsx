import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { Link } from "@tanstack/react-router";
import { ServerIcon, SmartphoneIcon } from "lucide-react";
import { msg, T, useMessages } from "gt-react";

import {
  cloudAccountIsOwnSession,
  signOutOfCloudAccount,
  useCloudAccount,
} from "../../cloud/cloudAccount";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { MobileClientsUserProfilePage } from "./MobileClientsUserProfilePage";
import { T3ConnectUserProfilePage } from "./T3ConnectUserProfilePage";

const T3_CONNECT_ACCOUNT_PAGES = [
  {
    label: "DoeDesk Connect",
    url: "t3-connect",
    icon: <ServerIcon className="size-4" />,
    content: <T3ConnectUserProfilePage />,
  },
  {
    label: msg("Mobile clients"),
    url: "mobile-clients",
    icon: <SmartphoneIcon className="size-4" />,
    content: <MobileClientsUserProfilePage />,
  },
] as const;

export type T3ConnectAccountPageUrl = (typeof T3_CONNECT_ACCOUNT_PAGES)[number]["url"];

const openPageAtom = Atom.make<T3ConnectAccountPageUrl | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("cloud:account-page"),
);

const openAccountPage = (page: T3ConnectAccountPageUrl = "t3-connect") =>
  appAtomRegistry.set(openPageAtom, page);

/** Opens the account's DoeDesk Connect pages. `open` is null while nobody is signed in. */
export function useT3ConnectAccountPage(): {
  readonly open: ((page?: T3ConnectAccountPageUrl) => void) | null;
} {
  const { isSignedIn } = useCloudAccount();
  return { open: isSignedIn ? openAccountPage : null };
}

/** The signed-in account's computers and phones. Mounted once, beside the app's routes. */
export function ConnectAccountDialog() {
  const m = useMessages();
  const account = useCloudAccount();
  const requested = useAtomValue(openPageAtom);
  const page = account.isSignedIn ? requested : null;
  const close = () => appAtomRegistry.set(openPageAtom, null);
  const ownSession = cloudAccountIsOwnSession();
  const current = T3_CONNECT_ACCOUNT_PAGES.find((candidate) => candidate.url === page);

  return (
    <Dialog
      open={current !== undefined}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>DoeDesk account</T>
          </DialogTitle>
          <DialogDescription>
            {account.label === null ? null : <bdi className="text-foreground">{account.label}</bdi>}
            {account.label === null ? null : " · "}
            {ownSession ? (
              <T>Signed in on this browser.</T>
            ) : (
              <T>The DoeDesk Cloud account signed in on this computer.</T>
            )}
          </DialogDescription>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div role="tablist" className="flex flex-wrap gap-1.5">
              {T3_CONNECT_ACCOUNT_PAGES.map((candidate) => (
                <Button
                  key={candidate.url}
                  role="tab"
                  aria-selected={candidate.url === page}
                  size="sm"
                  variant={candidate.url === page ? "secondary" : "ghost"}
                  onClick={() => openAccountPage(candidate.url)}
                >
                  {candidate.icon}
                  {m(candidate.label)}
                </Button>
              ))}
            </div>
            {ownSession ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  close();
                  void signOutOfCloudAccount();
                }}
              >
                <T>Sign out</T>
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                render={<Link to="/settings/privacy" />}
                onClick={close}
              >
                <T>Manage in Privacy</T>
              </Button>
            )}
          </div>
        </DialogHeader>
        <DialogPanel>{current?.content ?? null}</DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
