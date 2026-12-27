# Connected Reading

A Chrome extension for tracking how your ideas evolve. Every idea has a dossier showing what supports it, what contradicts it, and what remains unresolved — without ever losing track of where each excerpt came from. Everything is local: one user, no external services, and no third-party keys required.

The core works entirely inside the extension: no server, no database to install, no token, and no internet connection needed for local features.

## Installation

In `chrome://extensions`, enable Developer mode, then **Load unpacked** → select the `extension/` folder (or the folder where you unpacked the release package). Chrome 151 or later is required to open PDFs while browsing; on earlier versions the manual reader is available instead.

## Your data

Everything is saved automatically in IndexedDB inside your Chrome profile — you do not need to export anything to keep it.

- **Uninstalling the extension or deleting your profile deletes your data.** Make backups: side panel → **Anotaciones** → **Tus datos: guardado y copias** → **Crear copia de seguridad** ("Create backup").
- **Recuperar copia de seguridad** ("Restore backup") validates the entire file and writes it in a single transaction. It never duplicates or overwrites what you already have: if something differs, it keeps the local copy and reports the difference.
- A backup includes sources, annotations, PDF anchors, relations, and history. It does **not** include the PDF files themselves, the URLs they were opened from, or file access grants: after restoring on another machine, reopen each PDF and the highlights will reappear.
- There is no cross-browser sync and no custom encryption.
- An unpacked extension has an ID tied to its folder: if you move the folder, Chrome treats it as a different extension with no data. Make a backup first.

If you previously used a version with a backend, its JSON export can be restored here.

## Usage

1. Select text → right-click → **Guardar en Connected Reading** ("Save to Connected Reading").
2. Choose a label and write your note:

| Label | Link to an idea |
|---|---|
| Idea / Contexto (Idea / Context) | none; opens its own dossier, where you decide whether it is an idea or context |
| Respalda (Supports) | required |
| Contradice (Contradicts) | required |
| Pregunta abierta (Open question) | optional; can be resolved and reopened |

3. **Expedientes** ("Dossiers") shows each idea with its status, evidence, questions, and timeline. Every support or contradiction has **exactly one** target idea. You can change that target from the annotation or **retirarla del expediente** ("remove from dossier"): the link is closed with a timestamp, moves to **Vínculos anteriores** ("Previous links"), and stops counting. Nothing is deleted.
4. **Anotaciones** ("Annotations") lets you search, edit, relabel, and relate entries. **Grafo** ("Graph") shows the ideas of a document (see below).
5. **Exportar contexto (Markdown)** ("Export context") in **Tus datos** prepares ideas, evidence, and sources for sharing with an AI (it is not a backup). Each dossier can also be exported from its own view.

The status (**Sin contrastar, Con respaldo, Cuestionada, En tensión** — Untested, Supported, Challenged, In tension) describes the evidence you have stored; it does not say whether an idea is true.

## Idea graph

One graph per document (each PDF or web page; each OCR capture counts as a separate document). Its nodes are confirmed ideas only; evidence and questions are inspected in each idea's dossier.

- **Idea or context:** after saving an Idea / Contexto, choose **Crear como idea** ("Create as idea") or **Guardar como contexto** ("Save as context"). This can be changed later. Contexts stay in Dossiers and Annotations, outside the graph.
- **Targets:** only a confirmed idea can receive new evidence, questions, or relations. Two ideas are always related with an explicit justification. Previous links are preserved.
- **Por confirmar** ("To confirm"): items with no choice yet. Older annotations that already had evidence, or questions linked while they were Idea / Contexto, count as ideas.
- **Restoring a backup** over existing data does not change the classification of existing items and does not add links toward contexts or pending items; skipped items are listed. To recover them, confirm the idea and restore again.
- **Relations:** `depende de` (depends on), `desarrolla` (develops), `apoya` (supports — directed); `contradice` (contradicts) and `complementa` (complements — undirected). Only between ideas in the same document, with a mandatory justification (500 characters). Removing one closes it with a timestamp; while active relations exist, an idea cannot become context or change its label.
- **Connecting:** click a node → **Conectar con otra idea** ("Connect to another idea") → type, idea, and justification → **Crear conexión** ("Create connection"). Dragging a node only moves it (positions are not persisted). Click a line to inspect or remove the relation. The graph also supports zoom, fit, and fullscreen.
- Relations created before this schema keep their original names and are drawn as dashed lines.

