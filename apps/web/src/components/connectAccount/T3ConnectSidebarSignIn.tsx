import { T, useGT } from "gt-react";
import { CircleUserRoundIcon, LogInIcon } from "lucide-react";

import { openCloudSignIn, useCloudAccount } from "../../cloud/cloudAccount";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { useT3ConnectAccountPage } from "./T3ConnectAccountPages";

export function T3ConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarSignIn />;
}

export function T3ConnectSidebarAvatar() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarAvatar />;
}

function ConfiguredT3ConnectSidebarAvatar() {
  const gt = useGT();
  const { isSignedIn } = useCloudAccount();
  const accountPage = useT3ConnectAccountPage();
  const open = accountPage.open;

  if (!isSignedIn || open === null) return null;

  return (
    <button
      type="button"
      className="mb-1 flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground"
      aria-label={gt("DoeDesk account")}
      onClick={() => open()}
    >
      <CircleUserRoundIcon className="size-5" />
    </button>
  );
}

function ConfiguredT3ConnectSidebarSignIn() {
  const { isLoaded, isSignedIn } = useCloudAccount();

  if (!isLoaded || isSignedIn) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={openCloudSignIn}>
          <LogInIcon />
          <span>
            <T>Sign in to DoeDesk Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
