# Changelog: the web app and the computer app

The server's changes are in [harness](https://github.com/Airanis/harness/blob/main/CHANGELOG.md).

## Unreleased

- Shortcuts, in Settings: a `/name` of your own stands for a longer text, a command with its options or an ordinary request
  (`/mini the news` for `Summarize in three points: the news`); `{text}` says where what you write goes. The same on all your devices.

## 0.3.0

"Server 0.4" marks what needs version 0.4 of the server. Everything else goes on working with a 0.3 server.

- Attaching from the library: the server's collections (albums, catalogues…) are there too, a tab each next to the documents, the
  creations and the vault; their pictures stay hidden until asked for.
- Thumbnails of the library are back to their full size.
- A picture, full screen or waiting in the message: highlight a part of it with a finger (brush, eraser, undo, zoom), then say what
  should change there; the server's tools change only this part (server 0.4).
- The page of a thing of a catalogue: what you made with it, taken from your creations, comes last (server 0.4).
- A command names a picture of the creations by its reference (`#img-…`): it is the one changed, or what serves as a model ("the hat from
  #img-…"), as the sentence says; one not found is told, nothing is made without it (server 0.4).
- Pictures a tool shows in a grid: a long press on one, then a touch on others, to save them, send them to another app, put them in the
  vault or in a collection of the server; buttons for the next page and the one before, when the tool gives pages.
- Message: what `#` and a word of the server list has a thumbnail each, and a line of help above when there is more to it; a short list shows
  before any letter (people to write to, voices, places…: the server says which).
- Message: after `#` and a word, the favourites that match come first; several things can be named in brackets, `[#word:a, #word:b]`.
- A creation, or a picture of a catalogue, full screen: a button at the top asks for it again in a new chat, its request written in the field.
- Pictures a tool made with only one setting changed (`series`) show as one, with a slider under it, and a button to keep the one shown.
- A picture of a catalogue's page, full screen: a button at the top shows the text that goes with it (what made it), to copy.
- Mini-apps: actions can be round buttons with their own icon (`iconPath`, `row`), under a block's search field (`under`).
- Mini-apps: a button that asks for a file can take several at once (`"several": true`).
- Message: `#` and the word of a tool server (its collections), then two letters, list its things to name in the message.
- Library: a button at the end of the tabs asks the server again for what the open tab shows.
- Library: what a catalogue's server is adding is followed in its tab, until it is there.
- Library: a catalogue whose server sorts it comes under titles, folded, each with how many it holds.
- German, Spanish and Italian, beside English and French, in the app and the computer app. Settings: choose the language.
- During a voice conversation, show the assistant the camera or the screen: only the last few pictures go, with your words, to a
  model of your server or your own Ollama, never to a third party; a bar says so all along and stops it at once; nothing is kept.
- Settings: the size of the text. Everything works with the keyboard and a screen reader: named buttons and fields, focus kept in
  the open window and given back, the answer read once, contrasts, larger targets for a finger, less movement if you ask for it.
- Settings, Backup: one encrypted file of your whole account on the server, and back (server 0.4).
- Assistants: instructions, tools and ideas to start with, for one kind of help. Start a chat with one, share it with
  people of the server, or send it as a file; what it is told can always be read first. An assistant can have its own
  memory and documents, apart from your other chats.
- Connections: a list of known services to connect to (Notion, Todoist, Jira, GitLab, Kiwi.com…), beside any other by its
  address. GitHub, with a key you make there.
- Computer app: a clearer first window; finds an Ollama running on the computer and offers its models; its own
  language files for the five languages. Windows and Linux; the Windows installer is still not signed.
- Settings, This server: its state (services, disk, last backup, HTTPS certificates, new versions) and what to do when
  something is wrong (server 0.4).
- With a server whose tools keep collections of pictures (a trainer's datasets, albums…): one more tab in the library. Any
  picture can be added to one, from the viewer or a selection; each has a caption, by hand or by the model; the server's
  own buttons and work in progress show there.
- The pictures of a collection stay hidden until the eye is touched; a touch on one opens that one alone.
- Closed collections open from their screen, with the passphrase their server asks for.
- Collections a server fills itself (a catalogue) open on the first one, the others a touch away; a touch on a picture opens its
  page: text, link, other pictures.
- A picture, video or document opened from a conversation: swipe, or the arrow keys, for those before and after it. The
  same in the library, the creations and the vault.
- Library, creations and vault: choose several files (long press, Ctrl or Shift and a click, or the button) to attach them to
  a new chat, send them to another app, download them, put them in the vault or delete them.
- Creations of the tools the server calls discreet are hidden until asked for (server 0.4).
- Questions, forms and short messages have a softer look; a question that erases something says so, and the keyboard starts on
  Cancel.
- Videos play in the page: add `media-src 'self' blob:` to your Content-Security-Policy (README).
- Settings, People: invite someone. Their account is made at the sign-in server, as an adult or a child, and the invitation
  can be taken back (server 0.4, with a provider that speaks SCIM 2.0).
- Sealed things: a conversation, a note, a document or something to remember, encrypted in the browser with a key the server
  does not have. The assistant cannot read them any more; undo it to use them again (server 0.4).
- Notifications: Settings lists your devices, what each is told, with or without the content. The computer app and browsers
  without a push service receive them while they run (server 0.4).
- Settings, This server: back up and update from the app, once `airanis.sh care on` was run on the machine; administrators
  are told when something is wrong (server 0.4).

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
