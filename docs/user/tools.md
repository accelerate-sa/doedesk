# MCP servers and skills

An MCP server gives your AI tools more to work with: a browser, a calendar, your company's
systems. DoeDesk adds the servers you list to the chats on a computer, and can hide skills from
your AI tools.

**Settings → Tools** is there for everyone. It does not need Developer mode, and neither does
the MCP gateway in **Settings → Labs**.

## Confidential chats

The servers you add run in **Unmasked** chats only. They are **off in Masked and Redacted
chats**: a server you added sits outside the chat's copy of your files, and would be sent
whatever your AI passes it. DoeDesk's own tools stay on in every chat. See
[Privacy](./privacy.md).

## Add a server

Add, edit and remove servers in **Settings → Tools**, or ask your AI to add one: it asks you for
any key in a private card. Either way, a value marked **Secret** goes to DoeDesk's secret store,
never into `settings.json`. You can also edit the computer's
`~/.doedesk/userdata/settings.json` yourself. DoeDesk reads the file as soon as it is saved, and
chats get the change the next time their AI tool starts.

**Found in your agents** in **Settings → Tools** lists the servers your AI tools already load
from their own config files on that computer. **Add** copies one into DoeDesk's list, so every
AI tool gets it. `${NAME}` references come along; keys and other values written into the AI
tool's config do not, so the form asks for them again. DoeDesk never changes those files. A
server that signs in with OAuth needs signing in again in DoeDesk.

If the file is not valid JSON or holds a value DoeDesk cannot read, DoeDesk runs on default
settings until the file is fixed. The server log says what it could not read.

## The settings file

Servers go under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only
lowercase letters, digits, `-` and `_`, up to 48 characters. Otherwise the JSON from a server's docs
works as written. Never put a key or token in this file. Name an environment variable instead, as
`${NAME}`, `${NAME:-default}` or `${env:NAME}`:

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

DoeDesk fills in variables when an AI tool starts, from the environment DoeDesk runs in. On
macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works
for the desktop app too. A server that names a variable that isn't set is left out of the chat,
and the server log says which variable.

A key your AI saved shows in the file as an empty value with `"valueRedacted": true`. Leave that
line as it is to keep the key. Keys are stored under the server's name, so after renaming a server,
ask your AI to set its keys again. DoeDesk reads a value you write as written: a key typed into the
file reaches the server as written. Header values and OAuth client secrets show hidden in the app,
and the next settings save moves them to the secret store.

Most servers that sign in with OAuth need nothing more: the first chat that uses one shows
a notice with a **Sign in** button. Some, such as Google's, only accept a client you registered with
them yourself. In Settings → Tools, edit the server and fill in **OAuth client**, or give that
client's ID and secret under `oauth` in the file, the secret as a `${NAME}` variable or saved by your
AI like any other key:

```json
{
  "mcpServers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}"
      }
    }
  }
}
```

With **Settings → Labs → MCP gateway** on, DoeDesk signs in to such servers itself, and every AI
tool that gets your servers reaches them through DoeDesk, which keeps the sign-in out of the AI
tool's config. With it off, only Claude and Codex use `oauth`; Antigravity connects without it.

Set `"enabled": false` on a server to switch it off without removing it. The names `t3-code` and
`t3-code-direct` are taken by DoeDesk's own servers.

These servers come on top of the ones each AI tool loads from its own config, which DoeDesk
never edits. Claude, Codex and Antigravity all get them. Where Antigravity does not support a
server reached by URL, it gets the command ones, plus the servers DoeDesk signed in to through
the MCP gateway.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from the AI tools on the computer. Use each
skill's exact name. Only Claude and Codex apply it; Antigravity has no way to hide one skill, so
it can still use it.

## For one folder

Ask your AI to add a server for one folder only, or to switch one off there. Select the folder
in **Settings → Tools** to see the servers it adds, sign in to or out of one, or remove it. In the
file, `projectSettingsOverrides`, keyed by project id, changes these for one folder:

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the folder, replacing a server of the same name set
for the whole computer. One with only `"enabled"` switches such a server off or on for the
folder. Under `disabledSkills`, `true` hides a skill in the folder and `false` brings back one
hidden for the whole computer.
