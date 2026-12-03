import { File, Paths } from "expo-file-system";
import { shareAsync } from "expo-sharing";

import { sharedFileName } from "./privacy.logic";

/**
 * Hands a text the computer answered with to the system's share sheet as a file. The file may
 * hold real values, so it lives in the app's own cache only while the sheet is open.
 */
export async function shareTextFile(
  name: string,
  text: string,
  mimeType: string,
): Promise<boolean> {
  const file = new File(Paths.cache, "doedesk-private", sharedFileName(name));
  try {
    file.create({ intermediates: true, overwrite: true });
    file.write(text);
    await shareAsync(file.uri, { mimeType, dialogTitle: name });
    return true;
  } catch {
    return false;
  } finally {
    if (file.exists) file.delete();
  }
}
