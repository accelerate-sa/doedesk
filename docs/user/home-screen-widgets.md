# Home Screen widgets

> Preview for experimental mobile builds only. The regular DoeDesk phone app cannot place widgets yet. A compatible build and a server started with `T3CODE_FEATURE_FLAGS=home_widgets` are both required. Keep confidential information off your Home Screen.

Ask any agent to make a widget for your phone, such as "a checklist for my weekly review" or "a scoreboard for tonight's game". The agent gathers the data and lays it out as text, gauges and checklists. You then place it on your iOS or Android Home Screen with the DoeDesk app.

## Add a widget

1. In a chat, describe the widget you want. The agent saves it to that environment.
2. On your phone, open that chat in DoeDesk. The widget shows up as a card in the conversation.
3. Tap **Add to Home Screen**. On Android, confirm, and the widget lands on your Home Screen already showing it. If your launcher can't place widgets for apps, follow the steps the app shows instead. On iOS, which doesn't let apps place widgets, follow the steps it shows: add the **Custom Widget** from DoeDesk, then edit it and pick your widget by title.

You can also add any widget from **Settings → Home Screen widgets** in the app. The web and desktop apps show the card, but only the phone app can place it.

Tapping a widget opens the chat that made it.

## Buttons, checklists and counters

Ask for interactive pieces and the agent adds them:

- **Buttons** open a web page, send a message to the chat that made the widget (handy for "Refresh"), or run one of your scheduled tasks. A button that messages an agent or runs a task opens DoeDesk to do it.
- **Checklists** you can tick off and **counters** with − and + change right on your Home Screen, without opening the app. DoeDesk sends the changes to your machine the next time it syncs, so the agent sees them too.

If the agent rewrites a widget before your taps reach it, your taps still apply to any item or counter that keeps its name and its place in the widget. Taps on ones the agent removed, renamed or moved are skipped.

## Keep it up to date

A widget shows what the agent last wrote. To refresh it on a schedule, ask for that too, for example "update this widget every morning at 8": the agent sets up a [scheduled task](./project-settings.md) that rewrites it. Your phone picks up changes when the DoeDesk app syncs with that environment.

## Remove a widget

Remove it from your Home Screen as usual. To delete it everywhere, open **Settings → Home Screen widgets** in the mobile app, or ask an agent to delete it.
