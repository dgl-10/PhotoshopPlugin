# What's New Feed (`PhotoshopHelper/news/`) — Architecture & Authoring Guide

This guide is primarily for agents working on the **What's New** feed. It also serves as a reference for the project maintainer, who is the feed's sole author. It explains how the feed works, how to write posts, and which sync, packaging, and security rules to follow.

> **Source-only directory:** `PhotoshopHelper/news/` (posts and this `README.md`) stays in source control only and is **never packed** into installers:
> - `PhotoshopHelper/package.json` `build.files` includes `"!news/**"` (and `"!**/*.md"`), so packaged builds exclude `news/` completely.
> - `PhotoshopHelper/feedback/news-updater.js` (`extractNewsPostsFromTree`) ignores top-level files directly inside `PhotoshopHelper/news/` (`parts.length !== 2`).
> - `PhotoshopHelper/feedback/whats-new-content.js` (`listPostIdsInDir`) scans subdirectories only.

---

## 1. Architecture & Lifecycle Map

### Source, Cache, and Packaged Behavior
- **Remote source:** `PhotoshopHelper/news/` on the `main` branch of `dgl-10/PhotoshopPlugin`.
- **Development (`npm start`):** `getConfigPaths().downloadedNewsPath` is `null`, so Helper reads `PhotoshopHelper/news/` directly from disk with no network sync.
- **Packaged builds:**
  - `PhotoshopHelper/news/` is excluded from packaged builds via `"!news/**"` in `PhotoshopHelper/package.json`; posts are fetched from GitHub into `%APPDATA%\photoshop-helper\news\` (Windows) / `userData/news/` (macOS), alongside `catalog.json` (ordered post index) and `manifest.json` (Git blob SHAs).
  - **Authoritative `catalog.json`:** once a remote sync succeeds and writes `catalog.json` (even if `posts` is `[]`), `catalog.json` becomes the authoritative post index and removes locally cached posts that were deleted on GitHub.
  - **Coalesced startup & empty-cache sync.** On an app update (`requireFreshSync: true`), `buildInitialFeedContent()` awaits the coalesced `newsUpdater.checkNow()` sync so the first window shows the current feed. A manual tray open also awaits sync when `userData/news/` has no cached posts yet.
  - **Atomic staging:** single-post downloads are staged in `userData/news/.staging/` (same filesystem for atomic rename, completely invisible to post scans, and cleaned up when empty) before replacing `userData/news/<post-id>/`.
  - There is **no TTL or automatic cache eviction**: once downloaded, posts stay cached unless deleted or updated in the repository.

### Background Sync & Lazy Loading
- **Background sync (`updater.js` → `newsUpdater.checkNow()`):** runs at startup and every 12 hours via `onScheduledCheck` in `PhotoshopHelper/main.js`.
   - Queries the GitHub Git Trees API (`GET https://api.github.com/repos/:owner/:repo/git/trees/main?recursive=1`).
   - Saves the full sorted post list in `catalog.json`, removes locally cached posts that were deleted remotely, and invalidates cached older posts whose remote SHAs or file sets changed.
   - **Eager top-3 only:** downloads **only the 3 newest posts** (`post.json`, `content.html`, and their images). Because file SHAs are checked against `manifest.json`, unchanged posts download `0` bytes on subsequent runs.
   - **Git blob SHA-1 verification:** every downloaded file whose tree entry carries a 40-char SHA-1 is verified with `computeGitBlobSha(bytes)` (`sha1("blob <len>\0" + bytes)`) before staging or updating `manifest.json`, so GitHub Raw CDN lag never caches stale bytes under a new SHA.
   - **Single-post fault isolation:** a broken `post.json`, folder/metadata date mismatch, or CDN SHA mismatch on one post logs a warning and skips that post while still syncing the remaining valid eager posts and saving `catalog.json`.
