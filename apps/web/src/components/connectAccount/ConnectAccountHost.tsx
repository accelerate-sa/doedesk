import { CloudSignInDialog } from "./CloudSignInDialog";
import { ConnectAccountDialog } from "./T3ConnectAccountPages";

/** The account's dialogs, mounted once beside the routes so any page can open them. */
export default function ConnectAccountHost() {
  return (
    <>
      <CloudSignInDialog />
      <ConnectAccountDialog />
    </>
  );
}
