import { T } from "gt-react";

import { cn } from "../../lib/utils";

/**
 * Said wherever remote access through DoeDesk Connect is switched on, so the choice is made
 * knowing where the traffic goes.
 */
export function ConnectTransitNotice({ className }: { readonly className?: string }) {
  return (
    <p className={cn("text-xs leading-4.5 text-muted-foreground", className)}>
      <T>
        DoeDesk Connect is optional. While it is on, traffic between your other devices and this
        computer passes through a Cloudflare Tunnel on its way and is never stored there.
        Connections over your local Wi-Fi or Tailscale never touch Cloudflare.
      </T>
    </p>
  );
}