2. **Lazy loading (`loadNewsPage({ offset, limit: 3 })`):**
   - Opening **What's New** renders the 3 newest posts immediately.
   - **Partial-load & Retry resilience:** if one post in a batch fails (e.g. HTTP 404/410 or offline), healthy cached or remote posts (or local dev posts in development mode) in the same batch still render instead of being hidden. `nextOffset` points to `firstFailedOffset` (`hasMore: true`), and clicking **Retry** fetches from that offset and inserts recovered posts in newest-first chronological order (`date` desc, then `id` desc) while deduplicating already-rendered cards.
   - In packaged builds, uncached older posts are downloaded on demand from `raw.githubusercontent.com` into `userData/news/`. If offline or a download fails, the window shows a calm offline toast with a **Retry** button without throwing.

### Triggers, Unread Tray Icon, and Seen State
Persisted state lives in `user-settings.json` under `whatsNew`:
- `lastSeenVersion`: last Helper version handled at startup.
- `seenPostIds`: array of post folder IDs already displayed or silently acknowledged.
- `silentInitialSync`: boolean set on fresh install when 0 posts are known locally yet, so the first successful remote sync settles silently without raising an unread indicator.
- `dontOpenAutomatically`: boolean controlled by the window's **"Don't open this window automatically"** checkbox.

Rules:
- **Fresh install (`!isSetupComplete`):** never auto-opens; silently records `lastSeenVersion` and any already-known post IDs. When 0 posts are known yet at startup (`knownIds.length === 0`, the normal packaged fresh-install state because `news/` is excluded), it sets `silentInitialSync: true` so the first successful remote sync (`updated` or `unchanged`) silently marks downloaded posts as seen, clears `silentInitialSync`, and keeps `🆕` off even if the user closes the First Run Wizard early or offline; failed offline syncs keep `silentInitialSync: true` until a later sync succeeds.
- **App update (`setupComplete && currentVersion > lastSeenVersion`):** controlled solely by `"show-whats-new-on-update": true|false` in `PhotoshopHelper/package.json` (does **not** require a post matching the version number). If `true` and `!dontOpenAutomatically`, Helper awaits the coalesced startup sync before opening: if the sync succeeds with at least one post, it opens once at startup with up-to-date content and records `lastSeenVersion`; if the sync fails offline or returns 0 posts, it does **not** open with stale cached posts from a prior version (`lastSeenVersion` is still recorded, and any new post triggers normally once online). If `false`, it silently records `lastSeenVersion`.
  - **Maintainer decision.** I considered what happens when someone installs the latest version a month after it was released. When the update opens **What's New**, it shows the current feed, newest first. Articles published since the release can appear above its release post. I chose to keep this behavior so people who update later can catch up on recent posts in the same window.
- **New remote post**
  - Never pops up while idle.
  - Any unread cached post updates the tray item from `"What's New..."` to `"🆕 What's New..."`, including posts with `notify: false`. Startup checks the cache so the icon survives offline restarts.
  - A new post with `notify: true` (the default) can open the window on the **first user activity tick**. The `recordUserActivity()` wrapper in `PhotoshopHelper/main.js` calls the activity hook in `.finally()`, including when `"usageTrackingEnabled": false`.
  - **Collision guard:** if the Support & Donation window (`isLicenseActivationWindowOpen()`) is currently open, the What's New popup defers to the next activity tick.
- **Checkbox & manual tray open:**
  - `dontOpenAutomatically: true` suppresses automatic opening after app updates and on activity ticks. The tray badge still appears for unread posts.
  - When **What's New...** opens successfully, it acknowledges the displayed and cached posts and clears `🆕`.
  - If a load partly fails, the window marks only the posts it can show as seen. Any remaining unread cached post keeps `🆕` visible alongside **Retry**.
  - Lazy-loaded posts scrolled into view (or recovered via **Retry**) are marked seen as they load.

