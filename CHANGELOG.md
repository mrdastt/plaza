# Changelog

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
