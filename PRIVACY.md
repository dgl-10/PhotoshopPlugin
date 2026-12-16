# Privacy

Last updated: 2026-12-15

FromPS / ToPS is primarily a local workflow bridge. This document explains what data is handled by the Photoshop plugin, PhotoshopHelper, and the AI tools the user connects to them.

## Browser workflow

Capture, clipboard, and drag-and-drop operations are performed locally. Images leave the computer only when the user uploads, pastes, or drops them into a third-party website or application. That destination's privacy policy and terms then apply.

## WebHelper API workflow

When the user starts an API generation, PhotoshopHelper sends the selected source image, mask, reference images, prompt, and chosen parameters directly to the configured API provider. The project does not operate an intermediate generation server.

API providers may retain inputs, outputs, prompts, account identifiers, or billing records according to their own policies. Users should review the policy of each provider they enable.

## CLI generation

When the user generates with the **CLI Native Image Generator**, PhotoshopHelper runs the AI CLI the user installed and signed in to (OpenAI Codex, SpaceXAI Grok, or Google Antigravity). The prompt is passed to the CLI, and the source and reference images are passed as local file paths; the CLI sends them to its vendor under the user's own account, subscription, and that vendor's terms. Working files for a run are kept under `ps_webhelper_tasks\_WH_CliScratch` in the system temporary directory.

**Refresh via CLI** in the model settings asks the CLI for its current model list. The answer is cached locally in `cli-models-cache` in the Helper's application data folder for 14 days.

## AI agent for Photoshop

An AI agent the user connects to PhotoshopHelper's MCP server (Claude Code, Codex, Grok, Antigravity, or another agent application that supports MCP, whether a terminal CLI, desktop app, or IDE extension) runs under the user's own account with its vendor. While the plugin's **FromPS / ToPS AI** line is on, the agent can read the open document's structure and layer settings and view images of the canvas; whatever it reads is sent to its vendor as part of the conversation, under that vendor's terms. The agent's generation tools send requests to the configured providers in the same way as WebHelper.

PhotoshopHelper does not relay or store the conversation. It keeps:

- the current task's steps in memory, to show them in the AI Assist window;
- captures the agent asks to save as files, under `ps_webhelper_tasks\_Agent_Captures` in the system temporary directory;
- articles and "helped" / "failed" marks written by agents, in `knowledge-base.user` in the application data folder. An article records the name of the agent client that wrote it. These files are not uploaded anywhere;
- optionally, a journal of MCP calls (tool name, shortened arguments, and a short result; no images) in `agent-journal` in the application data folder, keeping the last 20 tasks. It is off by default in installed builds.

## Skin micro-texture (experimental)

Procedural skin and areola micro-texture runs 100% locally on your computer inside zero-import WebAssembly modules (`PhotoshopHelper/skin-texture/*.wasm`). No pixels, masks, or document data are sent by those modules to any project server or third-party service.

- During a texture job, PhotoshopHelper and the Photoshop plugin exchange temporary layer/stencil files (`skin-texture-v1-*.sktx` and `skin-areola-read-*.bin`) strictly inside the Photoshop plugin's local `PluginData` folder and remove them after the operation finishes (stale leftovers from interrupted runs are swept automatically at Helper startup).
- `user-settings.json` stores a small local counter (`skinTextureNotice`) counting how many tasks applied skin or areola texture so the experimental notice in the agent's response stops automatically after a few tasks once both skin and areola textures have been covered; this counter stays strictly local and is never sent anywhere.
- Note that during normal skin-texture retouching, a connected cloud AI agent routinely inspects the canvas (`ps_get_image`) and document structure before and after applying texture; whatever the agent itself reads is still sent to that agent's vendor under your conversation as described above. See [SECURITY.md](SECURITY.md#procedural-skin-texture-modules-webassembly) for technical details and verification commands.

## API keys and provider configuration

- Installed builds keep `.env`, `providers.user.json`, and user settings in the Electron application data directory shown by the setup wizard. They also download the shared provider catalog there as `providers.remote.json`.
- API keys are read by PhotoshopHelper and inserted into requests to the selected provider.
- Provider definitions reference keys by environment-variable name; keys should never be placed directly in either provider catalog file.

Do not attach `.env` files or unredacted configuration files to GitHub issues.

## Local server authentication

PhotoshopHelper generates two access tokens on first run and stores them alongside the
other local settings above. One is delivered automatically into the Photoshop plugin's
private UXP data folder so the plugin can authenticate without any manual step; the other
protects the local automation API (`/api/local/v1/*`) and the MCP server (`/mcp`). Neither
token leaves the machine.

At the user's request (on Windows: tray menu → **Access Tokens → Save Token to User Environment...**; on macOS the user exports the variable by hand),
the second token is also saved as the `PHOTOSHOP_HELPER_LOCAL_API_TOKEN` user environment
variable so AI agents can connect. Registering the MCP server in Google Antigravity writes
the token value into that agent's own configuration file; Claude Code, Codex, and Grok store
only a reference to the variable, and other agents depend on how they store MCP settings. See [SECURITY.md](SECURITY.md) for what each token protects.

