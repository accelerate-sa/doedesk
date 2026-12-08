import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  isManagedDriverAllowed,
  type EnvironmentId,
} from "@t3tools/contracts";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { claudeNeedsSetup, welcomeGuidesInstance } from "../../onboarding/welcomePage.logic";
import { useManagedPolicy } from "../../state/managedPolicy";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { ClaudeSetupSection } from "../settings/ClaudeSetupSection";
import { Button } from "../ui/button";
import { welcomeSetupFor } from "./ProviderStatusBanner";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

/**
 * What the composer offers while no AI tool can take a message: Claude set up right here, else
 * the Welcome page's setup for a tool it guides, and Settings for every other tool. It unmounts
 * with its notice once a tool is ready.
 */
export function ConnectAiToolActions({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const settings = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.settings,
  );
  const managedPolicy = useManagedPolicy(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [open, setOpen] = useState(false);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const allowed = (providers ?? []).filter((provider) =>
    isManagedDriverAllowed(managedPolicy, provider.driver),
  );
  const offered = allowed.find((provider) => claudeNeedsSetup(provider, settings));
  // The dialog keeps the instance it opened with: once Claude is installed it no longer "needs
  // setup" by the row's rule, but its sign-in is still running in the card.
  const claude =
    providers?.find((provider) => open && provider.instanceId === openedFor) ?? offered;
  // Welcome refuses setup without the manage scope, and guides only its first-class rows.
  const guided =
    claude || !canManageProviders
      ? undefined
      : allowed.find(
          (provider) =>
            welcomeSetupFor(provider) !== null &&
            welcomeGuidesInstance(allowed, provider.instanceId),
        );
  const settingsLink = <Link to="/settings/providers" search={{ environmentId }} />;
  return (
    <>
      {claude && canManageProviders ? (
        <Button
          size="xs"
          onClick={() => {
            setOpenedFor(claude.instanceId);
            setOpen(true);
          }}
        >
          <T>Set up Claude</T>
        </Button>
      ) : guided ? (
        <Button
          size="xs"
          render={
            <Link
              to="/welcome"
              search={{ setup: guided.instanceId }}
              hash={`agents:${environmentId}`}
            />
          }
        >
          {gt`Set up ${{ provider: agentName(guided) }}`}
        </Button>
      ) : null}
      <Button size="xs" variant="ghost" render={settingsLink}>
        {(claude && canManageProviders) || guided ? gt`Other AI tools` : gt`Open Settings`}
      </Button>
      {claude ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                <T>Connect an AI tool</T>
              </DialogTitle>
              <DialogDescription>
                <T>DoeDesk sets Claude up for you. Nothing to type in a terminal.</T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <ClaudeSetupSection
                presentation="onboarding"
                environmentId={environmentId}
                instanceId={claude.instanceId}
                provider={claude}
                enabled={claude.enabled}
                readOnly={!canManageProviders}
                displayName={agentName(claude)}
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}
