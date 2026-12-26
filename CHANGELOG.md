# Changelog: the web app and the computer app

The server's changes are in [harness](https://github.com/Airanis/harness/blob/main/CHANGELOG.md).

## Not released yet

- Settings, Backup: one encrypted file of your whole account on the server, and back (server to come).
- Assistants: instructions, tools and ideas to start with, for one kind of help. Start a chat with one, share it with
  people of the server, or send it as a file; what it is told can always be read first. An assistant can have its own
  memory and documents, apart from your other chats.
- Connections: a list of known services to connect to (Notion, Todoist, Jira, GitLab, Kiwi.com…), beside any other by its
  address. GitHub, with a key you make there.
- Computer app: a clearer first window; finds an Ollama running on the computer and offers its models; packages for macOS
  prepared. Releases must now be signed (Windows, macOS).
- Settings, This server: its state (services, disk, last backup, HTTPS certificates, new versions) and what to do when
  something is wrong (server to come).
- With a server whose tools keep collections of pictures (a trainer's datasets, albums…): one more tab in the library. Any
  picture can be added to one, from the viewer or a selection; each has a caption, by hand or by the model; the server's
  own buttons and work in progress show there.
- Closed collections open from their screen, with the passphrase their server asks for.
- A picture, video or document opened from a conversation: swipe, or the arrow keys, for those before and after it. The
  same in the library, the creations and the vault.
- Library, creations and vault: choose several files (long press, Ctrl or Shift and a click, or the button) to attach them to
  a new chat, send them to another app, download them, put them in the vault or delete them.
- Creations of the tools the server calls discreet are hidden until asked for (server to come).
- Videos play in the page: add `media-src 'self' blob:` to your Content-Security-Policy (README).

## 0.2.0

With a server, this version needs the gateway 0.3 and its `[web_session]` (see "Coming from an earlier version" in the
README). Everyone signs in once more.

### Conversations
- Import from ChatGPT and Claude, read in the browser.
- Continue from a message in a new conversation; the first one stays as it was.

### Tools and services
- "/" lists the server's tools and runs one at once, without the model.
- Connections: outside services (MCP servers) you add for yourself, with a key or a sign-in, with a server (when its
  administrator turned it on) or without one. Without a server, a browser only reaches those that allow web pages; the
  computer app reaches the others.
- Without a server: the assistant can write and run code, apart from the app and without network.

### Files and pictures
- Library, creations and vault as thumbnails or as a list.
- Attach a file of the library, the creations or the vault to a message.
- Pictures open full page, to zoom: pinch, wheel, double tap.

### For administrators
- Settings › This server: models, tools, MCP servers for everyone, limits.
- Settings › People: cut someone's access, and give it back.

### Privacy and security
- The page holds no sign-in token any more: the gateway keeps the session.
- The computer app comes with the list of its components.
- GitHub looks for secrets in every commit.

## 0.1.0

First version of the computer app.