### Active reading from the graph

Clicking a node or an edge shows a contextual detail panel without leaving your study flow:

- **Evidence relation** (fragment/type/source/page): shows the original excerpt, source, and page/location when available. **Ir al origen** ("Go to source") is enabled only when there is valid PDF provenance (document SHA-256 and exact page); it opens the PDF at that page and focuses/highlights the original annotation. Web pages, OCR captures, and items without an exact location degrade gracefully: the action is disabled with an explanation (and a web link when applicable), never silently hidden.
- **Idea-to-idea relation**: visually distinguished from evidence, shows the relation type, direction, and explicit justification.

### Deterministic study sheet / review script

In the Graph view, **Hoja de estudio / Guión de repaso (Markdown)** generates a linear, 100% deterministic Markdown document (no AI) from a connected subgraph of a chosen node or from a manual selection of confirmed ideas. It can be previewed, copied, or downloaded as `.md`.

Section order:

1. **Conceptos base** — ideas with no dependency inside the selection.
2. **Desarrollo e ideas dependientes** — topologically ordered by `depende de` relations; each idea connection includes its relation type (`dependencia`, `desarrollo`, `apoyo`, `contradicción`, `complementariedad`) and explicit justification.
3. **Evidencias y tensiones pendientes** — supports, contradictions, and open questions kept strictly separate (no "veracity level"; contradictions are never hidden).
4. **Procedencia documental** — original excerpt, source name, and page/location when available (web and OCR entries degrade without breaking export).

Dependency cycles are detected without looping forever: they are warned about in the UI and listed in a separate section for manual review. An isolated confirmed idea still produces a sheet with its evidence and provenance. This feature is read-only: it never modifies storage, backups, or history.

### Devil's advocate / Exam questions (optional AI)

A decoupled, optional panel (**Abogado del diablo / Preguntas de examen**) generates 2–3 demanding questions that cross the selected ideas, their relations, assumptions, edge cases, and contradictions; each question lists which ideas/relations it tests. Results are **ephemeral**: nothing is written to the graph, annotations, or history (copy or discard only). There is no "Save as open question" action because the current evidence model requires a single destination with document provenance, which a generated question does not have.

Configuration is limited to three providers: **Gemini**, **Claude**, and **OpenAI**, plus an editable model name. Only the provider and model are stored locally in `chrome.storage.local`; the API key stays in memory for the current session and is never persisted or included in backups/exports. Without configuration or an API key, the feature simply stays disabled and the rest of the extension works normally.

- **OpenAI:** Chat Completions endpoint with `Authorization: Bearer <API_KEY>`.
- **Gemini:** native `generateContent` endpoint (`key` query parameter), `system_instruction`/`contents` payload.
- **Claude (Anthropic):** native Messages endpoint (`x-api-key`, `anthropic-version`), `system`/`messages` payload. Anthropic's API blocks direct browser/extension calls via CORS; failures are reported clearly and suggest a compatible local proxy or another provider.

Chrome MV3 does not grant host permissions to external endpoints in this extension, so requests to external providers can be blocked by CORS/origin permissions; errors are shown as clear, recoverable messages without mutating confirmed data. No API keys are hardcoded and no provider is required.

## Local OCR (text and math formulas)

The capture panel (**Capturar**) includes **Capturar texto de una imagen (OCR local)** with two modes:

- **Text (Spanish / English):** local Tesseract.js v5 with bundled language data, no external service.
- **Math formula (LaTeX):** local TeXlet int8 ONNX model with ONNX Runtime Web WASM; a KaTeX-rendered preview lets you verify the LaTeX before saving.

