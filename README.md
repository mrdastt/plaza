# Plaza

A side panel for [Paseo](https://paseo.sh) that shows what a chat is doing, what it asks you, what it made and what is left to do.

<a href="https://cdn.jsdelivr.net/gh/mrdastt/plaza@6767cf534524db95e1dab4eff51acb4bf121cd8d/plaza.mp4"><img src="assets/cover.png" width="820" alt="Know what every chat is doing: workspaces with a status under each name, a chat with a question, and the Plaza panel beside it"></a>

[Watch the 30-second video](https://cdn.jsdelivr.net/gh/mrdastt/plaza@6767cf534524db95e1dab4eff51acb4bf121cd8d/plaza.mp4)

## Get started

1. Install it on **each machine** whose chats should have it:

   ```bash
   paseo plugin add mrdastt/plaza
   ```

2. Start a new chat. Chats get Plaza's tools when they open, so one that is already open doesn't have them yet.
3. Plaza has its own tab in the right panel, beside Files and Changes. If you closed it, choose **Open Plaza** in the Command Center, or pick Plaza from the **+** menu there.
4. Try it: ask the chat to do a job in a few steps, add them as tasks and pin what it makes.

Each machine keeps its own data and settings. Chats on a machine without Plaza work as before. Plaza needs Paseo 0.20.3 or later, on the machine and in the app.

If the registry's Pins plugin is on, Plaza's Pins stays off until you turn that plugin off.

## Features

Everything belongs to one chat: its status, its questions, its pins, its tasks and your ideas for it. Two chats in one workspace never show each other's. A new chat starts empty.

### Status

Each chat says what it is doing in one line, and leaves a short summary when it is done. The bar under it counts the chat's own tasks. Folding the card keeps the line and the bar, and hides only the earlier lines. When you reply to a chat that was done, it shows as working again, and its old result waits under Earlier. When its turn is over but something it started still runs, such as a long build, it says Waiting. The workspace's row in the sidebar shows the chat that is still working, or else the newest status. A chat in a workspace without a row shows its status above the message box.

<img src="assets/status.png" width="640" alt="Workspaces in Paseo's sidebar, each with a short status under its name">

### Questions

When a decision is yours, the chat asks and keeps working on its own pick. Tap an answer, write your own, or skip. Your answer goes to the chat as a message, after what it is doing now. Discard closes the question without a message; the chat hears of it the next time it uses a Plaza tool. A question closes by itself after 24 hours without activity in the chat, and the chat stays with its pick. If it closes while you type, your words stay on screen for five minutes.

<img src="assets/questions.png" width="640" alt="A question card under a chat, with three answers, a field for your own words and Skip">

### Pins

Chats pin the links and files you will want to open again: a preview, a pull request, a report. You can also just ask: "pin the preview". A small pill above the message box ("3 pins") opens the list, and the Plaza panel has it too.

<img src="assets/pins.png" width="640" alt="The pins pill above the message box with its list open: links and files in sections">

- **Keep** (the pin icon) stops the chat from removing a pin.
- **×** removes one, and **Undo** brings it back for a few seconds.

A project can bring its own pins in `.paseo/pins.json`. They show in every chat of that project:

```json
{
  "version": 1,
  "sections": [{ "key": "docs", "title": "Docs" }],
  "pins": [
    { "key": "staging", "title": "Staging site", "url": "https://staging.example.com", "type": "app" },
    { "key": "setup", "title": "Setup guide", "path": "docs/setup.md", "type": "docs", "section": "docs" }
  ]
}
```

A pin has a `url` or a `path`. `type` picks its icon: `app`, `review`, `docs`, `example`, `artifact` or `link`.

### Tasks

The list has this chat's tasks first, then your ideas. Tap a task to rename it, move it or remove it. If you change the chat's task, the chat is told and your change stays.

<img src="assets/tasks.png" width="640" alt="The Tasks card with the chat's tasks and an idea that Tell agent can send">

Have an idea while a chat works? Choose **Add idea**, or type `/idea` and the idea in the chat. **Tell agent** sends it to the chat once it finishes what it is doing.

### Phone

<img src="assets/phone.png" width="640" alt="Two phones: the workspaces with their statuses, and a chat with a question card at its end">

## Settings

Settings > Plugins > Plaza has a switch for each part. Turning one off takes away its tools and its place on screen at once, and keeps its data. You can also choose:

- where the status shows: on the sidebar row, above the message box (always, or only when there is no sidebar row), in the workspace header, or at the bottom of the sidebar
- whether Plaza keeps a tab in the right panel. It is added once per workspace on each device, so a tab you close stays closed
- whether the panel opens when a chat asks a question
- whether a project's own pins show

**Agent guide** adds a few lines to new chats that explain the parts that are on. Chats use Plaza much less without it.

## For plugin authors

**Read a chat's status.** Plaza writes `plaza.status` to the metadata of the workspace (the chat that still works, or else the newest status) and of each chat:

```json
{ "text": "Running the tests", "state": "working", "updatedAt": "2026-01-15T10:00:00.000Z" }
```

`state` is `working`, `done` or `stopped`. While a done chat runs a new turn and has not set a status yet, it is `working` with the text "Working". `waitingOn` is there only while the chat's turn is over and work it started still runs: how many things it waits for. `state` is then still `working`. The key is `null` when there is no status.

**Keep Plaza out of a chat.** If your plugin starts chats, set the label `plaza.skip` on them. The value is `all`, or a comma list of `status`, `questions`, `pins`, `tasks` and `guide`, such as `questions,pins`. The chat gets no tools and no guide line for those parts, and the panel hides them while that chat is in view. An empty value skips nothing. A chat started by another agent never gets the questions tool.

**Carry a chat's things over.** If your plugin replaces a chat with a new one that goes on with the same work, set the label `plaza.continues` on the new chat, with the old chat's id as its value. Plaza moves the old chat's pins, tasks and open questions to the new one, once, after the old chat is archived.

## Privacy

Plaza sends nothing to outside services. It has no analytics and starts no other programs.

**It reads:**

- through Paseo: each chat's id, title, workspace and labels, when a turn starts or ends, whether work it started still runs, and the workspace's folder. It does not read your messages.
- `.paseo/pins.json` in a workspace's folder
- `config.json` in Paseo's home folder and the id in each plugin's manifest, to see whether the registry's Pins plugin is on
- that plugin's pins in `~/.local/share/paseo-pins`, once, to copy them over

**It writes:**

- statuses, questions, pins and tasks to `plugin-data/plaza/` in Paseo's home folder on that machine, and your settings to `plugin-settings/plaza/`
- the `plaza.status` metadata
- which parts you folded, to the app's own storage on web and desktop, and which workspaces got their Plaza tab, to the app's settings for the plugin on that device
- your answers and the ideas you send with Tell agent, to the chat as messages

A question also sends a notification through Paseo, with the chat's title and the question. What a chat reads with Plaza's tools, such as its task list, goes to that chat's model provider like the rest of the chat.

## Development

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
```

To try a local copy, run `paseo plugin install <folder>`, and `paseo plugin reload plaza` after a change.
