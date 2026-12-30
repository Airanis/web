# Airanis Web

**Use it now** (trial version):

- **In a browser**: [app.airanis.org](https://app.airanis.org/) (without a server)
- **Windows**: [installer](https://github.com/Airanis/web/releases/download/desktop-v0.4.0/airanis-desktop-0.4.0-x64.exe) (not signed: More info › Run anyway)
- **Debian, Ubuntu**: [.deb package](https://github.com/Airanis/web/releases/download/desktop-v0.4.0/airanis-desktop-0.4.0-amd64.deb)
- **Other Linux**: [archive](https://github.com/Airanis/web/releases/download/desktop-v0.4.0/airanis-desktop-0.4.0-x64.tar.gz)

[All versions and checksums](https://github.com/Airanis/web/releases) · [Guide](https://airanis.org/install-web.html) · [Guide en français](https://airanis.org/fr/installer-web.html)

The web app of an Airanis server: an installable PWA that talks to the [Airanis Gateway](https://github.com/airanis/gateway)
like the Android app does. Plain HTML, CSS and JavaScript modules: no build step, no dependency, nothing loaded from
another site.

Apache-2.0. Part of [Airanis](https://github.com/airanis).

## What it does

- **Sign-in with OpenID Connect**: authorization code with PKCE (S256), as a public client (no secret in a web page).
  Only the ID token goes to the gateway; the session is renewed with the refresh token, one renewal at a time across
  tabs (providers such as Authelia revoke the session when a rotated refresh token is replayed).
- **The chat**: streamed answers in Markdown, stop, answer again, copy; the widgets and files tools give under each
  answer, the tools called. If the connection drops, the answer the harness kept is read back. Conversations are the
  store's (kind `conversation`), the same as on the phone; a project's conversation keeps its memory and instructions.
  **Attachments** (button, drag and drop, paste): pictures go to the model; text files, and the text the harness reads
  in a PDF or an office document (`POST /extract`), go with the message as `<document>` blocks; long texts, sounds,
  videos and scanned PDFs go whole to the tools. The button also takes a file of the library, the creations or the
  vault. The model, personal instructions, deep thinking and the position
  (the browser's, or a usual place) are chosen in Settings.
- **Commands**: "/" and the first letters list the server's tools; the one chosen runs at once, without the model, on the text
  written, `option=value` and the file attached (else the latest one of the conversation that suits).
- **Shortcuts** (Settings; not for a child): a `/name` of your own stands for a longer text, a command with its options or an ordinary
  request; `{text}` says where what you write goes, else it goes at the end. The app writes it out before sending; kept in the store
  (kind `preference`), the same on the phone.
- **Projects**: their conversations, sub-projects, library; created and edited here (name, instructions, parent,
  colour, deep thinking, pinned, archived).
- **Sharing**: a conversation (the share button) or a project with people or a group of the server; everyone reads and
  writes in it, new messages show within seconds, and two people writing at once lose nothing. `@Name` notifies someone; a
  message that starts with `@Name` is for that person, the assistant does not answer it. A shared conversation never uses
  a personal memory (a project keeps its own, for its owner).
- **People** (Settings, administrators only): who has signed in, their profile, groups and devices; groups to share with
  are made, renamed and filled here.
- **Library**: documents read into memory (their passages indexed in the project's or the chat memory, so the
  assistant finds them), the creations of the tools, and the **vault** (encrypted files, opened with a code). Shown as thumbnails (pictures, the
  first lines of a text; other files by their type) or as a list (`js/gallery.js`).
- **Tasks** (by category, folded, a colour each, checklists), **notes** (saved while typing) and the **calendar**
  (four weeks, repeating events expanded by the harness, events added and edited).
- **Mini-apps**: those described without code (`config.blocks`): blocks filled by a tool or a question, kept in the
  browser and refreshed when due, tabs, search fields with chips and filters, actions, pages, "Talk about it"; their
  `local` blocks are drawn by the browser (metronome, tuner, recorder). Web mini-apps (`config.url`) open in a frame;
  a gateway path goes with the person's sign-in (the session cookie). Native mini-apps of the Android app are left out. Mini-apps can be hidden in Settings.
- **Import** (Settings, local mode too): the zip ChatGPT or Claude gives with one's data, read in the browser (`js/import.js`).
- **This server** (Settings, administrators only): the models and their download, who may use each group of tools, MCP
  servers for everyone, the limits. Needs a harness and a gateway that offer it (`js/server.js`).
- **Connections** (Settings, when the harness has `[connections]` on): MCP servers a person adds for themselves, with a key
  or a sign-in on the service's own page.
- **Continue from a message**: a copy of the conversation up to it goes on by itself, the first one stays as it was.
- **Cutting someone's access** (Settings › People, administrators): at once on all their devices, and given back the same way.
- **Notifications**: reminders, finished work, messages, mentions and, for administrators, the server's state; a touch opens
  the conversation. By Web Push (the store's `[push]` with a VAPID key), else as long as the page is open. Settings lists the
  person's devices: what each is told, with or without the content.
- **Sealed** (Library): a conversation, a note, a document or something to remember, encrypted in the browser with a key the
  server does not have (`js/seal.js`; format in the store's README). The assistant cannot read it any more, unless a file is
  attached to a chat or a memory joined to the messages. Not for children's accounts: a lost passphrase is lost for good.
- **Settings › Usage**: the harness's usage log (summary, each tool, mini-apps, accounts for administrators).
- **Widgets**: markdown, list, stats, chart (bars, lines), table, gallery, file (download); any other type is shown as
  its data.

## Local mode

With `"local": true` in `config.json`, the app needs no server of its own: no sign-in, and the conversations, projects,
tasks, notes, calendar (repeating events expanded in the browser) and memory are kept in this browser (IndexedDB). The
model is a third-party API the browser calls itself, set in Settings: an OpenAI-compatible one (`…/v1`, the model
may stay empty: the first one it lists) or Claude's. It must answer CORS for the app's origin (OpenAI and Claude do).

- **Anonymized**: before a request leaves, e-mails, phone numbers, IBANs, cards, identity numbers, addresses, IPs,
  positions and links become tokens (`EMAIL_1`…), put back in the answer as it streams (the rules of
  `anonymize/rules.json`, shared with the Android app; names and places need a recognizer, which only the Android app
  runs). Under each answer, a button shows what left, as it left; Settings list the last 100 requests.
- **Tools**: memory, tasks, notes, calendar (on this browser's data), and Wikipedia, Open-Meteo weather and a SearXNG
  search if one is set. The web tools get the arguments anonymized: a hidden value is never sent out.
- **Outside services** (Settings › Connections): MCP servers over streamable HTTP, called by the browser itself (`js/mcp.js`),
  with a key or a sign-in (OAuth with PKCE, back on `connected.html`). What the anonymizer hid is refused to them unless
  the person allows it for that service. A page only reaches the servers that answer CORS; the desktop app reaches the others.
- **Code**: the assistant writes JavaScript for exact calculations or to go through the conversation's files; `run.html` runs it
  in a frame of no site, without network, ten seconds at most (Settings turns it off). After a change in that file, run
  `tools/run-hash.py`. A Content-Security-Policy set by your server must let it run: `worker-src blob:` and its script's hash
  (written at the top of the file) in `script-src`, for `run.html`.
- **Learning**: after each answer, the lasting facts it told are kept in the memory (can be turned off).
- The API key is encrypted with a key the browser made and cannot give out (WebCrypto). The connection uses the
  browser's TLS: post-quantum with the servers that offer it, which a page cannot require.

Not in local mode: the library, mini-apps, vault, notifications and usage (they live on a server).

### Publishing it for others

The app in local mode is a static site: whoever opens it uses their own key, and nothing passes through its host but
the files. `tools/build-pages.sh <folder> [domain]` makes that site from the last commit (local mode, a strict
Content-Security-Policy in the page); `tools/publish-pages.sh <domain>` puts it on the `gh-pages` branch, for GitHub
Pages. Give it an origin of its own (a subdomain): the browser keeps keys and conversations per origin.

## On the computer

`desktop/` makes an app of it for Linux and Windows (Electron), published on the [releases page](https://github.com/Airanis/web/releases)
(tags `desktop-v…`, built by GitHub). The first window asks how to use it:

- **with your server**: a window on the server's own web app, always at its version, signed in as in a browser;
- **without a server**: the web app's files, inside the app, in local mode. It calls any API, even one that does not answer
  CORS, and an `http://` address of the home network: an Ollama needs no `OLLAMA_ORIGINS`.

It has its icon near the clock, stays there when the window is closed, comes back with Ctrl+Alt+Space, and can start with
the computer; the File menu turns each of these off. The pages cannot reach the computer (sandboxed, no Node.js, no
preload); links open in the browser. It asks for nothing by itself: no telemetry, no spelling dictionaries, no search for new
versions (Help › Versions opens the page). Signing in to an outside service opens the browser, which comes back to
`http://127.0.0.1:47813/connected`, listened to on this computer only while it is waited for. The server's notifications
reach it while it runs, its window closed included. The files are not signed: Windows
shows a warning at the installation.

```bash
cd desktop && npm ci && bash prepare.sh   # DRAFT=1: with the changes not committed yet
npx install-electron && npm start         # try it
npm run dist                              # the packages, in dist/
node test/run.mjs out dist/linux-unpacked/airanis    # end-to-end test (needs a display, or xvfb-run)
node test/notify.mjs python3 ../../store npx electron .    # notifications, against the store
```

## Install

1. Serve these files (any static server), and the gateway **on the same site**, e.g. under `/airanis/`: the sign-in is a
   cookie of that site.
2. Copy `config.example.json` to `config.json` and set:
   - `gateway`: where the gateway answers on the site (`/airanis`);
   - `memoryName`: the user's chat memory (as the Android app's `memory.name`);
   - `name`, `welcome` (text, or `{"en": …, "fr": …}`), `lang` (`en`, `fr`; empty: the browser's).
3. At the provider, a client with PKCE required, the redirect URI `https://<site>/` (the app's folder, exactly), the
   scopes `openid profile email groups offline_access` and the grants `authorization_code` and `refresh_token`.
4. In the gateway's `gateway.toml`: the client id in `[oidc] audiences`, and `[web_session] url = "https://<site>/"`.
5. Replace `manifest.webmanifest` and `icons/` with your own name and icons if you like.

**Coming from an earlier version** (0.2 of the gateway or before): update the gateway first and set `[web_session]`. Everyone
signs in once more. `oidc` and `profiles` in `config.json` are not read any more, the provider's CORS setting for its token
endpoint and its address in `connect-src` can go.

### Authelia

```yaml
identity_providers:
  oidc:
    clients:
      - client_id: 'airanis-web'
        client_name: 'Airanis Web'
        public: true
        authorization_policy: 'two_factor'
        require_pkce: true
        pkce_challenge_method: 'S256'
        redirect_uris: ['https://app.example.org/']
        scopes: ['openid', 'profile', 'email', 'groups', 'offline_access']
        response_types: ['code']
        grant_types: ['authorization_code', 'refresh_token']
        token_endpoint_auth_method: 'none'
```

### Caddy

```caddy
app.example.org {
    handle_path /airanis/* {
        reverse_proxy 127.0.0.1:8780 {
            transport http {
                read_timeout 7200s
            }
        }
    }
    handle {
        header Content-Security-Policy "default-src 'self'; connect-src 'self'; img-src 'self' blob: data: https:; media-src 'self' blob:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        header Cache-Control no-cache          # small files, checked again each time: an update shows at once
        root * /srv/airanis-web
        file_server
    }
}
```

## Security

- Every text from the server is put in the page as text; the Markdown renderer escapes everything before adding its
  own tags, and links keep to `http(s)` and `mailto`. Serve it with a strict Content-Security-Policy (above).
- No token is ever in the page: the gateway keeps them, the browser holds a session cookie no script can read (`HttpOnly`,
  `Secure`, `SameSite=Strict`). What local storage says of the person (name, profile, groups) only draws the interface.
- The service worker caches the app's own files only, never what the gateway answers.
- A web mini-app under the gateway runs with the app's origin (no sandbox): publish only pages you trust.

## Changelog

What changed in each version: [CHANGELOG.md](CHANGELOG.md).

## Disclaimer

Airanis is free software made by an individual, provided "as is", without warranty of any kind, as its
[license](LICENSE) states (sections 7 and 8). You run it, and you are responsible for how you use it.

- **An AI can be wrong.** Check important information, above all medical, legal or financial. Never rely on it in an
  emergency.
- **Third-party APIs.** With one, your messages go to that provider, under its terms and at your expense, with your own
  API key. Anonymization reduces what is sent; it is not infallible. The `child` profile is refused when the model is a
  third-party API.
- **Not affiliated.** Names such as Claude, Anthropic, OpenAI, Google or Android belong to their owners and are cited
  only to describe compatibility. Airanis is neither affiliated with nor endorsed by them.

Privacy: <https://airanis.org/legal.html#app-privacy>.

## License

Apache License 2.0, see `LICENSE` and `NOTICE`.
Copyright 2026 Vincent (airanis.org).

## End-to-end test

`tools/e2e/run.py` plays three people in a real browser (Playwright) against the real store and a stand-in for the
assistant (`tools/stand.py` of the [store](https://github.com/Airanis/store), checked out beside this repository).
`tools/e2e/commands.py` checks the "/" commands in the same way, `picks.py` choosing pictures in a grid, `seal.py` what is sealed, `devices.py` notifications without a
push service and the server's care.
