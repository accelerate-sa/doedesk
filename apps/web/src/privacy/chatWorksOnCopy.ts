import { createContext } from "react";

/**
 * True below a message box whose chat is Masked or Redacted: its AI works on a de-identified
 * copy, which changes what the permission mode means there.
 */
export const ChatWorksOnCopyContext = createContext(false);