## Local images and temporary files

PhotoshopHelper stores working images, masks, generation results, and drag-and-drop files under the system temporary directory in a folder named `ps_webhelper_tasks`. The Helper removes items older than 30 days when it starts. The folder can also be opened from the tray menu and cleaned manually after closing active tasks.

## Logs

PhotoshopHelper writes local diagnostic logs through `electron-log`. Logs may contain application and runtime versions, operating-system information, error messages, stack traces, and local file paths. Logs are not uploaded automatically. Review and redact them before sharing.

## Usage reminders and supporter keys

Support reminders use a counter stored locally in `user-settings.json`. The project does not send this usage count to an analytics service. The counting and the decision when to show a reminder both happen on your computer, and nothing about them is sent online.

When a user chooses to verify a supporter key, the key and product identifier are sent directly to Gumroad's license-verification API. PhotoshopHelper stores a derived local activation marker after successful verification rather than the entered key. Gumroad's privacy policy applies to purchase and verification data.

## Updates

PhotoshopHelper may contact GitHub Releases to check for application updates. Windows builds can download an available update; macOS builds do not download updates themselves and instead open the latest GitHub release page.

On the same schedule, packaged builds of PhotoshopHelper download the shared provider catalog, the author's knowledge base for the AI agent, and the "What's New" feed catalog plus up to the 3 newest posts (and their images) from `PhotoshopHelper/news/` in the project's public GitHub repository (`api.github.com` and `raw.githubusercontent.com`). Older posts are downloaded on demand into the `news` folder in the application data directory when you scroll to them or click to load earlier posts. Posts are not bundled inside the installer; when an update check (`show-whats-new-on-update: true`) runs or a manual tray open encounters an empty cache, Helper waits for the coalesced remote sync before showing the feed (skipping automatic open on offline updates rather than showing stale cached posts).

Requests for the knowledge base and What's New explicitly include the Helper version in the `User-Agent` header. The provider catalog request does not explicitly set a `User-Agent` with the Helper version. These download requests do not include API keys, prompts, images from the user's work, Photoshop document contents, or user-contributed knowledge base articles. GitHub receives ordinary connection and request information, such as the IP address and requested resource.

## Data deletion

To remove local project data, close PhotoshopHelper and delete its application-data configuration (including `knowledge-base.user`, `agent-journal`, `cli-models-cache`, and `news`), local logs, and the `ps_webhelper_tasks` temporary folder. If the MCP server was connected to an agent, also remove the `photoshop-helper` server from that agent's configuration and delete the `PHOTOSHOP_HELPER_LOCAL_API_TOKEN` user environment variable. This does not delete data previously sent to a browser service, API provider, CLI vendor, or agent vendor; contact that provider for its deletion options.

## Feedback form

Helper and the project pages link to a feedback form hosted by a third-party service (Tally). PhotoshopHelper does not contact that service itself. The form opens in the user's own browser, and only when the user clicks a feedback link: the form item under **Send Feedback** in the Helper tray menu, the **Send Feedback** button in the "what's new" window, a link in the documents or on the project site, or the link in the note about skin texture that Helper gives the agent (that address passes through the agent like any tool response, so the agent's vendor receives it too).

What reaches the form is what the user selects or types, plus an image and contact details if the user adds them. A link opened from Helper also carries the Helper version and the operating system (for example `win32-x64`). They fill two hidden fields of the form, and the form service receives them as part of the address when the page opens. Nothing else is added: no usage counters, file paths, document contents, or keys. The form service's own privacy policy applies to what the user submits. Do not put API keys, supporter keys, or private client images into the form.

The GitHub choice opens GitHub's list of issue forms in the user's browser. Helper adds nothing to that address: the version and operating system are not sent there. What the user writes on GitHub, and their GitHub account, are handled by GitHub under its own terms.

The "what's new" window is part of the application. Helper opens it once after an update (when enabled for that release by `show-whats-new-on-update` in `package.json`) or on your next active use when a new post with notifications enabled arrives, unless the checkbox "Don't open this window automatically" is ticked; the tray menu item "What's New..." (or "🆕 What's New..." when an unread post is waiting) opens it at any time. `user-settings.json` keeps only the last seen Helper version, seen post IDs, the silent initial-sync flag, and the checkbox choice on this computer, and nothing about them is sent anywhere. The window itself makes no network requests and runs no inline scripts: post HTML is sanitized against an allowlist and rendered locally, cached images (or local repository images in development mode) are served strictly from the local news folder over `whats-new-media://`, and external `https://` links or the feedback buttons open in your own browser only when clicked.

## No project analytics service

The project does not currently operate its own telemetry, analytics, prompt-storage, image-storage, generation relay, or agent relay service. Nothing written by agents on the user's machine is sent back to the project.