### Key Files
- `PhotoshopHelper/package.json` — `"show-whats-new-on-update"` flag and `build.files` (`"!news/**"`).
- `PhotoshopHelper/setup/config-paths.js` — `downloadedNewsPath`.
- `PhotoshopHelper/user-settings.js` — `whatsNew` getters/setters (`lastSeenVersion`, `seenPostIds`, `silentInitialSync`, `dontOpenAutomatically`).
- `PhotoshopHelper/setup/license-activation.js` — `isLicenseActivationWindowOpen()` collision guard.
- `PhotoshopHelper/main.js` — `registerWhatsNewMediaScheme()`, `registerWhatsNewMediaHandler()`, `newsUpdater`, `setNewsSyncTrigger()`, `recordUserActivity()`, tray item wiring.
- `PhotoshopHelper/feedback/news-updater.js` — GitHub Git Trees sync, SHA manifest, eager top-3, `loadNewsPage()`.
- `PhotoshopHelper/feedback/whats-new-content.js` — post parsing, validation, sorting, media path resolution.
- `PhotoshopHelper/feedback/html-sanitizer.js` — pure-JS allowlist HTML sanitizer, HTTPS link validator, `whats-new-media://` URL builder.
- `PhotoshopHelper/feedback/whats-new-logic.js` — startup rules, silent initial sync absorption, unread controller, `createActivityTickDispatcher()`.
- `PhotoshopHelper/feedback/whats-new-window.js` — `BrowserWindow`, `whats-new-media://` protocol handler, IPC, coalesced empty-cache sync (`setNewsSyncTrigger`), `__whatsNewDevCheck`.
- `PhotoshopHelper/feedback/whats-new-preload.js` — `whatsNewBridge` contextBridge API.
- `PhotoshopHelper/feedback/whats-new.html`, `whats-new-renderer.js`, `whats-new.css` — Spectre UI, carousel + modal lightbox, lazy scroll loader.

---

## 2. Authoring a Post (Format & Constraints)

Each post is a direct subfolder under `PhotoshopHelper/news/<post-id>/`:

```text
PhotoshopHelper/news/
└── 2026-12-15-release-1-4-0/
    ├── post.json
    ├── content.html
    ├── 01.jpg          (optional)
    └── 02.png          (optional)
```

### Folder & File Rules
- **Folder ID (`<post-id>`):** **required** `YYYY-MM-DD-<slug>` format — must start with a valid `YYYY-MM-DD-` calendar date prefix followed by a non-empty slug, and match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` (no spaces, slashes, or `..`). Non-traversal invalid folders (such as draft folders with spaces or missing date prefixes) are safely ignored by both the remote tree parser and local folder reader instead of failing sync, while path-traversal attempts still throw.
- **Required files:** both `post.json` and `content.html` must exist at depth 2 (`<post-id>/<file>`); folders missing either are skipped, and deeper nested subfolders are ignored.
- **Size caps:**
  - `post.json` and `content.html`: max **512 KB** (`DEFAULT_MAX_TEXT_BYTES`) each.
  - Images: max **5 MB** (`DEFAULT_MAX_IMAGE_BYTES`) per file.
- **Allowed image extensions:** `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif` (filenames must also match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`).

### `post.json` Schema

```json
{
    "title": "PhotoshopHelper 1.4.0",
    "date": "2026-12-15",
    "tag": "Release",
    "tags": ["MCP", { "text": "Experimental", "type": "secondary" }],
    "notify": true,
    "images": ["01.jpg", "02.png"]
}
```

- `title` *(required, non-empty string)*: card heading.
- `date` *(required, `YYYY-MM-DD` valid calendar date)*: must exactly match the folder's `YYYY-MM-DD-` prefix (mismatches are rejected on both local read and remote sync); displayed in post metadata and used for sorting (newest-first by `date`, then `<post-id>` descending).
- `tag` *(optional string)*: rendered as a default gray Spectre pill (`Release`, `Tip`, `News`, `Info`, etc.).
- `tags` *(optional array of strings or `{ text, type? }` objects)*: renders multiple pills in the post header (can be used alongside or instead of `tag`, deduplicated case-insensitively). Strings and entries without `type` render as default gray `label label-rounded`; optional `type` (`primary`, `secondary`, `success`, `warning`, `error`) adds `label-<type>`.
- `notify` *(optional JSON boolean, default `true`)* controls whether a new post can open the window on user activity. An unread post with `notify: false` still adds `🆕` to the tray menu.
- `images` *(optional `string[]`)*: explicit list/order of filenames from the same folder for the carousel; pass `[]` to suppress the auto-carousel. If omitted, all image files in the folder **not already embedded inline** in `content.html` are auto-discovered alphabetically (1 image = single preview frame; 2+ images = interactive carousel + modal lightbox).

