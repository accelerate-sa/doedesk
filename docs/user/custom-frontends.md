# Custom frontends on desktop

Use a different build of the DoeDesk interface in your desktop app. Switching reloads the window, so save any unsent work first. Your servers and running agents keep working.

> **Only use code you trust.** A custom frontend has your desktop permissions. It can read conversations, see original text and files before they are checked, access connected computers and run commands. Masked and Redacted chats cannot protect you from a malicious interface. This applies to future edits by other people or agents, too. See the [DoeDesk terms](https://doedesk.com/terms).

## Choose a frontend

1. Turn on **Settings → General → Developer mode**.
2. Choose **View → Use Custom Frontend…** in the desktop menu. On Windows and Linux, press **Alt** to show the menu.
3. Choose a compatible build or development server:
   - **Built files:** Choose **Browse…** or paste the absolute path to the folder containing `index.html`, usually `apps/web/dist`. DoeDesk reloads when the build changes.
   - **Live edits:** From the root of a compatible DoeDesk checkout, run `vp run dev:web`. Paste the local server's root URL without a path, pairing code or query string. This option requires DoeDesk's Vite plugin. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset so the desktop app supplies the server address.
4. Check the source. For a remote development server, compare the fingerprint with the one printed in its terminal. Cancel if they differ. Choose **Trust and Use** only if you trust the source.

DoeDesk remembers your choice on this device. Use a build that matches your desktop version: a newer interface may expect features that your app or servers do not support yet.

## Switch back or recover

Choose **View → Restore Bundled Frontend** (**Restore Default Frontend** in a development build). This clears your saved choice. The desktop app owns the menu, so you can use it even if the page is blank or you turned Developer mode off.

If your saved build is missing or the server's identity changes at startup, DoeDesk opens its bundled interface. Once the source is available, reopen **View → Use Custom Frontend…**, check the details and confirm your choice again.
