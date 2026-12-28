# Make the board your own

One optional file changes how your board looks and reads, and holds your own agent presets: `custom/settings.json`,
beside the board's data and outside this repository, so an upgrade or a `git pull` never touches it. Without the file
nothing changes.

## Where the file goes

| How the board runs | The file |
|---|---|
| `./bin/board up` | `~/.config/openboard/custom/settings.json` (`$BOARD_HOME/custom/settings.json` when `BOARD_HOME` is set) |
| Any folder you name | `$BOARD_CUSTOM_DIR/settings.json`; the path must be absolute |

For a local board, put `BOARD_CUSTOM_DIR=/absolute/path` in `local.env` so that `board up` and the background service
use the same folder, then restart the board.

Docker sees no folder of yours until you mount one. Create `docker-compose.override.yml` next to `docker-compose.yml`
and start the board with `docker compose up -d`:

```yaml
services:
  app:
    environment:
      BOARD_CUSTOM_DIR: /custom
    volumes:
      - /absolute/path/to/custom:/custom:ro
```

## Example

Keep only the lines you want. Every field is optional.

```json
{
  "name": "Night Shift",
  "icon": "rocket",
  "theme": { "mode": "auto", "accent": "#7c3aed" },
  "language": "en",
  "timezone": "Europe/Berlin",
  "sections": {
    "order": ["you", "stopped", "doing"],
    "hidden": ["done-before"],
    "names": {
      "doing": "In progress",
      "look": { "en": "To review", "zh": "\u5f85\u9605" }
    }
  },
  "statuses": { "stopped": "Blocked" },
  "notifications": { "events": ["you", "stopped"] }
}
```

Save the file. An open page follows within about ten seconds; reload it for a new language, appearance or browser-tab
icon. No restart is needed.

## Fields

