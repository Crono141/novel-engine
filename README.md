# Novel Engine (community fork)

> **This is a community-maintained fork** of [Novel Engine](https://github.com/john-paul-ruf/novel-engine) by John Paul Ruf, under the same [AGPL-3.0](LICENSE) license. It is not affiliated with or endorsed by the original author, and it is separate from any paid product sold under the Novel Engine name. See [What's different in this fork](#whats-different-in-this-fork).

# Pitch to Publish - Youtube Demo
[![Pitch to Publish - Demo](https://img.youtube.com/vi/OBsg2iKu_Io/maxresdefault.jpg)](https://www.youtube.com/watch?v=OBsg2iKu_Io)

**A Desktop Publishing Studio for Novels**

**Ten books on Amazon. Built with seven AI editors in one app.**

Novel Engine is a desktop app that pairs you with a full editorial team — a story coach, ghostwriter, first reader, developmental editor, task master, copy editor, and publisher — all running locally on your machine.

*Your manuscript stays on your laptop. Your copyright stays yours.*

<p>
  <a href="https://github.com/Crono141/novel-engine/releases/latest"><b>⬇ Download for Windows</b></a> ·
  <a href="https://github.com/Crono141/novel-engine/releases/latest"><b>⬇ Download for Linux (AppImage)</b></a>
</p>

*macOS builds are paused for now (unsigned, and GitHub's macOS build machines have been unreliable). On a Mac, run it [from source](#getting-started-from-source), or use the original author's [last macOS release](https://github.com/john-paul-ruf/novel-engine/releases/latest) (without this fork's changes).*

### Books built with Novel Engine

[The Last Compiler](https://www.amazon.com/dp/B0GTPJWFQ7) · [The Lien](https://www.amazon.com/dp/B0GT13J22M) · [Cleartext](https://www.amazon.com/dp/B0GTN8DRM8) · [Project Sephirot](https://www.amazon.com/dp/B0GJ6S4N9G) · [The Recursive Archivist](https://www.amazon.com/dp/B0GTP2KB7Q) · [Day One](https://www.amazon.com/dp/B0GTQKZQSY) · [Reset](https://www.amazon.com/dp/B0GT6Z8T7Y) · [The Empty Orbit](https://www.amazon.com/dp/B0GT2JP9D5) · [The Keeper's Frequency](https://www.amazon.com/dp/B0GTF4H6F8) · [Junk Souls](https://www.amazon.com/dp/B0GTMGN843)

I asked Claude and ChatGPT to audit ten books made in the MVP and this product with extended thinking on - [here are the results](https://john-paul-ruf.github.io/novel-engine/evaluation.html)

![Your manuscript, front and center](screenshots/Screenshot%202026-07-08%20at%203.21.28%E2%80%AFAM.png)
*The Manuscript view — your chapters on the left, your prose on the page. Read it like a book, or open the editor and write in it yourself.*

- **Pitch to Published** — A 15-step pipeline takes your idea from a rough pitch to an export-ready manuscript (DOCX/EPUB) you can upload to KDP or send to an editor — then research agents and publishers, generate personalized query letters, and track submissions.
- **Your Voice, Protected** — An interview with Verity, the ghostwriter, captures your prose style in a Voice Profile. Every draft sounds like you — and you can edit any chapter by hand, with your changes tracked and respected.
- **Privacy-First** — Runs on the AI you choose: your Claude account, or free local models via Ollama. There is no Novel Engine cloud. Your drafts never leave your machine except to the AI service *you* connect.

---

## Your Words Are Yours

> **📄 Your content is yours.** Novel Engine is AGPL-licensed **open-source software**, but the license applies to the *application code only*. Manuscripts, pitches, outlines, story bibles, and exported books you create with it are **your exclusive property** and are **not** covered by the AGPL. Nothing about using Novel Engine open-sources, licenses, or encumbers your writing in any way. Publish on Amazon, sell the film rights, keep it in a drawer — it's yours.

---

## Getting Started (from an installer)

### 1. Download and install

Grab the installer for your platform from the [Releases page](https://github.com/Crono141/novel-engine/releases/latest).

**macOS (.dmg)** — ⚠️ *The macOS app is currently **not signed or notarized by Apple*** (no Apple Developer account yet). The first time you open it, macOS will warn you and refuse to open it the normal way. This is expected. To open it:

1. Drag **Novel Engine** to Applications
2. **Right-click** (or Control-click) the app → **Open** → **Open**
3. If macOS still blocks it: open **System Settings → Privacy & Security**, scroll down, and click **"Open Anyway"** next to the Novel Engine message

You only have to do this once.

**Windows (installer .exe)** — Windows SmartScreen may show *"Windows protected your PC."* Click **More info → Run anyway**. (Same reason: the installer isn't code-signed yet.)

**Linux (AppImage)** — one file that runs on any distribution, nothing to install: make it executable (`chmod +x Novel-Engine-*.AppImage`, or tick "Allow executing" in your file manager's properties) and double-click it. On Ubuntu 24.04 and later, if it exits with a sandbox error, start it with `--no-sandbox`.

### 2. Connect an AI

Novel Engine doesn't ship with an AI inside — it drives one you connect. You need **one** of these:

| Option | Cost | Setup |
|--------|------|-------|
| **Claude** *(recommended — best prose)* | Claude subscription | Install [Node.js](https://nodejs.org) (big green button), then open Terminal and run:<br>`npm install -g @anthropic-ai/claude-code` and `claude login` |
| **Ollama** *(free, 100% local & private)* | Free | Install [Ollama](https://ollama.com/download) (normal app installer), then in Terminal: `ollama pull` a model of your choice |
| **Codex CLI** | OpenAI account | If it's installed, Novel Engine finds it automatically |

That Terminal step is the most technical thing you'll ever have to do — the app handles everything else. (More backends — llama-server and any OpenAI-compatible endpoint — are covered in the [technical guide](./TECHNICAL.md).)

### 3. First launch

The **Onboarding Wizard** takes it from there:

1. **Welcome** — what you're looking at
2. **Provider Setup** — the app checks for Claude / Codex / Ollama and tells you what it found
3. **Model Selection** — pick the AI model to write with (you can change it anytime in Settings)
4. **Author Profile** — a short "who you are as a writer" note the agents read (or skip it)
5. **Ready** — name your first book and go

A guided tour starts automatically, and a floating **Help** assistant (bottom of the icon rail) can answer "how do I…" questions at any time.

---

## Getting Started (from source)

If you'd rather run it from code — this is the whole thing:

```bash
git clone https://github.com/Crono141/novel-engine.git
cd novel-engine
npm install
npm run download-pandoc   # optional — enables DOCX/EPUB export
npm start
```

You'll need [Node.js](https://nodejs.org) 22 (LTS) installed first. Newer major versions such as Node 26 are not supported yet: the SQLite module doesn't build and several tests fail. Full build and packaging instructions are in the [technical guide](./TECHNICAL.md).

---

## Meet Your Editorial Team

| Agent | Role | What they do for you |
|-------|------|----------------------|
| **Spark** | Story Coach | Talks through your idea, then writes the pitch — premise, themes, characters, hook |
| **Verity** | Ghostwriter | The only agent that writes prose. Learns your voice from an interview, drafts every chapter in it, and implements revisions |
| **Ghostlight** | First Reader | Reads your manuscript cold — no notes, no context — and tells you what a real reader would feel |
| **Lumen** | Developmental Editor | Deep structural assessment: character arcs, pacing, scene necessity, theme, narrative logic |
| **Forge** | Task Master | Turns all the feedback into a prioritized, step-by-step revision plan |
| **Sable** | Copy Editor | Grammar, consistency, and mechanical polish, with an audit report and style sheet |
| **Quill** | Publisher | Final audit plus publication metadata — title, description, keywords, categories, back-cover copy. Also researches agents and publishers, generates personalized query letters, and tracks your submission targets |

Every agent's instructions are a plain text file on your computer that you can read and edit — no black boxes.

## From Pitch to Published: the Pipeline

Your book moves through **15 phases**, each with a clear deliverable. Nothing advances until *you* confirm it — the app never runs ahead of you.

| Stage | Phases | What you end up with |
|-------|--------|----------------------|
| **Conceive** | Story Pitch → Story Scaffold | A pitch document, scene outline, and story bible |
| **Draft** | First Draft | Every chapter drafted in your voice (one click can auto-draft the whole book, chapter by chapter, with quality checks) |
| **Assess** | First Read → Structural Assessment | A reader report and a developmental edit |
| **Revise** | Revision Plan → Revision → Second Read → Second Assessment | A prioritized task list, the revision executed session by session with your approval, then fresh reads to confirm it worked |
| **Polish** | Copy Edit → Fix Planning → Mechanical Fixes | A line-level audit and the fixes applied |
| **Ship** | Build → Publish & Audit → Query Agents | Your manuscript compiled to Markdown, DOCX, and EPUB, plus publication metadata — then Quill researches agents and publishers, generates query letters, and tracks submissions |

## What Else Is In The Box

- **Query Manager** — after your book is published, Quill can research agents and publishers using web search, auto-populate submission targets, generate personalized query letters, and track your submission status — all in a dedicated view with filters and per-field AI fill
- **Web search for all providers** — every AI backend (Claude, Ollama, llama-server, Codex) can search the web for research, so Quill's query-target research works regardless of which provider you use
- **Pitch Room** — brainstorm freely with Spark; keep, shelve, or discard ideas before they become books
- **Write in it yourself** — the chapter editor is yours too; your edits get an EDITED badge, you can see a diff of exactly what you changed, and Verity is shown your edits so revisions respect them
- **Import your manuscript** — bring an existing book (Word or Markdown) in; chapters are detected automatically, and the AI can backfill the outline, bible, and voice profile from your text
- **Version history everywhere** — every change to every file is snapshotted; view any two versions side by side and restore with one click
- **Hot Take** — a one-click gut-reaction read of your whole manuscript
- **Motif Ledger** — tracks recurring imagery, foreshadowing, and overused phrases across the book
- **Series support** — group books into a series with a shared series bible for cross-volume continuity
- **Statistics** — word-count growth, usage, and cost estimates in friendly charts
- **Command palette** — press **⌘K** (Ctrl+K) and jump to any chapter, phase, or action
- **Works offline-ish** — with Ollama, the entire pipeline runs on your machine with no internet at all

*(The full feature reference, with all the machinery underneath, lives in the [technical guide](./TECHNICAL.md).)*

---

## Screenshots

| | |
|---|---|
| ![Library](screenshots/Screenshot%202026-07-08%20at%203.20.46%E2%80%AFAM.png) | ![The Workspace](screenshots/Screenshot%202026-07-08%20at%203.20.55%E2%80%AFAM.png) |
| *Library — your bookshelf, with progress per book* | *Workspace — the pipeline on the left, your editor in chat* |
| ![Manuscript Editor](screenshots/Screenshot%202026-07-08%20at%203.21.31%E2%80%AFAM.png) | ![Command Palette](screenshots/Screenshot%202026-07-08%20at%203.21.12%E2%80%AFAM.png) |
| *Editing Verity's draft yourself — every change tracked* | *Command palette — jump anywhere with ⌘K* |
| ![Providers](screenshots/Screenshot%202026-07-08%20at%203.21.58%E2%80%AFAM.png) | ![Model Selection](screenshots/Screenshot%202026-07-08%20at%203.22.03%E2%80%AFAM.png) |
| *Connect Claude, Codex, or Ollama* | *Pick any model from any connected AI* |

---

## Common Questions

**Do I need to pay for AI?**
If you use Claude (recommended for prose quality), you need a Claude subscription — Novel Engine drives the same Claude Code CLI your subscription already covers. If you use Ollama, it's completely free and runs on your own hardware.

**Where is my book stored?**
As plain Markdown files in a folder on your computer (shown in Settings). No proprietary format, no lock-in — you can open your chapters in any text editor, forever.

**Is my writing private?**
Novel Engine has no cloud, no accounts, and no telemetry. Your text is sent only to the AI backend you connected — and if that's Ollama, it never leaves your machine at all. The only other connection it makes is an anonymous check of this project's GitHub releases at startup, to tell you when a new version is out; turn it off in **Settings → Appearance → About**.

**Will using this affect my copyright?**
No. See [Your Words Are Yours](#your-words-are-yours) above — the open-source license covers the app's code, not your writing.

**Something broke / I'm confused.**
Click the **Help** bubble in the app, or open an [issue on this fork](https://github.com/Crono141/novel-engine/issues). Please don't send fork problems to the original author.

---

## For Developers

All the engineering detail lives out of the way:

- **[TECHNICAL.md](./TECHNICAL.md)** — architecture, tech stack, project structure, AI backend internals, database schema, building installers
- **[docs/architecture/](./docs/architecture/ARCHITECTURE.md)** — layer-by-layer architecture documentation
- **[CHANGELOG.md](./CHANGELOG.md)** and **[RELEASE_NOTES.md](./RELEASE_NOTES.md)** — what's changed

Novel Engine is built with Electron, React, and TypeScript in a clean five-layer architecture, and it's open source under [AGPL-3.0](LICENSE). Contributions and bug reports for this fork are welcome on [its issue tracker](https://github.com/Crono141/novel-engine/issues).

---

## What's different in this fork

This fork was started on 2026-12-09 from the original repository at commit `7db84b6` (the original author's last change, 2026-11-21). Changes since then:

- **A real WYSIWYG editor.** The Manuscript view is now Reader | Editor | RAW. Editor is a word-processor-style editor with a toolbar (headings, bold, italic, underline, strikethrough, alignment, lists, checklists, quotes, scene breaks, tables) and the Reader's typesetting. RAW is the plain Markdown text, as before. Chapters stay plain Markdown, and the editor only rewrites what you change: untouched paragraphs are saved byte for byte.
- **Aligned and underlined text in exports.** Centered, right-aligned and justified paragraphs (and underline) come out formatted in DOCX and EPUB.
- **Linux AppImage** instead of .deb/.rpm: one file for every distribution. Every release is built and smoke-tested on Linux and Windows (including a silent install on Windows) before it is published.
- **llama-server: budget against the server's real context size.** The agent loop and context building now use each model's per-slot `n_ctx` from llama-server's `/props` (including router mode) instead of assuming 250K tokens, so long agent runs compact before they overflow. ([upstream PR #20](https://github.com/john-paul-ruf/novel-engine/pull/20))
- **Chat titles appear right away.** A new conversation shows its title as soon as the first message is sent, instead of staying "Untitled" until restart. ([upstream PR #21](https://github.com/john-paul-ruf/novel-engine/pull/21))
- **Up-to-date foundation.** Electron 33 → 45 (Chromium 156, current security fixes), React 19, Vite 8, Vitest 5, TypeScript 7, Electron Forge 8 and current versions of the other dependencies. Known build-time audit findings that remain are in the macOS DMG tooling (no fix published yet) and in `tar` used by the native-module rebuild step.
- **Linux display fix.** The app starts on X11 (XWayland) by default, because Electron 45's native Wayland mode crashes the GPU process on some AMD graphics drivers. Pass `--ozone-platform=wayland` to opt in to native Wayland.
- **Developer setup.** Node 22 is pinned (`.nvmrc`), `npm ci` works again, `npm test` no longer crashes after `npm start`, and CI runs the type check and tests on every push and pull request.

The full list of changes is in the git history. Changes from the original repository are merged in when they appear.

---

## License

The application code is licensed under [AGPL-3.0-only](LICENSE).

> **Reminder:** the license covers the app's source code. **Everything you write with the app is yours alone** — manuscripts, outlines, exports, all of it. See [Your Words Are Yours](#your-words-are-yours).

---

# Dedication
*To everyone who has an idea for a good book but doesn't know how to craft it, this is for you...*

*For everyone else who may be impacted by this work, or whose sensibilities I have offended.*
*I am so sorry.  I just wanted to write my memoir and found out it is easier to write fiction than fact. This is the result.*
