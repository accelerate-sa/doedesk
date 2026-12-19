# Built-in browser

DoeDesk includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- **Local vs. remote**: On the desktop app, tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).
- **From the terminal**: On Linux hosts, pages that commands in a thread's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using DoeDesk's `preview_*` tools.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts). In **Unmasked** chats, turning this off also stops DoeDesk from enabling [Claude in Chrome](./providers-claude.md#claude-in-chrome) automatically. Your own Claude in Chrome settings, such as `--chrome`, still apply.
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.

## In a Masked or Redacted chat

The Browser panel always shows you the real page. What an agent is given from that page is de-identified first, on the computer the chat runs on, in the chat's own [mode](./privacy.md#choosing-how-a-chat-is-sent):

- **Masked**: names, emails, phone numbers and other personal values reach the agent as stand-ins such as `DOE_PERSON_FBJD2`. That covers the page's text and elements, its title and address, what a script returns, console and network entries, the list of tabs, and the browser's own error messages. When the agent types or selects a stand-in, or opens an address that holds one, the real value goes into the page.
- **Redacted**: the same values reach the agent as `[REDACTED]`. The agent can still read everything else, click, scroll and fill in values that are not personal. It cannot type, select or report a value that was removed. It is told so, and should tell you which step needs you.
- **Unmasked**: the tools answer as written.

Buttons, links and fields keep working when their text is replaced: the agent acts on an element by its reference, not by its words.

**Where a real value is put back.** A stand-in is turned back into its value only where that does not hand a person's details to someone new:

- on the site the value was read from, including its subdomains;
- on a page on your own computer or network: `localhost`, private addresses, names such as `crm.internal` or `nas.local`, and your Tailscale devices.

Anywhere else the agent's action is refused and nothing is typed. A name from your CRM is not put into a search box on an outside site. To enter such a value yourself, click **Take control** and type it. DoeDesk remembers which site showed a value only until it restarts; after that the agent reads the page again first.

**Screenshots.** A screenshot the agent asks for is covered the way attached images are, with a box over each value, and is read twice by your reading service. Without a reading service that can place words, the agent gets no screenshot and works from the page's text. A screenshot the agent saves for you is the covered one.

**Recordings.** An agent cannot record a tab in a Masked or Redacted chat, because a video cannot be checked. Record from the tab's toolbar yourself.

**If a result cannot be checked**, for example because the detection service is unreachable, the agent gets a note that says so, not the result.

**What this does not cover.** A value the detection service does not recognize reaches the agent as written, as it would in any text. A script the agent runs in the page can return a value in a form no detector knows, such as character codes. A file the page downloads is a file on your disk, not changed here. In the chat, a tool call shows what the agent was given and what it wrote: stand-ins or `[REDACTED]`, never the page as you see it.