### `content.html` Sanitizer Constraints
`content.html` must be an HTML **body fragment** (no `<html>`, `<head>`, or `<body>` wrapper). `html-sanitizer.js` and `whats-new-renderer.js` enforce strict rules:
- **Allowed tags:** `p`, `h2`, `h3`, `h4`, `h5`, `h6`, `strong`, `b`, `em`, `i`, `u`, `s`, `code`, `pre`, `ul`, `ol`, `li`, `blockquote`, `br`, `hr`, `a`, `img`, `figure`, `figcaption`, `div`, `span`, `section`, `table`, `thead`, `tbody`, `tr`, `th`, `td`, `small`.
- **Dropped with their contents:** `script`, `style`, `iframe`, `object`, `embed`, `svg`, `math`, `noscript`, `template`, `textarea`, `title`, `xmp`, `noembed`, `applet`, `base`, `frame`, `frameset`, `form`, `input`, `button`, `select`, `option`.
- **Allowed & stripped attributes:** all `on*` event handlers, inline `style` attributes, and any `class` token outside the curated allowlist below are stripped. Only filtered `class` (on allowed elements other than `<img>`, `<br>`, and `<a>`), `href` (`https://` only), `src` (relative post images only), `alt`, `title`, `colspan`/`rowspan` (`1`–`20` on `<th>`/`<td>`), `data-initial` (1–3 chars `[A-Za-z0-9!?+.-]` on `.avatar` elements), and `data-content` (1–40 non-control chars on `<hr>`) are kept.
- **Curated Spectre.css class allowlist (`ALLOWED_SPECTRE_CLASSES`):** enforced identically in `html-sanitizer.js` and `whats-new-renderer.js` (positioning, overlay, modal, button, form, and app-internal classes such as `modal`, `p-fixed`, `p-absolute`, `d-none`, `btn`, `whats-new-*`, `loading`, and `active` are stripped):
  - **Callout / Toast:** `toast`, `toast-primary`, `toast-success`, `toast-warning`, `toast-error`
  - **Labels / Pills & Chips:** `label`, `label-rounded`, `label-primary`, `label-secondary`, `label-success`, `label-warning`, `label-error`, `chip`
  - **Cards:** `card`, `card-header`, `card-body`, `card-footer`
  - **Grid:** `columns`, `column`, `col-gapless`, `col-oneline`, `col-mx-auto`, `col-ml-auto`, `col-mr-auto`, `col-1`–`col-12`, `col-auto`, `col-md-12`/`6`/`4`/`3`/`auto`, `col-sm-12`/`6`/`4`/`3`/`auto`, `col-xs-12`/`6`/`4`/`3`/`auto`
  - **Tables & Dividers:** `table`, `table-striped`, `table-hover`, `table-scroll`, `divider` (`<hr data-content="..." />` renders a centered label on the divider)
  - **Tiles, Avatars & Steps:** `tile`, `tile-icon`, `tile-content`, `tile-title`, `tile-subtitle`, `tile-action`, `tile-centered`, `avatar`, `avatar-xs`, `avatar-sm`, `avatar-lg`, `step`, `step-item` (`<figure class="avatar avatar-sm text-bold mr-2" data-initial="1"></figure>` renders numbered circles)
  - **Code blocks:** `code`
  - **Backgrounds & Text utilities:** `bg-gray`, `bg-secondary`, `text-gray`, `text-muted`, `text-primary`, `text-secondary`, `text-success`, `text-warning`, `text-error`, `text-small`, `text-large`, `text-bold`, `text-italic`, `text-uppercase`, `text-left`, `text-center`, `text-right`, `text-break`
  - **Heading utilities:** `h4`, `h5`, `h6`
  - **Spacing utilities:** `p-0`, `p-1`, `p-2`, `px-2`, `py-1`, `py-2`, `pt-1`, `pt-2`, `pb-1`, `pb-2`, `pl-1`, `pl-2`, `pr-1`, `pr-2`, `m-0`, `m-1`, `m-2`, `mt-0`, `mt-1`, `mt-2`, `mb-0`, `mb-1`, `mb-2`, `my-1`, `my-2`, `mx-1`, `mx-2`, `mr-1`, `mr-2`, `ml-1`, `ml-2`