OCR reads from a capture (`getDisplayMedia`) and fills an **editable draft** only. Only extracted text/LaTeX and metadata are ever stored (source kind `IMAGE_OCR`); **images are never saved**. OCR captures count as separate documents, have no page location, and degrade gracefully in provenance-aware views.

## PDF

Open a PDF as usual (link or local file): it is shown in Connected Reading at the same URL. Select text, choose a highlight color, and complete the note in the side panel with the same rules as on the web. Colors: Idea = yellow, Supports = green, Contradicts = red, Question = blue; the label name also appears in the margin. Requires Chrome 151 or later.

- **Back to Chrome's viewer:** uncheck **Abrir los PDF con Connected Reading** ("Open PDFs with Connected Reading") in the side panel under **Opciones avanzadas** ("Advanced options"), preserved across restarts, or use **Visor de Chrome** for the open document.
- Embedded PDFs in web pages are not intercepted. Corrupted or password-protected PDFs fall back to Chrome's viewer without annotations.
- **PDFs never leave your machine.** A document is only registered when you highlight something: name, size, page count, metadata, and SHA-256 fingerprint. The URL is stored separately and is not included in backups.
- From a dossier you can reopen the URL and jump to the excerpt. If it no longer responds or its content changed, use **Elegir el archivo** ("Choose file").
- No OCR or thumbnails on PDF pages. Selection stays within a single page.
- If you install another PDF-opening extension later, Chrome will hand documents to that one.

**Manual reader** (fallback, and for older Chrome): **Capturar** → **Opciones avanzadas** → **Abrir PDF manualmente (alternativa)** → **Abrir PDF…**. File access is stored in the browser and is read-only; if Chrome asks again, click **Restaurar** ("Restore"). The picker does not support system folder files such as `AppData`.

PDF.js 6.5.438 is bundled in `extension/vendor/pdfjs/`, with no CDN. It does not include JBIG2/JPEG 2000 decoders (images in some scans) or CMaps (CJK text without an embedded font).

## Structure

```text
extension/
  manifest.json, background.js (web capture), sidepanel.*, reader.* (PDF viewer), viewer.* (manual reader)
  marks.js, anchor.js, pdf-access.js, mime.js, common.js, ocr.js, mathocr.js
  vendor/           bundled pdf.js, tesseract.js, TeXlet/ONNX Runtime Web, KaTeX (no CDN)
  src/api.js        operations and validation; all views go through here
  src/db/           database.js, migrations.js (schema versions), repository.js (integrity rules)
  src/services/     graph.js, dossier.js, markdown.js, export.js, import.js, validate.js,
                    study-sheet.js, devil-context.js, devil-advocate.js, ai-provider.js
backend/, db/       legacy Express + PostgreSQL version; not used by the extension
                    (diagnostics and comparison only)
```

Rules are enforced in one transaction: history is written alongside every change, label and relation cannot diverge, and removed relations are closed with a timestamp. An idea with a dossier (current or past) cannot change its label. Schema changes are added as a new entry in `migrations.js` without touching published ones.

## Packaging

`python package-extension.py` creates `dist/connected-reading-<version>.zip`. There is no build step and no remote code. Publishing to the Chrome Web Store still requires icons (at least 128 px), a privacy policy, screenshots, and a developer account.

## Tests

`cd backend && npm install && npm test` (development only). Product rules run against IndexedDB when `PLAYWRIGHT_PATH` is set, and against PostgreSQL when available; missing prerequisites are skipped. `ocr-intact.test.js` guards OCR files against the reference commit `7183fff` (intentional OCR v2 changes to formula metadata/preview require updating that reference guard).

## MVP limitations

There is no deletion of annotations or relations, and no pagination; dossiers are computed by reading the entire library. In the graph, a very large, dense group can have crossing lines. Out of scope: sync, embeddings, recommendations, and server-side persistence.
