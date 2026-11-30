import { useGT, useMessages } from "gt-react";

import {
  providerWords,
  resolveProviderWords,
  stopMaskingWarning,
} from "~/doedesk/providerConnections";
import { closeUnmaskedWarning, useUnmaskedWarning } from "~/privacy/chatPrivacyMode";
import { providerClients } from "../settings/providerDriverMeta";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

/**
 * Asked the first time a person ever chooses Unmasked for a chat, and not again: the server
 * keeps that it was read. Mounted once for the app, so two composers never ask twice.
 */
export function UnmaskedWarningHost() {
  const gt = useGT();
  const resolve = useMessages();
  const warning = useUnmaskedWarning();
  const words =
    warning === null
      ? null
      : providerWords(warning.driver, providerClients.get(warning.driver)?.label ?? warning.driver);
  return (
    <AlertDialog
      open={warning !== null}
      onOpenChange={(open) => {
        if (!open) closeUnmaskedWarning();
      }}
    >
      <AlertDialogPopup>
        {warning === null || words === null ? null : (
          <>
            <AlertDialogHeader>
              <AlertDialogTitle>{gt("Send this chat unmasked?")}</AlertDialogTitle>
              <AlertDialogDescription>{stopMaskingWarning(words, resolve)}</AlertDialogDescription>
              {warning.existingChat ? (
                <AlertDialogDescription>
                  {gt(
                    "Your next message sends this chat's earlier messages again, as written, to {company}.",
                    { company: resolveProviderWords(words, resolve).company },
                  )}
                </AlertDialogDescription>
              ) : null}
              <AlertDialogDescription>
                {gt(
                  "In an Unmasked chat your AI is not confined: it can reach your whole computer, DoeDesk's data folder included. A new chat starts in the mode you used last, so your next one starts unmasked too, except in a folder with sealed files.",
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                {gt("Keep it masked")}
              </AlertDialogClose>
              <Button
                variant="destructive"
                onClick={() => {
                  const { confirm } = warning;
                  closeUnmaskedWarning();
                  confirm();
                }}
              >
                {gt("Switch to Unmasked")}
              </Button>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogPopup>
    </AlertDialog>
  );
}
