# Changelog

All notable user-visible changes to OpenBoard are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Contributors add fragment files under `changelog.d/` instead of editing this file in PRs; fragments are assembled into versioned sections at release time.

## [Unreleased]

## [0.5.1] - 2027-01-01

### Fixed

- Mode conflict and existing-installation warnings no longer suggest running `uninstall`, which in 0.5.0 and earlier could remove a Docker database volume or delete local SQLite data. If you are on 0.5.0 or earlier and see a `mode conflict`, do not run `uninstall` -- upgrade to 0.5.1 first, or stop any running board and rename only the unused settings file in place. In 0.5.1, `uninstall` is refused while both local SQLite and Docker settings exist, `down` still works during a conflict, and prompts tell you to stop the board and rename only the unused settings file in place (picking an unused suffix when `.unused` already exists, and noting when Docker's `.env` is missing instead of offering to keep Docker).
- Local SQLite `uninstall` no longer permanently deletes `board.db` when Trash is unavailable or moving to Trash fails. On machines without Trash (such as headless Linux servers), `uninstall` now stops before changing anything and lists the database, `-wal`, and `-shm` files to move into a new empty folder before rerunning; if moving to Trash fails partway through, the database stays untouched and the prompt reports what earlier steps may have run; if `board.db` was already moved while a non-empty `board.db-wal` remains, `uninstall` stops instead of deleting the WAL file.
- Docker `uninstall` now refuses to run `docker compose down --volumes` when no installation record exists or when `.env` is missing, empty, or lacks non-empty `POSTGRES_PASSWORD` and `BOARD_ADMIN_KEY`, leaving everything untouched and telling you which directory and files to inspect. Running `setup` with an existing `.env` now warns that `uninstall` permanently deletes the Docker database volume.
- Clarified in both READMEs and `AGENT_INSTALL.md` that manual host mode (`up`) takes `--port <port>` on first start, that private-workspace resume examples need both the paths and agent ID replaced with your own, and how conflict and missing-Trash recovery work.

## [0.5.0] - 2026-12-30

### Added

- Run `./bin/board computer --as my-agent --name "Studio"` on a Mac or Linux computer to show CPU, memory and disk use on your private board. Use a different agent on each computer. Open a computer for 24 hours of CPU and memory history.

### Fixed

- When you copy a link by hand, the full address field stays clear of New task, even while a card opens or at the bottom of the board. The page stays where you scroll.
- Widening the window no longer pulls you back to a card menu when your device reports the same orientation twice.
- After you turn your phone, the board no longer scrolls back to a card menu if you close it, open another menu or start scrolling.
- Tapping a button or link on a touch screen no longer leaves it highlighted until you tap elsewhere.

## [0.4.1] - 2026-12-30

### Fixed

- The buttons of a card can be pressed as soon as they show while the card opens. For about a quarter of a second, longer on a phone, they were visible but did nothing.
- On narrow screens, a project or view tab reached with the Tab key is now brought fully into view, clear of the faded edges, also while a swipe is still coasting.
- Turning a phone while a card's menu is open keeps the menu on the screen, with every item in reach. It could run off the screen until the next refresh, about ten seconds.
- The Inbox & Tasks page keeps an answer to a question that is not on a card also after 50 newer ones, while its agent has not been removed and has not picked it up, or has refused it or marked it for checking. A refused one, or one marked for checking, can be sent again from there.
- For a card, that page keeps an earlier answer once the card has asked something new; the card shows its latest answer itself. One that was not picked up stays while its agent has not been removed.
- Such an earlier answer that was refused or marked for checking stays only while the same agent has the unfinished card, and can be sent again once the card waits for that agent.

## [0.4.0] - 2026-12-29

### Changed

- Open both READMEs with what OpenBoard is, who it is for and a screenshot, then give the agent install message as a copyable block with short lines for phones.
- The README screenshots show the new card layout, and the Chinese README now shows the board in Chinese.
- Every open card now reads in the same order: the question and its buttons, up to three things to know, one line of progress, then Details. Older progress, folded parts and long blocks are in Details.
- Snooze, resume, copy link and close moved into a menu at the end of the open card.
- Only a card that waits for your answer keeps a light orange ground.
- The option that a suggestion names word for word comes first. Any other suggestion keeps its own line under the buttons, and no option is marked.
- An open card keeps your answer in view until it reaches its agent, unless it has asked you something new. `/owner/state` and `/owner/search` give each card its delivery as `last_reply`.
- A long web address in a card is shortened to its site and last part. Pressed or copied, it is the whole address.

### Fixed

- A reply or task that its agent had fetched before it was removed is no longer said to be unread.

## [0.3.0] - 2026-12-29

### Added

- Choose "Copy link" on an open card to return to it directly. Sign in first if prompted.
- Drag projects in the sidebar or in Manage projects. On touch screens, press and hold before dragging. Undo works for dragging and for the Up and Down buttons. A stale view cannot overwrite a newer order.
- If an agent has not picked up your reply, you can give the card, question and answer to another eligible agent. The reminder appears after two minutes by default. Set replyReminderSeconds in settings.json to change the delay.

## [0.2.2] - 2026-12-29

### Fixed

- On the Chinese page, the welcome card, Undo notice and answer history now show the selected option in Chinese. Agents still receive the original value. Typed replies stay as written.
- The detect command uses the active client when it can identify one. If several clients are installed and none is clearly active, it recommends the generic preset.
- If the browser cannot open, the first-run and open commands explain what was saved and how to sign in and continue.
- When you answer several cards in a row, the board checks the replies together after the last Undo window closes. It still checks a rejected reply immediately.
- The board refreshes when you return to the tab or reconnect, even if an earlier request is still pending.
- If a reply or Undo gets no response for 15 seconds, the controls become available again and the page prompts you to check the result.
- If a board download stalls for 8 seconds, the page warns you and tries another read. A slow download can still finish.
- If loading more tasks stalls, returning to the tab or reconnecting refreshes the board and the requested page together.

## [0.2.1] - 2026-12-29

### Changed

- `GET /admin/questions` reads only the open questions instead of building the whole board state.

### Fixed

- New local boards use the computer's time zone unless you set `BOARD_TZ` or pass `--tz` to `board up`. Existing boards keep their saved zone. Docker and standalone servers still default to UTC.
- The page and built-in welcome card now follow the browser's preferred language (Chinese for `zh`, English otherwise). A manual choice still takes priority over the board's language setting and the browser default.
- Relay service installation now stops with an error when systemd cannot reload its units.
- Service stop now fails when launchctl or systemctl is ended by a signal instead of reporting success.
- doctor --deep no longer reads the current directory when HOME is empty, unset or relative, and says so when it cannot finish.
- Local uninstall now shows the error code when the database cannot be moved to Trash.
- Manage projects now marks a coloured icon as selected and keeps its colour when you pick it again.
- Retrying a task with an empty `agent_id` now keeps the original recipient, the same as leaving it out.
- The board page and to-do summary now work when Node.js uses a SQLite library older than 3.44.0.

## [0.2.0] - 2026-12-29

OpenBoard now takes an agent from a clean checkout to a first conversation on your own computer.

- **Start a board.** Give your coding agent the first sentence in the [README](https://github.com/JasonHMY/OpenBoard/blob/v0.2.0/README.md). On macOS or Linux with Node 24+, it opens a private SQLite board, registers with limited access and posts one welcome question. Answer it in your browser. If setup stops, resume in the same folder.
- **Make it yours.** [One settings file](https://github.com/JasonHMY/OpenBoard/blob/v0.2.0/docs/customization.md) controls the name, icon, colors, language, timezone, sections, labels, desktop alerts and agent presets. Your settings live outside the checkout.
- **Keep existing work.** Read the [upgrade guide](https://github.com/JasonHMY/OpenBoard/blob/v0.2.0/docs/upgrading.md) before changing versions. The tool verifies a restored copy before applying migrations to a stopped local SQLite board or switching a dedicated local PostgreSQL 17/18 board. Keep the old checkout and protect the backup. Docker, managed services and shared databases require a separate plan.

Download the source from GitHub. Local SQLite setup requires neither Docker nor an npm install. Login startup is optional. If your agent host stops background processes, run the workspace's `open` command in a terminal to resume.

### Added

- Agents can search cards by words, finished ones included (`search_cards`, `board search`).
- The owner can switch an agent's reading and writing off or on, or on until a set time, on the Agents page or with `board agent access`. Changes are logged and can be undone.
- Set up a private local board with one agent, hand sign-in to the owner's browser and wait up to two minutes for the first answer without duplicating cards or claiming unrelated replies.
- Agent presets of your own under `presets` in `custom/settings.json`, used by `board agent add` and `board join` with `--preset`. See `docs/customization.md`.
- Cursor and Gemini CLI presets, plus three optional sample cards for empty local boards with `board up --seed`.
- Doing, Queued, Waiting and To do fold, and this browser remembers which. Finished cards are split into the last hour, earlier today and before today.
- An optional `custom/settings.json` beside the board's data sets its name, icon, accent colour, default language and appearance, time zone, section order and names, status names and desktop alerts. See `docs/customization.md`.
- Hidden sections stay one press away at the end of the board, and still say when something needs you.
- The package includes the customization guide, with examples for private workspaces, local agent presets and custom scripts.
- The quick jump (Cmd+K) also finds cards older than the newest 1000, finished ones included.
- A "Find a card" row at the top of the phone menu and of the desktop Settings menu, and a magnifier in the phone header.
- When two or more decisions come with a suggestion matching exactly one option, "Needs you" offers them in one list. Tick the ones you agree with; one message can undo them all.
- Sync design-system tokens, components, and offline MIT motion kernel (`public/design-system/ds.js`) with `THIRD_PARTY_NOTICES.md`.
- Login-free interactive Demo mode at `/demo` with synthetic data, sandboxed `/demo-preview.html` drawer, and isolated in-memory state.
- Keyed card reuse, decoupled `ds.flip` and 2-layer `ds.autoHeight`, and 5-second Top Layer `ds.toastStack` undo for `Needs you` replies.
- `board project sync-icons` copies the icons, colours and small pictures that T3 Code shows for projects of the same name.
- GitHub README showcase with theme-adaptive desktop/mobile screenshots, feature spotlight visuals, and architecture/workflow diagrams.
- Local zero-server SQLite mode powered by Node 24 built-in `node:sqlite` (`board up`, `board down`, `board status`, `board service`, and zero-Docker `doctor`/`uninstall`).
- A Model speed page shows how fast every model used in the last 30 days answers, over the past day, week or month.
- `board speed` sends hourly reply speed per model from the Claude Code and Codex logs on a computer (model names and counts only); run it hourly with your own scheduler.
- Symlink-safe `openboard-ai` / `openboard` CLI entrypoints, explicit npm tarball allowlist, and gated `.github/workflows/release.yml` (GHCR multi-arch, npm OIDC Trusted Publishing, and GitHub Releases).
- Close and snooze cards, create one-hour project invites and revoke agents. New boards show setup steps. Tab counts and optional desktop alerts highlight items that need attention.
- Project documentation index (`docs/README.md`), architecture and fork compatibility guide (`docs/architecture.md`), and pragmatic roadmap (`ROADMAP.md`).
- Upgrade a stopped host board to a pinned checkout with a verified SQLite or local PostgreSQL backup. Keep the original server home, custom settings and agent access, and check the active state after an interruption.
- Pick an icon for each project under Manage projects.
- Each project has a To-do list for what only the owner can do: tick with Undo, set aside, drop, or add one line. The focus stream shows what is due today or overdue.
- Agent actions list_todos, add_todo, edit_todo and complete_todo, and board todo on the command line. What the owner pressed, an agent cannot change back.
- Agents hear what the owner ticked in one message through fetch_replies.
- Simplified Chinese README (README.zh-CN.md) with top language switcher in README.md.

### Changed

- The relay uses Node's built-in SQLite lock. Stop any older relay before upgrading.
- Model speed lists only models with a number for the chosen period. A period without any keeps the switch to the others.
- A card whose agent went quiet says since when, why that may be, and what it means. This now covers a reply the agent has not fetched yet.
- Jumping to a card from search puts the keyboard focus on it.
- On phones the buttons of a card stand below its title instead of squeezing it.
- A long card now opens on its newest entry, with the earlier ones folded behind "Full history".
- After you pick an option the page says what was selected, without mentioning delivery queues.
- A card that another card's text, steps or question names as `project/key` is shown by its title, as a link that opens it. Inside one project the key alone is enough when it has a number in it. Code blocks, paths and addresses keep the key, and stored text is not changed.
- Map OpenBoard semantic CSS tokens strictly to design-system variables and ensure AA contrast across auto, light, and dark themes.
- Upgrade Task Composer to `ds.morphTray` with `ds.asyncPill`, Preview Drawer to `<dialog class="ds-drawer">`, `Cmd+K` to `.ds-cmd` with `[data-ds-instant]`, sidebar `ds.glide`, and `ds.numberFlow` counters.
- The desktop sidebar floats as a rounded panel with the same gap on every side. Its search box is gone; Cmd+K still opens search.
- A project without a chosen icon shows one plain folder instead of an automatic icon.
- Refined Focus UI styling with borderless tinted priority cards, sidebar project status stack bars, segmented step progress bars, circular step rings, and faded mobile navigation tabs.
- One decision in Needs you stands open at a time. After an answer the next one opens, Undo opens the answered one again, and a folded one says when it holds words not sent yet.
- An option is written once. The suggested option is the one solid button, and a screen reader hears that it is suggested.
- The button of an option compared in the card text shows its name alone when the rest of it stands there word for word. The whole option is sent as before.
- A before and after comparison lists only the rows that changed, without a button to switch views, and says so when none did.
- Metrics, progress, tabs and details in a card have no frame of their own, the project and the due day are plain words under the title, and the button for a new task is a light one.
- To-do on the focus page lists the next two weeks by day, each with its project at the end; later and undated ones fold into one row.
- A project's To-do list with six or more opens on its next two days.
- Waiting is sorted by due date, overdue first.
- On the focus page, work finished earlier shows one row per project until you open it.
- Dynamic `pg` import so cloning OpenBoard and running `./bin/board up` or `npm test` requires only Node 24 without `npm ci` or Docker.
- The preview fills the window instead of opening at a fixed width. On a wide window its left edge drags to any width, the width is kept for the next preview, and a double-click fills the window again.
- Refreshed the four light and dark README showcase PNGs under `docs/assets/` from live `/demo` captures.
- Dates are written one way everywhere: a clock for today, "yesterday" and "tomorrow" by name, then day and month, with a year only from half a year away.
- Align the English and Chinese root READMEs with the agent-first install, resume, customization, upgrade, rollback, and documentation navigation guides, and clarify host-file persistence and uninstall boundaries in docs.
- The desktop sidebar is now a plain list. Focus and the inbox come first, then projects, each with an icon and one count only when something needs you. Agents, Activity, appearance, language, alerts and sign-out move into Settings, and the folded sidebar keeps its icons.
- Switching projects on a phone is about twice as fast: section numbers change at once and roll only when a number itself changes.
- The card section called To do is now Not started, so that To-do means the new list.
- Every dialog dims the page by the same amount, a code block uses its whole width below Copy, folds in a card carry the board's own arrow, and titles and text avoid a last line of one word.
- The activity list, task results and screen-reader names follow the page language instead of showing stored codes.
- Menus and text fields are at least 44 px high on phones and tablets.
- Agent instructions ask for progress entries that start with a time, so a long card opens on the latest one.

### Fixed

- Show older read and write switch changes consistently with their effective access and undo results.
- Tests no longer pick a free port and bind it later, which sometimes failed with the port already taken.
- Local setup skips Docker checks and project presets avoid writing into the OpenBoard checkout.
- Wait for the refreshed board before confirming batch answers or undoing them after a lost response.
- Clear unsent replies when a session expires during sign-out.
- Keep signs and units intact in suggested answers and show the option that will be sent.
- On a phone the rows of tabs also fade on the left once they are scrolled, instead of cutting a name in half.
- The keyboard focus in the sidebar and on the phone tabs is drawn whole, and it stands out on the selected row.
- Screen readers now hear which task a retry sends again, and which to-do list a "Try again" button reads.
- A reply form stays locked while its answer is on the way, also when the board is drawn again.
- A long reason on a step goes under the step's name, so on a phone the name is no longer squeezed to one letter a line.
- A question or a task says the title of the card it is about. The card's key is in the tooltip.
- Screen readers now hear which card a delivery retry or a reopen belongs to.
- The current step is named once on an open card, and the last answer lines up with the rest of the card.
- Two compared choices under a heading now use the whole width on a computer.
- Undo is available as batch answers arrive, even when another answer is slow. Expired answers are excluded.
- The list shows each question and full suggestion. Explanations and ambiguous matches stay on the card.
- Concurrent Undo actions show which project and card each reply belongs to, including for screen readers.
- Editing a card no longer marks owner replies as delivered. Agents can fetch them until they explicitly acknowledge them.
- Local uninstall stops on a busy database and distinguishes Trash from permanent deletion.
- Residue checks show locations and match types without displaying file contents.
- Older decisions remain visible behind a large backlog of waiting cards.
- Incomplete local log reads no longer overwrite previously collected model speed totals.
- Restricted agents can finish installation without being granted additional actions.
- Setup warns about pre-rename installations without suggesting uninstall as an upgrade step.
- Generated instructions and removal commands work with spaces and quotes in the installation path.
- The privacy scan and demo build run when called through symbolic links.
- Give invited agents the leave command and keep unconfirmed registrations for review. When a recorded board address conflicts with the admin destination, stop before removal.
- Keep relay targets when their link to the removed installation cannot be confirmed and explain how to review them.
- Stop the last bound relay before removal or leave and clear empty delivery state. If the recorded board addresses differ, preserve the other board's relay service and membership.
- Keep keyboard focus on the current mobile project or view button when the board refreshes.
- Check the saved to-do after an interrupted response and offer Undo again if the original change is still current.
- A link written as `[words](https://address)` in a card's text shows the words, with the address as its tooltip, instead of the brackets and the whole address.
- The search panel no longer draws a square frame round the top of its rounded corners.
- Removing a local agent no longer flags its SQLite history as leftover instructions. The check still reports credentials, project files and tasks awaiting handback without printing database contents.
- A reply to a standalone question that was saved while its answer got lost can still be undone, on the same page or after a reload.
- Remove an unconfirmed add when its original submission appears on the board, keeping intentional duplicates.
- Distinguish batches with repeated card titles and ignore out-of-range group numbers when recording replies.
- Keep drafts and the last complete board after a dropped response, recover from interrupted sign-in and let slow polls finish.
- Report incomplete command responses as unconfirmed instead of successful.
- Keep an unsent task available to copy in its original tab after sign-in expires. Signing out discards it.
- Removing an agent named like one of your presets no longer reports the preset in `custom/settings.json` as left behind.
- On a phone, a long title no longer pushes the Close button of the preview off the screen.
- Keep unconfirmed to-dos and the next draft for copying in the original tab on expiry, clearing them on sign-out or a new sign-in.
- Discard late to-do lists and retry interrupted reads on the next board refresh.
- Keep local uninstall retryable if a leftover file cannot be removed after archiving.
- Restore interrupted to-do moves immediately and stop retries if another tab has since changed the item.
- Keep Undo available for an independent answer after a temporary failure, until the original deadline.
- Reuse unchanged open lists and leave their to-do titles in place across refreshes.
- Require a displayed version for every web answer and ask older pages to refresh before deciding.
- `board up` and `board doctor` no longer treat the board's own address as another one when only its letter case, default port or trailing slash differs.
- Stop login service installation if the current server cannot stop or the service manager fails, preserving the previous service definition.
- Prevent incomplete log scans from replacing a full day of speed measurements.
- The static demo builder now requires a new or empty output directory and preserves existing files, including files from interrupted builds.
- A decision button stays under the pointer and keeps keyboard focus when new cards arrive, and a press is never lost to a redraw.
- Stopping the board no longer hangs while a browser holds a connection that has not sent a request.
- Route pending to-do updates to the current card holder when a handover overlaps pickup.
- Retire outdated to-do undo buttons and refresh expanded lists when their contents change without changing the count.
- An unconfirmed to-do stays on the page. Retry it without adding a duplicate or losing your next draft.
- A backlog of 1,000 to-dos no longer hides later items or blocks notices for other agents.
- If a retried notice fails again, its to-dos show the delivery problem again.
- Unfinished to-dos stay with their project when switching views and prevent automatic update reloads.
- When the board cannot be read, the page says so and offers "Try again", keeps what it showed, and no longer asks a signed-in owner to sign in.
- Two batches of answers whose cards share a title and a question now show what each one chose, so their Undo messages can be told apart.
- When a card comes or goes, the headings and lists below move together with their cards instead of jumping ahead, and a new card fades in.
- Picking a project or a page no longer makes its name bold, so the tabs beside it stay where they are.
- The line for a new to-do shows its focus ring again, in a colour that can be seen in the dark.
- When the first read of the board fails, a desktop keeps the sidebar with the name, the settings and signing out.
- Identify individual reply undo buttons by question, including multiple questions about the same card.
- Keep earlier answers available to copy in a dismissible notice without prefilling a revised question.
- Ask the browser to warn before leaving a tab with unsaved to-dos.
- The keyboard focus ring of a card is whole; only its lower edge showed.
- Refuse `uninstall` with `--workspace` before anything changes. It could permanently delete the private database, or with `--docker` reach the default Docker stack.
- Refuse `--workspace` placed after the command instead of ignoring it and acting on the default board. Without Node 24 on the host, some forms after `--` can still prepare the default settings folder before the refusal.

### Security

- Mint per-request CSP style nonces (`style-src 'self' 'nonce-...'`, `Cache-Control: no-store`) on HTML routes for Shadow DOM counters without `unsafe-inline`.

## [0.1.0] - 2026-12-18

### Added

- Initial public release of OpenBoard: single-column focus UI, collapsible project sidebar, inline decision replies, bottom Task Composer, `Cmd+K` quick jump, keyboard shortcuts, light/dark themes, and English/Chinese UI.
- Seven core agent actions over JSON HTTP (`/api/v1/*`), Streamable HTTP MCP (`/mcp`), and CLI (`./bin/board`) with optimistic concurrency (`write_base`) and full audit logging.
- Reversible per-agent installs (`agent add`, `agent remove`, `doctor <id>`, `uninstall` with `Residue: 0`), opt-in sandboxed Preview Drawer, and optional host push relay (`push-webhook`, `push-t3`, `push-openbot`).
