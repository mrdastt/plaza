Plaza adds a side panel that shows what a chat is doing, what it asks you, what it made and what is left to do. Everything belongs to one chat, so two chats in one workspace never show each other's.

## Setup

Install it on each machine whose chats should have it, then start a new chat: chats get Plaza's tools when they open. Plaza has its own tab in the right panel, beside Files and Changes. It needs no account, token or external tool, and Paseo 0.20.3 or later.

## What it does

- **Status.** A chat says what it is doing in one line and leaves a short summary when it is done. Reply, and it shows as working again; while something it started still runs, it says Waiting. You see it on the workspace's row in the sidebar and in the panel, with how many of the chat's tasks are done.
- **Questions.** When a decision is yours, the chat asks with two to four answers and keeps working on its own pick. Tap an answer, write your own, skip or discard. Your answer or skip reaches the chat as a message; a discard sends none.
- **Pins.** Chats pin the links and files you will want to open again, such as a preview, a pull request or a report. A small pill above the message box opens the list. Keep a pin, and the chat can't remove it.
- **Tasks and ideas.** The chat's to-do list, with your own ideas under it. Add one while the chat works, and **Tell agent** sends it once the chat finishes what it is doing.
- **Phone.** All of it works in the mobile app.

## Settings

Each part has its own switch and turns on or off at once, with its data kept. You can also choose where the status shows, whether Plaza keeps its tab in the right panel, and whether a new question opens it. **Agent guide** adds a few lines to new chats that say how to use the parts that are on.

A project can list its own pins in `.paseo/pins.json`, and they show in all of its chats.

## Data access

Plaza keeps statuses, questions, pins, tasks and ideas on the machine that runs the chat, and sends nothing to outside services. It does not read your messages. What a chat reads or writes with Plaza's tools, your answers and the ideas you send go to that chat's model provider, like the rest of the chat.

It also reads `.paseo/pins.json` in the chat's project and Paseo's list of installed plugins, to keep its own pins off while the separate Pins plugin is on. If that plugin stored pins on the machine, Plaza copies them once and leaves its files as they are.

## Limits

- A chat that was open before you installed Plaza doesn't have its tools. Start a new one.
- A question closes after 24 hours without activity in the chat, and the chat stays with its pick.
