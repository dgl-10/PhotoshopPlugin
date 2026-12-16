# Support

FromPS / ToPS connects Photoshop to external browser tools and optional API providers. Support is organized by the part of the workflow that failed.

## Before opening an issue

1. Install the latest package from [GitHub Releases](https://github.com/dgl-10/PhotoshopPlugin/releases).
2. Confirm that PhotoshopHelper is running in the system tray.
3. Confirm that Photoshop is version 24.0 or newer.
4. For WebHelper, open `http://localhost:18345/webhelper` and verify that the required provider key is configured.
5. If a plugin action reports "Helper not paired" rather than "Helper not running," the
   Helper is reachable but did not recognize the plugin's credentials. Reopen the panel
   (pairing is automatic and refreshes periodically), or copy the token manually from the
   Helper tray menu (**Access Tokens → Copy Plugin Pairing Token**) into the plugin's
   Settings dialog.
6. For CLI generation, confirm that the CLI works on its own in a terminal and is signed in,
   and that in **AI Agents & CLI Settings...** (Helper tray menu) it is **Enabled**, ticked for
   **Image**, and has a **Medium** model selected. Otherwise WebHelper does not offer the
   **CLI Native Image Generator**.
7. For the AI agent, open **AI Agent for Photoshop → AI Assist...** from the Helper tray menu
   and check that:
   - on Windows, the access key is shown as saved (**Access Tokens → Save Token to User Environment...**). On macOS that command only shows a note and AI Assist never marks the key as saved, so copy the key with **Copy Local API Token** and export `PHOTOSHOP_HELPER_LOCAL_API_TOKEN` in your shell profile;
   - the agent was restarted after the key was saved and after the server was registered;
   - **FromPS / ToPS AI...** is turned on in the panel menu and the window shows
     **Connected**. The line turns itself off after an hour without tasks.
8. Retry with a non-sensitive test image.

## Feedback without a GitHub account

You do not need a GitHub account to tell the author about a bug, an idea, a question, a quick rating of the features you use, or a result you want to show. Use the [feedback form](https://tally.so/r/laNBkv): choose what it is about, write your message (or just rate the features without writing text), and optionally add a small image and a way to reach you. In Helper, right-click the tray icon and choose **Send Feedback**. Then pick **Feedback form (no GitHub account needed)...** to open the same form with your Helper version and operating system already filled in, or **GitHub Issues (needs a GitHub account)...** to open GitHub's list of issue forms. The "what's new" window offers the same two choices. The GitHub issue forms below stay available.

The same rule applies as for issues: never put API keys, supporter keys, `.env` contents, or private client images into a message or an upload. For security problems, follow [SECURITY.md](SECURITY.md) instead.

## Bug reports

Use the [bug report form](https://github.com/dgl-10/PhotoshopPlugin/issues/new?template=bug_report.yml). Include:

- operating system and architecture;
- Photoshop, plugin, and PhotoshopHelper versions;
- the affected workflow: Capture, Save, Copy/Paste, Drag Out, Send to WebHelper, API generation, CLI generation, AI agent, Skin micro-texture (experimental), or Place Back;
- exact reproduction steps;
- a redacted error message or log excerpt;
- provider and model name when the problem is API-specific;
- for CLI generation: the CLI and its version and the model selected;
- for the AI agent: the agent application (and whether it is a terminal CLI, desktop app, or IDE extension), its version, the model, the task as you asked it, and the report shown in the AI Assist window.

The author has no Mac and cannot reproduce macOS problems directly, so exact steps and the macOS version help more than usual there.

Never post API keys, supporter keys, `.env` contents, private client images, purchase details, or unredacted personal paths.

## Feature requests

Use the [feature request form](https://github.com/dgl-10/PhotoshopPlugin/issues/new?template=feature_request.yml). Explain the artist workflow and the manual steps the proposal would remove.

## Third-party services

The project cannot resolve provider outages, moderation decisions, pricing, billing, account restrictions, or output-usage rights for ChatGPT, Gemini, Midjourney, FAL, Replicate, BFL, SpaceXAI, or other services. Contact the relevant provider for those issues.

The same applies to the AI CLIs and agent applications (Claude Code, OpenAI Codex, SpaceXAI Grok, Google Antigravity, and others): installation, sign-in, subscription limits, and the quality of an agent's work are the vendor's side. CLI vendors also change their command-line options between versions; if CLI generation stopped working right after a CLI update, report it with the CLI version so Helper can be adjusted.

## The support reminder window

Heavy use brings a support reminder. Without a supporter key, after enough actions it stays on top of other windows and its Close button unlocks after 15 seconds. Photoshop and agents are not blocked while it is open; drag the window aside and keep working. A supporter key removes the 15-second wait. This is how the reminder is meant to work, not a malfunction.

## Supporter-key questions

For purchase or supporter-key problems, contact the seller through the [Gumroad product page](https://dgl10.gumroad.com/l/photoshop-plugin). Do not publish the key or receipt in a GitHub issue.

## Security reports

Do not use a public issue for security vulnerabilities. Follow [SECURITY.md](SECURITY.md).
