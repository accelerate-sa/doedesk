import { useGT } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

/**
 * Said wherever this phone signs in to or uses DoeDesk Connect, so the choice is made knowing
 * where the traffic goes.
 */
export function ConnectTransitNotice(props: { readonly className?: string }) {
  const gt = useGT();
  return (
    <Text textRole="footnote" className={cn("px-2 text-foreground-muted", props.className)}>
      {gt(
        "DoeDesk Connect is optional. While it is on, traffic between this device and your computers passes through a Cloudflare Tunnel on its way and is never stored there. Connections over your local Wi-Fi or Tailscale never touch Cloudflare.",
      )}
    </Text>
  );
}