- **Automatic Spectre classes in the renderer:**
  - `<img>` automatically gets `img-responsive img-fit-contain p-centered c-hand my-2`.
  - `<table>` automatically gets `.table` when omitted (e.g., `<table>` → `class="table"`, `<table class="table-striped">` → `class="table table-striped"`).
  - `<hr>` automatically gets `.divider` when omitted (e.g., `<hr />` → `class="divider"`, `<hr class="my-2" />` → `class="divider my-2"`).
- **Heading hierarchy & Spectre typography:**
  - Each post card title renders as `<h3 class="h4 mb-2">` (`1.2rem`). Use `<h5>` (`1rem`) or `<h6>` (`0.8rem`) for in-post subheadings — avoid `<h2>` (`1.6rem`) and `<h3>` (`1.4rem`), which render larger than the card title.
  - `<blockquote>` automatically renders with Spectre's left border and padding (`border-left` and `padding: .4rem .8rem`).
  - Inline `<code>` automatically renders as an inline chip; for multi-line code blocks, use `<pre class="code"><code>...</code></pre>` so Spectre styles it as a full-width scrollable block.
- **Links (`<a href="...">`):** strict `https://` URLs only (no `http://`, `javascript:`, embedded credentials, or control characters). Clicking opens the link in the default browser via `shell.openExternal`.
- **Inline images (`<img src="...">`):** external `http(s)://` and `data:` image URLs are **blocked**. Use a relative filename in the same folder (`<img src="01.png" alt="Preview" />`); Helper maps it to the locked local `whats-new-media://` protocol and opens it in the click-to-zoom modal.

---

## 3. UI & Security Invariants (For Future Edits)

- **Pure Spectre.css light theme:** the window uses local copies of `spectre.min.css` and `spectre-icons.min.css`. `PhotoshopHelper/feedback/whats-new.css` **must stay layout-only** — zero hex/rgb/hsl colors, zero `color`/`background`/`font`/`border` properties, zero dark-mode overrides (`_tests_/whatsNewWindowSource.test.js` enforces this).
- **Strict CSP & Electron isolation:** `default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' whats-new-media:` (no `'unsafe-inline'`), zero `innerHTML`/`document.write`, zero timers, `contextIsolation: true`, `nodeIntegration: false`, no `alwaysOnTop`.
- **Testing exports:** any symbol exported solely for tests must have `// Exported for testing only` near `module.exports`.

---

## 4. Preview, Branch Testing & Release Checklist

- **Local preview (`npm start`):** set `__whatsNewDevCheck = 1` in `PhotoshopHelper/feedback/whats-new-window.js` to open the window on every dev launch without recording seen state; **always reset it to `0` before building**.
- **Testing remote sync before merging to `main`:** `news-updater.js` hardcodes `main` in `getDefaultTreeUrl()` and `getDefaultRawBaseUrl()`. To test remote sync and remote lazy loading on a feature branch before merging, temporarily change `main` to that branch name in both functions, push your posts, test in a packaged build, and restore `main` before merging.
- **Before publishing a release:**
  1. Replace or remove any `[PLACEHOLDER]` sample posts in `PhotoshopHelper/news/`.
  2. Set `"version"` and `"show-whats-new-on-update"` (`true` or `false`) in `PhotoshopHelper/package.json`.
  3. Confirm `__whatsNewDevCheck` is `0` and run `npm test` in `PhotoshopHelper/`.
