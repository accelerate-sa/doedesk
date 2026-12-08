import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { msg, useGT, useMessages } from "gt-react-native";
import { findErrorTraceId } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { MenuAction } from "@react-native-menu/menu";
import type { EnvironmentId } from "@t3tools/contracts";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { m, type MessageResolver } from "../../i18n/messages";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import { HostRequestsSection } from "./HostRequestsSection";
import {
  deregisterManagedRelayEnvironmentCommand,
  useManagedRelayEnvironments,
} from "./managedRelayState";
import { formatAppDateTime } from "../../lib/dateTimeFormat";

const linkedAtFormatter = {
  format: (date: Date) => formatAppDateTime(date, { dateStyle: "medium" }),
};

function linkedAtLabel(value: string, resolve: MessageResolver): string {
  const linkedAt = new Date(value);
  return Number.isNaN(linkedAt.getTime())
    ? resolve(msg("Link date unavailable"))
    : resolve(msg`Linked ${{ date: linkedAtFormatter.format(linkedAt) }}`);
}

function endpointLabel(
  environment: RelayClientEnvironmentRecord,
  resolve: MessageResolver,
): string {
  return environment.endpoint.providerKind === "cloudflare_tunnel"
    ? resolve(msg("Managed tunnel"))
    : resolve(msg("Activity publishing only"));
}

function confirmDeregister(environment: RelayClientEnvironmentRecord, onConfirm: () => void) {
  const title = m(msg("Deregister server?"));
  const message = m(
    msg`“${{ environment: environment.label }}” will be removed from this account. ${{ product: "DoeDesk Connect" }} access will be revoked, any managed tunnel will be removed, and a host space will become available. Local connections on your devices are not changed.`,
  );
  Dialog.confirm({
    title,
    message,
    confirmText: m(msg("Deregister")),
    destructive: true,
    onConfirm,
  });
}

/**
 * The computers the signed-in account has linked to DoeDesk Connect, with the one thing a phone
 * can do about a link: take it off the account.
 */
export function ConnectComputersSection() {
  const gt = useGT();
  const m = useMessages();
  const environmentsState = useManagedRelayEnvironments();
  const deregisterEnvironment = useAtomCommand(deregisterManagedRelayEnvironmentCommand, {
    reportFailure: false,
  });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refreshAfterMutation, {
    reportFailure: false,
  });
  const [deregisteringEnvironmentId, setDeregisteringEnvironmentId] =
    useState<EnvironmentId | null>(null);
  const mutationPendingRef = useRef(false);
  // Hide cached rows by linkedAt until refresh; re-linking changes linkedAt and restores visibility.
  const [removedEnvironments, setRemovedEnvironments] = useState<{
    readonly accountId: string | null;
    readonly linkedAtById: ReadonlyMap<EnvironmentId, string>;
  }>({ accountId: null, linkedAtById: new Map() });

  const handleDeregister = async (environment: RelayClientEnvironmentRecord) => {
    const accountId = environmentsState.accountId;
    if (!accountId || mutationPendingRef.current) return;

    mutationPendingRef.current = true;
    setDeregisteringEnvironmentId(environment.environmentId);
    const result = await deregisterEnvironment({
      accountId,
      environmentId: environment.environmentId,
    });
    mutationPendingRef.current = false;
    setDeregisteringEnvironmentId(null);

    if (result._tag === "Success") {
      setRemovedEnvironments((current) => {
        const linkedAtById = new Map(current.accountId === accountId ? current.linkedAtById : []);
        linkedAtById.set(environment.environmentId, environment.linkedAt);
        return { accountId, linkedAtById };
      });
      environmentsState.refresh();
      void refreshRelayEnvironments();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;

    const cause = squashAtomCommandFailure(result);
    const message =
      cause instanceof Error
        ? (errorDisplayMessage(cause, m) ?? cause.message)
        : gt`Could not deregister the server.`;
    const traceId = findErrorTraceId(cause);
    console.error("[doedesk-connect] Could not deregister environment", {
      environmentId: environment.environmentId,
      message,
      traceId,
      cause,
    });
    Dialog.alert(
      gt`Could not deregister server`,
      traceId
        ? gt`${{ message }}

Trace ID: ${{ traceId }}`
        : message,
      traceId
        ? [
            {
              text: gt`Copy trace ID`,
              onPress: () => copyTextWithHaptic(traceId, { target: "connection-trace-id" }),
            },
            { text: gt`OK`, style: "cancel" },
          ]
        : undefined,
    );
  };

  const removedEnvironmentLinkedAt =
    removedEnvironments.accountId === environmentsState.accountId
      ? removedEnvironments.linkedAtById
      : new Map<EnvironmentId, string>();
  const environments = (environmentsState.data ?? []).filter(
    (environment) =>
      removedEnvironmentLinkedAt.get(environment.environmentId) !== environment.linkedAt,
  );
  const isInitialLoad =
    !environmentsState.accountId || (environmentsState.data === null && !environmentsState.error);
  const errorTraceId = environmentsState.errorTraceId;
  const environmentMenuActions = [
    {
      id: "deregister",
      title: gt`Deregister`,
      image: "trash",
      attributes: { destructive: true },
    },
  ] satisfies MenuAction[];

  return (
    <>
      <HostRequestsSection />
      <ListSection
        title={gt`Your computers`}
        footer={gt`Connections on this device are managed in Settings.`}
      >
        {environmentsState.error ? (
          <>
            <ListRowLayout
              label={gt`Could not load ${{ product: "DoeDesk Connect" }} computers`}
              description={environmentsState.error}
            />
            {errorTraceId ? (
              <ListActionRow
                label={gt`Copy trace ID`}
                onPress={() => {
                  copyTextWithHaptic(errorTraceId, { target: "connection-trace-id" });
                }}
              />
            ) : null}
          </>
        ) : isInitialLoad ? (
          <ListRowLayout
            label={gt`Loading computers`}
            accessory={<AppActivityIndicator colorClassName="accent-icon" size="small" />}
          />
        ) : environments.length > 0 ? (
          environments.map((environment) => (
            <ListRowLayout
              key={environment.environmentId}
              icon="desktopcomputer"
              label={environment.label}
              description={`${linkedAtLabel(environment.linkedAt, m)} · ${endpointLabel(environment, m)}`}
              accessory={
                deregisteringEnvironmentId === environment.environmentId ? (
                  <AppActivityIndicator colorClassName="accent-icon" size="small" />
                ) : (
                  <View pointerEvents={deregisteringEnvironmentId === null ? "auto" : "none"}>
                    <Menu
                      actions={environmentMenuActions}
                      isAnchoredToRight
                      onPressAction={() =>
                        confirmDeregister(environment, () => void handleDeregister(environment))
                      }
                    >
                      <Pressable
                        accessibilityLabel={gt`Actions for ${{ environment: environment.label }}`}
                        accessibilityRole="button"
                        disabled={deregisteringEnvironmentId !== null}
                        className="size-[30px] items-center justify-center active:opacity-60 disabled:opacity-50"
                      >
                        <View className="rotate-90">
                          <SymbolView
                            name="ellipsis"
                            size={18}
                            tintColorClassName="accent-icon"
                            type="monochrome"
                          />
                        </View>
                      </Pressable>
                    </Menu>
                  </View>
                )
              }
            />
          ))
        ) : (
          <ListRowLayout
            label={gt`No computers linked yet`}
            description={gt`Turn on ${{ product: "DoeDesk Connect" }} in DoeDesk on a computer, under Settings, to reach it from here.`}
          />
        )}
      </ListSection>
    </>
  );
}
