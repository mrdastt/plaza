Plaza keeps what a chat is doing, what it asks you, what it made and what is left to do in one side panel. Everything belongs to one chat: two chats in one workspace never show each other's.

Plaza has its own tab in the right panel, beside Files and Changes. It is added once per workspace on each device; a tab you close stays closed, and a setting turns this off.

Status: a chat shows what it is doing in one line, a short summary when it ends, and how many of its own tasks are done, in the Plaza panel and on the workspace's sidebar row. A chat without a sidebar row shows it above the message box. In the settings you can also show it there in every chat, in the workspace header or at the bottom of the sidebar.

Questions: a chat asks you a decision with two to four answers and its own pick, and keeps working. The card shows under the chat; your answer reaches the chat as a message. After 24 hours without activity the question closes and the chat's pick stands.

Pins: chats pin the links and files you will want to open again, such as a preview, a pull request or a report. A small pill above the message box counts them and opens the list; they are in the side panel too. Keep a pin so the chat can't remove it, or remove one and undo that. A project can list its own pins in `.paseo/pins.json`.

Tasks: the chat's to-do list and your ideas for it. Add an idea with "Add idea" in the panel, with /idea in the chat, or from the Command Center. "Tell agent" sends an idea to the chat once it finishes what it is doing.

Agent guide: new chats get a few lines that name the parts that are on and how to use them.

Each part has its own switch and turns on or off at once. Install Plaza on each machine whose chats should have it.

Data access: statuses, questions, pins, tasks and ideas are stored on the machine that runs the chat. Plaza sends nothing to outside services, but what a chat reads or writes with Plaza's tools, your answers and the ideas you send it go to that chat's model provider. Plaza also reads `.paseo/pins.json` in a chat's project and Paseo's list of installed plugins, to keep its pins off while the separate Pins plugin is on. If that plugin stored pins on the machine, Plaza copies them once and leaves its files as they are.

Requires Paseo 0.20.3 or later.
