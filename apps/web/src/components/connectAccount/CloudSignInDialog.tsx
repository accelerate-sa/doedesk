import { T, useGT } from "gt-react";

import {
  closeCloudSignIn,
  cloudAccountIsOwnSession,
  refreshCloudAccount,
  useCloudSignInOpen,
} from "../../cloud/cloudAccount";
import { setPrivacyStatus, usePrivacyStatus, useSignInOptions } from "../../privacy/privacyClient";
import { CloudSignIn } from "../privacy/PrivacySetup";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { HostedCloudSignIn } from "./HostedCloudSignIn";

/**
 * This computer's DoeDesk Cloud sign-in, the same one Settings shows under Privacy. Mounted only
 * while the dialog is open: reading the sign-in options asks DoeDesk Cloud.
 */
function ServerCloudSignIn({ onSignedIn }: { readonly onSignedIn: () => void }) {
  const gt = useGT();
  const status = usePrivacyStatus();
  const options = useSignInOptions();
  if (status.kind !== "ready") {
    return <Spinner size="md" tone="muted" aria-label={gt("Loading")} />;
  }
  return (
    <CloudSignIn
      options={options}
      // Without an answer just now, the versions in force are not known: none are shown.
      legal={options?.reached === true ? (status.status.legal ?? null) : null}
      onStatus={(next) => {
        setPrivacyStatus(next);
        if (next.accountLabel !== null) {
          void refreshCloudAccount();
          onSignedIn();
        }
      }}
    />
  );
}

/** The one place the app signs in to DoeDesk Cloud for DoeDesk Connect. */
export function CloudSignInDialog() {
  const open = useCloudSignInOpen();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) closeCloudSignIn();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Sign in to DoeDesk</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              One DoeDesk account covers DoeDesk Cloud and DoeDesk Connect. Sign in to reach your
              computers from your other devices.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {open ? (
            cloudAccountIsOwnSession() ? (
              <HostedCloudSignIn onSignedIn={closeCloudSignIn} />
            ) : (
              <ServerCloudSignIn onSignedIn={closeCloudSignIn} />
            )
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
