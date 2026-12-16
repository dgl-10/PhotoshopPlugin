# ✨ FromPS / ToPS — Free Photoshop bridge for AI inpainting workflows

[![Follow on X](https://img.shields.io/badge/Follow_on_X-%23000000.svg?style=flat&logo=X&logoColor=white)](https://x.com/DGLpixels) [![YouTube Channel](https://img.shields.io/badge/YouTube_Channel-FF0000.svg?style=flat&logo=youtube&logoColor=white)](https://www.youtube.com/@FromPSToPS) [![Manual](https://img.shields.io/badge/Manual-2563EB.svg?style=flat&logo=readthedocs&logoColor=white)](https://dgl-10.github.io/PhotoshopPlugin/manual/)

**Move Photoshop selections, masks, and AI-generated results between Photoshop and the image tools you already use.**

Photoshop's built-in AI is convenient, but many artists also use external tools. FromPS / ToPS is a workflow bridge. It turns browser-based tools, free tiers, or subscriptions (like Midjourney/Leonardo/ChatGPT), as well as high-end APIs, into a seamless Photoshop workflow, handling all the tedious manual work for you. Avoid paying for another per-generation wrapper and choose the provider/model that fits your project.

<img src="_screenshots/01/result_04/02.png" alt="plugin's basic workflow" width="1200">

> 🆕 **New:** your own AI agent can now work in the open Photoshop document — see [AI Agent for Photoshop](#-ai-agent-for-photoshop-mcp).

---

## Download

Release packages are available on the [GitHub Releases](../../releases) page:

- **Windows x64 installer** (`.exe`).
- **macOS DMG** (`.dmg`). For Apple Silicon (M1 or newer), take the file with `arm64` in its name; the other one is for Intel Macs. *Note: This is an unsigned build that is updated by hand and has not been tested by the author, who has no Mac.*

### 🪟 Windows Installation (SmartScreen)
Because this is a source-available project without a paid corporate certificate, Windows SmartScreen may show a blue "Windows protected your PC" warning. To install safely:
1. Click **More info** in the blue warning window.
2. Click the **Run anyway** button that appears.

### 🍏 macOS Installation (Unsigned Build)
Because the macOS build is currently unsigned, macOS Gatekeeper will block it by default with a "damaged app" or "unidentified developer" warning. To safely bypass this:

1. Always download the **.dmg** file (ignore the .zip file, you do not need it for a manual install).
2. Open the `.dmg` and drag the `PhotoshopHelper` app into your **Applications** folder.
3. To open it for the first time, **Right-click** (or Control-click) the app in your Applications folder and select **Open**. Click **Open anyway** in the security prompt.
4. *(Alternative for advanced users)* If macOS stubbornly blocks the app, open Terminal and run this command to clear the quarantine flag:
   `xattr -cr /Applications/PhotoshopHelper.app`

> 💡 **Next Step:** Once installed, follow the [Quick Start](#️-quick-start) guide below to set up the Photoshop plugin and get started.

---

## 🤔 The Problem

You've found an incredible AI that generates exactly what you need — maybe it's a browser-based tool (free/paid tier of ChatGPT, Google Gemini, or a Midjourney subscription you're already paying for) or a specific API. But getting images **in and out** of Photoshop is pure pain:

1. ✂️ Select area → Screenshot → Crop manually → Save file
2. 🎭 Draw mask separately for inpaint
3. 🌐 Open browser → Upload image → Upload mask → Generate
4. 💾 Download result → Open in Photoshop → Resize → Position → Align → Mask edges...
5. 😤 Repeat 10 times per project

**FromPS / ToPS eliminates steps 1–5 entirely.** One click out, one click back — seamlessly.

---

## 🎬 Video Demo (45 Seconds)

https://github.com/user-attachments/assets/5cc49ad5-6963-4f8f-b4a7-f4563ea18ef9

---

## 🚀 How It Works

<img src="_screenshots/01/result_03/hero.png" alt="plugin's basic workflow" width="1200">

### Step 1: Select & Capture

Select any area in Photoshop with any tool. Click **Capture**. Done.

The plugin automatically extracts:
- 📸 The image content of your selection
- 🎭 A pixel-perfect mask matching the exact shape of your selection
- 📐 Smart aspect-ratio fitting (1:1, 2:3, 3:4, 9:16) for maximum AI compatibility

### Step 2: Send to AI or to any image editor

Choose your path:

| Method | How |
|--------|-----|
| 🌐 **Anywhere Drag & Drop (or Copy/Paste)** | Drag & Drop your image + mask directly into ChatGPT / Midjourney / Gemini in your browser, or into any other program. |
| ⚡ **WebHelper Generation** | Generate in the built-in WebHelper — with your own API keys, or through an AI CLI on the plan you already pay for. |

### Step 3: Generate

Use the generated images and masks as a reference in your favorite AI tool. Drag and drop them directly into your browser, or generate in the built-in WebHelper.

### Step 4: Import Result

Got your results? Simply click **Paste** from clipboard or **Load File** in the ToPS panel to bring your generation into the plugin.

### Step 5: Place into Photoshop Document

Hit **Place Back** to finish the workflow. The plugin **automatically**:
- 🎯 Positions the result at the exact original coordinates
- 🔲 Wraps it in a Smart Object (non-destructive!)
- 🎭 Applies the original selection mask
- 🌫️ Adds Gaussian Blur to mask edges for seamless blending
- ↩️ Everything undoable with a single Ctrl+Z

<table>
  <tr>
    <td><img src="_screenshots/01/08_1.png" alt="result smart object" width="550"></td>
    <td><img src="_screenshots/01/09.png" alt="result smart object contents in original size" width="550"></td>
  </tr>
</table>

---

## ⚡ Built-in WebHelper: Your Local Generation Workspace

While the browser-based workflow is great, **WebHelper** is designed for those who need to generate images using their own **API keys**. It gives you a single local command center (`localhost`) that connects Photoshop directly to professional-grade AI models.

If you prefer using your own credentials for privacy, higher limits, or specific models — WebHelper handles the technical bridge. Your images and masks arrive there **automatically** from Photoshop, letting you generate, compare, and send results back in one click.

**Already paying for AI?** If you have an AI CLI installed and signed in on this computer — on your ChatGPT, Gemini, or Grok plan — WebHelper can generate through it, with no image API key needed. Your capture arrives from Photoshop automatically, results sit side by side, and the one you pick goes back without downloading or dragging files. One-time CLI setup is required (the supported CLIs are listed in **AI Agents & CLI Settings...** in the tray menu); these generators receive the image and the prompt.

<table>
  <tr>
    <td><img src="_screenshots/01/11.png" alt="WebHelper Source Tab with mask overlay and generation settings" height="550"></td>
    <td><img src="_screenshots/01/13.png" alt="WebHelper's generation results" height="550"></td>
  </tr>
</table>

### 🧩 Built-in API Providers (Infrastructures)
WebHelper is designed as a universal bridge. It includes modular **Response Handlers** that automatically manage the technical communication patterns of different AI architectures:

- **Universal Sync**: For direct APIs that return images immediately in the response (e.g., **SpaceXAI / Grok**).
- **FAL.ai Handler**: Optimized for FAL's asynchronous generation pipeline.
- **Replicate Handler**: Optimized for Replicate's asynchronous generation pipeline.
- **BFL.ai Handler**: Specialized polling engine for **Black Forest Labs (Flux models)** asynchronous generation pipeline.
- **Civitai Handler**: Async polling engine for **Civitai Orchestration API** workflows (supporting Qwen 2/3, Wan 2.7, Seedream via Yellow Buzz).

> [!TIP]
> This architecture allows you to add many API services that match one of the supported response patterns. The shared provider catalog updates automatically. To add your own providers or customize existing ones, edit `providers.user.json` in the settings folder shown by PhotoshopHelper. See `PhotoshopHelper/Providers_Configuration_Guide.md` and `PhotoshopHelper/Prompt_Providers_Configuration.md` for the format.
<img src="_screenshots/01/15.png" alt="Using Gemini chat with the Configuration Guide for adding a new provider">

---

### WebHelper Features:
- 🤖 **CLI generation**: Generate through an installed, signed-in AI CLI on your ChatGPT, Gemini, or Grok plan — no image API key
- 🖼️ **Reference images**: Attach additional reference images to guide the AI
- 🎭 **Mask overlay**: See exactly what the AI will inpaint (toggle: image / mask / overlay) — with providers that accept a mask
- 🔄 **Multi-task**: Send multiple selections from Photoshop — each becomes an independent task
- 📊 **Parameter memory**: Settings are preserved when switching between AI providers
- 📋 **One-click copy**: Copy result straight to clipboard and paste into Photoshop
- 🔁 **Re-generate**: Not happy? Tweak the prompt and generate again — previous results stay
- ⛓️ **Iterative Chaining**: Launch a new task directly from any generated result to build complex generation chains
- ✏️ **Text-to-image (T2I)**: Generate from a prompt without a Photoshop capture — choose an aspect ratio and run
- 🌐 **Works standalone**: WebHelper can also be used independently, without Photoshop

---

## 🎬 Video Demo 2 (100 Seconds)

https://github.com/user-attachments/assets/4891579d-1a0f-4fa3-847f-225eda7ca1b4

---

## 🤖 AI Agent for Photoshop (MCP)

*An optional tool — the capture and place-back workflow above works without it.*

**Your own AI agent, working in the document you have open.** Connect the agent you already use and ask in plain words:

> *"Make it warmer and more cinematic — but keep everything editable."*
>
> *"Make it black and white, but leave the red dress in color."*
>
> *"Which layer is causing this purple cast?"*

- 🧠 **Your plan, your model** — it runs on the AI subscription you already pay for, with the model you choose. Any agent application on this computer that supports MCP servers works: a terminal CLI, a desktop app, or an IDE extension (Claude Code, Codex, Grok, Antigravity, and others).
- 🗂️ **Your layers stay yours** — it works by rules written for Photoshop: tone and color on adjustment layers, original layers left intact. Every action is a separate named step in History, undone the usual way.
- 📚 **It knows Photoshop's quirks** — a built-in knowledge base of verified recipes covers the commands AI models usually get wrong, and it updates by itself.
- 🎯 **It can run the bridge for you** — the agent can press **Capture** and **Place Back** and generate through the providers configured in WebHelper.
- 🧬 **Procedural skin micro-texture (experimental)** — asks the agent to add local, editable skin and areola micro-texture layers (with two formula variants side by side so you can compare and adjust opacity yourself). This feature is experimental and has been tested mostly on images of young light-skinned women; images featuring other skin tones, age groups, or men have not been tested yet, so results there may be weaker.
- 🔌 **You hold the switch** — the agent reaches Photoshop only while **FromPS / ToPS AI…** is turned on in the panel menu, and the switch turns itself off after an hour without tasks.

> [!NOTE]
> Setup is done once, and a task takes minutes, not seconds — it is for work you would rather hand over than rush. A connected agent can run scripts that change the document, so connect only agents you trust. Setup steps are in the [manual](https://dgl-10.github.io/PhotoshopPlugin/manual/index.html#ai-agent).

---

## 🔒 Privacy and Security

PhotoshopHelper runs locally on your machine and is used for clipboard, drag-and-drop, optional WebHelper generation (API providers or a signed-in AI CLI), and the optional MCP server for AI agents.

Browser drag-and-drop workflows do not require API keys. API keys are only needed when you configure WebHelper API providers yourself; CLI generation runs on the plan of the CLI you signed in to.

To make the workflow work, the plugin/helper needs access to the local file system, clipboard, localhost communication, and network/API requests for the providers or browser tools you choose.

With CLI generation, PhotoshopHelper starts the CLI you installed, and the CLI sends the prompt and images to its vendor under your own account. With the AI agent, the agent's vendor receives whatever the agent reads — the document's structure, layer settings, and images of the canvas — and the agent can reach Photoshop only while **FromPS / ToPS AI…** is turned on in the panel. Procedural skin texture calculation runs completely locally on your machine with zero network access — see [SECURITY.md](SECURITY.md) for how anyone can verify the compiled formula modules independently, and [PRIVACY.md](PRIVACY.md) for full privacy details.

The plugin and Helper authenticate to each other with a token that PhotoshopHelper generates and delivers automatically — no setup step is required. See [SECURITY.md](SECURITY.md) for the full local access model.

Support reminders are based on a local usage counter; no usage data is sent for those reminders. See the FAQ below ("Is it free?") for when they appear.

The helper is not intended to be exposed as a public server. Keep it on localhost unless you understand the risks.

---

## 📦 What's in the Package

| Component | What it does |
|-----------|-------------|
| **FromPS / ToPS Plugin** | The Photoshop panel — capture selections, place results back |
| **PhotoshopHelper** | Background companion app — enables clipboard, drag & drop, WebHelper, local API access, and the MCP server for AI agents |

---

## 🛠️ Quick Start

1. **Launch PhotoshopHelper** — Install and run the companion app (it starts silently in your system tray / menu bar).
2. **Install the Photoshop Plugin (`plugin.ccx`)** — On first launch, the Setup Wizard opens. Click **"Open Plugin Folder"** and double-click **`plugin.ccx`** — Adobe Creative Cloud Desktop will automatically install it into **Adobe Photoshop 2024+**. *(If the window didn't appear, right-click the tray icon and choose **Settings…**)*.
3. **Open the panel in Photoshop** — Go to `Plugins → FromPS / ToPS`. The companion app pairs with the plugin automatically in the background (no manual token setup required).
4. **Start working!** 🎉 — Select any area, click **Capture**, drag or copy image & mask into your AI tool, and click **Place Back** when done.

> **Note:** The free browser drag-and-drop workflow requires **no API keys**. API keys (configured in `.env` via Settings) are only needed if you choose to use WebHelper with direct API providers.

![PhotoshopHelper running silently in the system tray.](_screenshots/01/14.png)

> 📖 **Every panel button and setting, with pictures:** see the [manual](https://dgl-10.github.io/PhotoshopPlugin/manual/).

---

## 💎 Why FromPS / ToPS?

| Workflow need | Manual browser workflow | FromPS / ToPS |
|---|---|---|
| **Capture selection** | Screenshot/crop/export by hand | One-click source capture |
| **Mask** | Draw/export separately | Pixel-perfect mask from Photoshop selection |
| **Aspect ratio** | Manual canvas/crop decisions | Smart fitting presets |
| **Import result** | Open, resize, align manually | Place back at original coordinates |
| **Edit safety** | Depends on import method | Smart Object + Layer Mask |
| **Iteration speed** | Slow and repetitive | Built for repeated tries |

FromPS / ToPS is not another model-specific generator. It is a bridge for workflows where you want to choose the image tool yourself.

---

## 🎯 Perfect For

- 🎨 **Digital artists & illustrators** — quickly iterate on inpaint variations
- 📸 **Photo retouchers** — seamlessly remove/replace objects
- 🎮 **Concept artists** — generate environment or character variations
- 💼 **Freelancers** — speed up workflows while choosing the best AI models
- 🧪 **AI enthusiasts** — compare outputs from different models side by side

---

## ❓ FAQ

**1. Does it generate images by itself?**
No, it is a bridge with no image model of its own. It sends your Photoshop selections to the AI tool of your choice (a browser tool, an API provider, or an AI CLI you are signed in to) and brings the results back.

**2. Do I need API keys?**
Not for the browser drag-and-drop workflow. In WebHelper you need either API keys for direct API providers, or an installed and signed-in AI CLI, which runs on your existing ChatGPT, Gemini, or Grok plan.

**3. Does it send my images anywhere?**
If you use the browser drag-and-drop, the images go to whatever website you drop them into. If you use WebHelper, the images are sent directly from your local machine to the API provider you configured, or — with CLI generation — to the vendor of the CLI you signed in to. If you connect an AI agent, its vendor receives what the agent looks at in the document. There are no middleman servers.

**4. Is it free?**
Yes. Every feature of FromPS / ToPS is free, with no subscription and no usage limits of its own. The AI services you use with it set their own prices and limits. Reminders count your actions on your computer, and no usage data is sent online. Light use stays quiet. After regular use you see a reminder that you can close at once. If you use the tool heavily and have no supporter key, the reminder stays on top of other windows and its Close button unlocks after 15 seconds. Photoshop and agents are not blocked while it is open, and you can drag it aside. A supporter key from [Gumroad](https://dgl10.gumroad.com/l/photoshop-plugin) removes the 15-second wait and snoozes reminders for a long stretch of heavy use.

**5. Is this open-source?**
No. FromPS / ToPS is source-available for transparency under a NonCommercial license ([CC BY-NC-SA 4.0](LICENSE)), except for the four compiled skin-texture formula modules (`PhotoshopHelper/skin-texture/*.wasm`), whose source code stays private and which are licensed separately under [LICENSE-SKIN-TEXTURE.txt](LICENSE-SKIN-TEXTURE.txt). The binary license lets you use them for free inside FromPS / ToPS (including for commercial client retouching) and explicitly allows independent security verification.

**6. Can I use the *generated images* for commercial client work?**
Yes. FromPS / ToPS does not claim rights over your outputs — including images textured with the procedural skin modules. Usage rights for generated or processed images depend on your rights to the input material and on the terms of any AI tool or API provider you used. The licenses restrict the software, not your artwork: you may not sell the software, and you may not take the skin-texture formula modules out of PhotoshopHelper or use them in anything else, paid or free.

**7. Do I need to configure anything for the plugin to talk to PhotoshopHelper?**
No. PhotoshopHelper pairs itself with the plugin automatically on startup. If the panel ever reports that the Helper is "not paired," copy the token from the tray menu (Access Tokens) into the plugin's Settings dialog as a one-time fallback.

**8. Can an AI agent change my Photoshop document?**
Only if you connect one yourself and turn on **FromPS / ToPS AI…** in the panel menu. While it is on, the agent can inspect the open document and run Photoshop scripts in it; each action is a named step in History, and the switch turns itself off after an hour without tasks. With it off, no agent can reach Photoshop.

---

## 🖥️ System Requirements

- Adobe Photoshop 2024 (v24.0.0+)
- Windows 10/11
- macOS: a build for Apple Silicon and Intel is published. It is not signed or notarized, so macOS asks you to confirm the first launch, and updates are installed by hand: the app opens the latest release page. The author has no Mac and has not tested this build, so reports are welcome.
- Internet connection (for AI services)

---

## 📜 License

This project uses two licenses by component:

- **Plugin, Helper, and documentation** (`LICENSE`): source-available under the [Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License](http://creativecommons.org/licenses/by-nc-sa/4.0/). You may use the unmodified software for personal or paid commercial creative work, and you are free to **Share** and **Adapt** the source code for non-commercial purposes under Attribution (BY), NonCommercial (NC), and ShareAlike (SA) terms. You may not sell, monetize, or commercially redistribute the software code or offer it as a paid service.
- **Compiled skin-texture formula modules** (`PhotoshopHelper/skin-texture/*.wasm`, governed by [LICENSE-SKIN-TEXTURE.txt](LICENSE-SKIN-TEXTURE.txt)): not open source and not covered by CC BY-NC-SA 4.0. Use them freely inside PhotoshopHelper, for yourself and for paying clients; your pictures, layers, and PSD files are yours. **Please leave them there: using these files outside PhotoshopHelper, in another app, plugin, website, or service, is not allowed, paid or free. Neither is copying or rebuilding the formulas.** If you share your own modified version of PhotoshopHelper, remove these files first; a fork you make to contribute to this project may keep them. Anyone is welcome to check that they are safe. Need something else? Ask first.

**Note on Commercial Usage of Output:** 
FromPS / ToPS does not claim rights over your outputs (including skin-textured layers and PSDs). The software restrictions apply to the *software code and binary modules*, not to your image files or client retouching work. Usage rights for AI-generated images depend on your rights to the input material and on the terms of the AI tool or API provider you used.

---

## 🤝 Contributing & Feedback

Found a bug? Have an idea? [Open an issue](https://github.com/dgl-10/PhotoshopPlugin/issues/new/choose) or send a pull request on GitHub!

No GitHub account? Send your feedback through the [feedback form](https://tally.so/r/laNBkv) — no account needed. In Helper, the tray menu item **Send Feedback** offers the same form, with your Helper version and operating system filled in, and **GitHub Issues** for people who have an account. See [SUPPORT.md](SUPPORT.md) and [PRIVACY.md](PRIVACY.md) for details.
