# Changelog

## 0.10.0

- A chat says "Waiting" while something it started still runs, such as a build in the background or another chat. Before, it said "Stopped".
- A chat that crashed or was deleted no longer says "Working" for good, and the sidebar row shows the chat that still works, not a newer finished one.
- Every card of a question shows what you typed, and an answer without a connection says that it waits. If the question closes first, your words stay on screen for five minutes, or go back in the field if the question returns meanwhile. Write to an archived chat within a day, and its open question is back.
- A damaged file no longer locks a chat's tasks, pins, questions or status.
- Tasks: an idea you add counts once and stays with its chat, and Undo can be tried again.
- Long summaries, tasks, links and answers can be read in full, also with large text. Escape closes a task's actions.
- The panel leaves out parts with nothing in them, and a pill opens on what it names. On a phone it opens the side panel.
- A mistake in a project's `.paseo/pins.json` shows in every chat of the project.
- Pin tools use fewer tokens.

## 0.9.1

- Reply to a chat that was done, and it shows as working right away, with the old result first under Earlier. If the chat ends its turn without a new status, the old result comes back.
- Chats are asked to set a new status and a new summary when you reply.

## 0.9.0

- Discard on a question card, beside Skip: it closes the question without a message to the chat, so it costs no turn. The chat hears of it the next time it uses a Plaza tool.

## 0.8.1

- No change in use. A chat opts out of Plaza's parts only with the `plaza.skip` label.

## 0.8.0

- Pins have a small pill of their own above the message box: "3 pins" opens the chat's pins, with Keep, remove and Undo. It shows only while the chat has pins.
- Removing a chat's last pin keeps its Undo.
- Opening a file pin from the popover closes the popover.

## 0.7.0

First public release.

- Everything belongs to one chat. Two chats in one workspace never show each other's status, questions, pins, tasks or ideas, and the counts are the chat's own.
- Plaza keeps a tab in the right panel, beside Files and Changes. It is added once per workspace on each device.
- Status: what each chat is doing in one line, with a summary at the end. It shows in the Plaza panel and on the sidebar row, and above the message box in chats without a row. Folding its card hides only the earlier lines.
- Questions: a chat asks you to decide and keeps working on its own pick. Answer with a tap, in your own words, or skip. After 24 hours without activity a question closes and the chat's pick stands.
- Pins: links and files a chat wants you to open again, with sections, Keep and Undo. A project can list its own in `.paseo/pins.json`.
- Tasks: the chat's to-do list and your ideas, with `/idea` and Tell agent.
- A switch for each part, in the settings and at the foot of the panel.
- `plaza.skip`, `plaza.continues` and `plaza.status` let other plugins work with Plaza.
