import { T } from "gt-react";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <p className="text-xs text-muted-foreground">
        <T>
          Install the DoeDesk desktop app on that computer, then run this command in a terminal:
        </T>
      </p>
      <CommandBlock command={command} />
    </div>
  );
}