| Field | What it takes |
|---|---|
| `name` | The board's name, up to 40 characters: sidebar, browser tab, sign-in page, desktop alerts and installed app. |
| `icon` | A [Lucide](https://lucide.dev/icons) name such as `"rocket"`, drawn in white on the accent, or a picture as text (below). |
| `theme.accent` | One colour, `#rgb` or `#rrggbb`, for buttons, links and focus rings. Darker and lighter shades are worked out so text stays readable in light and dark. |
| `theme.mode` | `auto`, `light` or `dark`. |
| `language` | `en` or `zh`. |
| `timezone` | An IANA name such as `Asia/Tokyo`. It wins over `BOARD_TZ`. |
| `sections.order` | Sections to put first, in this order. The others follow in their usual order. |
| `sections.hidden` | Sections to put away. |
| `sections.names` | New headings, by section. |
| `statuses` | New names for card statuses. The section of the same status follows, unless `sections.names` names it. |
| `notifications.events` | What a desktop alert is for: any of `you` (decisions and questions), `look` (finished, to review), `stopped`. `[]` turns alerts off. |
| `presets` | Your own agent presets (below). Only the command line reads them; the server ignores them and the page never receives them. |

- Sections: `you`, `look`, `stopped`, `todos`, `doing`, `queued`, `waiting`, `todo`, `tasks`, `done-hour`, `done-today`,
  `done-before`.
- Statuses: `you`, `todo`, `doing`, `queued`, `waiting`, `stopped`, `done`.
- A section or status name is one text for both languages, or `{"en": "...", "zh": "..."}`.

**A picture as the icon** (png, jpeg, webp or svg, up to 64 KB). A square png of 180 px or more also suits a phone's home
screen, which cannot use svg. This prints the text to paste as `icon`:

```sh
node -p '"data:image/png;base64," + fs.readFileSync("logo.png", "base64")'
```

## Your own agent presets

A preset gives `board agent add` and `board join` their defaults under a name you choose, without changing code:

```json
{
  "presets": {
    "reviewer": {
      "base": "codex",
      "label": "Night Reviewer",
      "instructions": ["Read the open cards before you start.", "Ask before you delete anything."]
    },
    "helper": { "kind": "aider" }
  }
}
```

```sh
board agent add night-review --preset reviewer
```

A preset's name is lowercase letters, digits and dashes (up to 40), starting with a letter. Every field is optional:

| Preset field | What it takes |
|---|---|
| `base` | A built-in preset to start from: `claude-code`, `codex`, `cursor`, `gemini-cli`, `t3`, `openbot` or `generic` (the default). It lends its kind and hook config format, **not** its project file. |
| `kind` | The agent's kind, a short lowercase word; instead of the base's. |
| `label` | The name the board shows for the agent, up to 40 characters. Without it, the agent's id. |
| `instructions` | Up to 10 lines of up to 200 characters each, added to the agent's instruction file. No `<!--` or `-->`. |

- **Your project files are left alone.** The instructions go to a private file of the agent's own
  (`agents/wb-agent.<id>.md` in the board's data folder, mode 0600); point your agent at it. Only `--entry FILE` writes
  into a file you name.
- **What you type wins:** `--kind`, `--label`, `--entry` and `--hook-format` override the preset.
- **Defaults only.** A preset cannot grant projects or actions (use `--projects` and `--actions`, or the invitation),
  choose a path, install a hook or run anything. A preset with any other field is refused as a whole, before anything
  is registered.
- **Built-in names stay as they are.** A preset in the file with a built-in name is never used.
- **Read once.** Changing or deleting a preset does not change agents already added. To apply it, remove the agent and
  add one with a new id.
- **What leaves this computer:** the agent's kind and label, as if you had typed them, so the label shows on the page.
  The preset's name and instructions are not sent to the board.
- **Which file:** the one on the computer where you run the command, found as above; for a local board,
  `BOARD_CUSTOM_DIR` in `local.env` wins over your shell. With Docker, set `BOARD_CUSTOM_DIR` in the shell if you mount
  another folder. Without Node 24 on the host, where the command runs in a container, only the `custom` folder in the
  board's data folder is read.

## What always holds

- **This browser's choice wins.** `language` and `theme.mode` are only the start. Once someone picks a language or an
  appearance on the page, that browser keeps it. Desktop alerts still have to be turned on in each browser.
- **Hidden is not lost.** Hidden sections wait behind **Hidden sections** at the end of the board, with a coloured count
  when something in there needs you. Sidebar counts and search still include them.
- **Names are only names.** Cards keep their stored status, and agents, the API, MCP, permissions and the database work as
  before. Agents never see these settings.
- **What others can see.** Anyone who can open the board's address sees its name, icon, accent, language and appearance
  before signing in. Everything else goes only to the signed-in owner. The demo at `/demo` is unaffected.
- **Only data.** The board and the command line read this one regular file (up to 128 KB, never through a link). No field
  runs a script, adds CSS, or names another file or address. A file holding a board token or the admin key is refused.

## When something does not show

A field that is wrong is skipped and named at the top of the page; the rest still applies. If the file cannot be read as
JSON, the last good settings stay until it can or the board restarts. The server log gives the reason, and so does this
check, run from the checkout (or `$(npm root -g)/openboard-ai`):

```sh
node src/settings.js ~/.config/openboard/custom/settings.json
```

`board uninstall` never deletes your settings. It leaves the `custom` folder, reports the data folder as still present and
exits with 1. Move `custom` elsewhere first for a clean report.

## Connecting your own scripts

The board never runs your code, so a script runs beside it and talks to it:

- **Read or write cards, ask questions, fetch replies:** give the script its own agent and use the [HTTP API](api.md) or MCP.
  Its permissions limit what it can reach.
- **Be called when the owner replies:** use the host relay in [channels.md](channels.md): a webhook, or a command you list.

## Changing more in a fork

| To change | Edit |
|---|---|
| Spacing, shapes and other styles | the end of `public/style.css`; each section carries `data-section="<name>"` |
| Any other wording | `public/i18n.js`, keeping the `en` and `zh` keys the same |
| What `settings.json` accepts | `src/settings.js` |

Leave `public/design-system/` and the other files in `SYNC_MANIFEST.json` as they are: they are copied from upstream and
checked byte for byte. Run `npm test` before you use the result.
