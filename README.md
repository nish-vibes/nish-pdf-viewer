# NiSH PDF Viewer

A minimalist PDF reader, presenter and sheet music viewer for Windows. Fast, fully offline, and safe for your files: the original PDF is never changed.

## Install

Download from the latest release:

- **NiSH-PDF-Viewer-Setup.exe**: installs for your user only, so no admin rights are needed. It also lists NiSH PDF Viewer as an app that can open `.pdf` and `.nishpdf` files. Recommended if you want it as your default PDF viewer.
- **NiSH-PDF-Viewer-portable.exe**: runs as is, without installing. Windows won't offer it under "Open with" automatically.

### Make it your default PDF viewer

1. Install with the Setup file.
2. Right-click any PDF, choose **Open with**, then **Choose another app**.
3. Pick **NiSH PDF Viewer**, tick **Always use this app**, and click **OK**.

Windows doesn't let apps make themselves the default, so this one click is always yours to make. On work computers, IT policy can override it.

## What it does

- **Reading:** pages draw only when they come into view, so 500-page files open as fast as 5-page ones. Find searches the whole document.
- **Views:** Column and Left to right scroll through every page. One page, Book (1+2, 3+4 …), Double sheet (1+2, 3+2, 3+4, 5+4 …: each turn replaces the page you finished) and Single sheet (1, top of 2 over bottom of 1, 2, top of 3 over bottom of 2 …) turn with the arrow keys or Page Up/Down. M switches between Column and your last page-turning view.
- **Pages:** type a page number to jump there (5 → page 5; 1 then 2 quickly → page 12). Flip page turns a page 90° either way, mirrors it or turns it upside down — this page or all pages, saved with the file.
- **Wheel button:** click it to autoscroll toward the cursor until the next click, or hold it and release to stop.
- **Zoom:** pinch on the touchpad or touch screen, Ctrl+wheel, or Ctrl+= / Ctrl+-.
- **Workspace grid:** by default it moves and zooms with the pages and lines up with an A4 sheet, so page edges sit on its lines. Set it to stay still at the bottom of the sidebar.
- **Remembered page:** a PDF with more than 22 pages reopens where you left off. Zoom and sheet reader are never remembered.
- **Scribble (S):** pen, highlighter and eraser on a separate layer.
- **Audio stamps:** pin an audio file to a spot on a page. Click the speaker for play/pause, restart, 80% or 100% speed and a bar to jump within the recording. Drag it to move it.
- **Presenting:** laser pointer on Space (hold, or tap to toggle), plus the Shift+drag zoom loupe and Ctrl+C magnifier copy.
- **Side by side:** up to four PDFs next to each other, each with its own scroll, zoom and page. Drag a file's handle from the sidebar onto the pages: the left or right third shows it beside that file, the middle shows it there instead. Or Ctrl+click it, or use its "Show beside" button. Click a pane to make it active; the header and all tools act on it. Hover a pane for its name, a handle to move it and × to take it out of view.
- **Scrolling side by side:** the wheel scrolls the pane under the pointer; Alt+wheel scrolls all panes once. **Link scroll** (Ctrl+L, header button shown with two or more files) makes every scroll move all panes — hover it to choose by distance or by page (same page, same spot). Ctrl+wheel and pinch zoom the active pane.
- **Sidebar (Ctrl+B):** "In workspace view" lists the files on screen, "In working memory" the files that are open but not shown. Then the PDF's bookmarks and recent files. It opens by itself when you open a second PDF; a click on the pages closes it. Hover the left edge for an icon that opens it.
- **Undo / redo (Ctrl+Z / Ctrl+Y):** one timeline of scribble strokes and view changes, newest first.
- **Metronome:** type the tempo (20–300) or a time signature (5, 7/8 …). Presets 4/4, 3/4, 1/4, 6/8, 8/8; ones you type are added to the list.
- **Clock:** sidebar → Clock: digital or analog, with or without seconds. Drag its handle to move it, its corner to resize it.
- **Night / Light / Dark:** clicking Night while in Night, or switching to Light or Dark, turns Candlelight and Reduce contrast off. Only switching those yourself is remembered.
- **Header:** every button shows its label when the window is wide enough; labels fold into icons as it narrows.
- **Appearance:** Light, Night and Dark (dark inverts the page), Candlelight with an intensity slider (hover the candle button), and Reduce contrast. The last appearance is remembered.
- **Print and export:** the printer button opens Print, Export PDF with scribbles and Export NiSH bundle.
- **Change bindings (Ctrl+,):** every shortcut can be changed. Also at the bottom of the sidebar.
- **Window:** no title bar. Drag the top edge to move the window, double-click it to maximise. Minimise, full screen (F11) and close sit top right, level with the header. Escape closes whatever is open; then it leaves full screen, or minimises the window when windowed.
- **Runs in the background:** Ctrl+Q, Ctrl+W and the close button hide the window and close the files, but the app keeps running in the notification area so the next PDF opens instantly. Right-click the tray icon → Quit to stop it completely.
- **Metronome:** in the bottom-right corner.
- **Automatic updates:** about 20 seconds after start and every 6 hours the app quietly looks for a newer release, downloads it and offers *Restart now*. Updates are signed. Turn it off with *Update automatically* at the bottom of the sidebar.

## Your notes live in the NiSH library

Scribbles, audio stamps, tags and the remembered page are saved in one companion file per PDF, `<fingerprint>.nishpdf`, in:

```
%APPDATA%\com.nish.pdfviewer\library\
```

Each PDF is recognised by a fingerprint of its contents (SHA-256), so your notes follow the file when you rename or move it. If the PDF itself is edited, the notes for its old path are carried over.

Two ways to take your work elsewhere, both in the menu under the file name:

- **Export PDF with scribbles:** a normal PDF copy with your scribbles drawn in, for other apps and people.
- **Export NiSH bundle:** one `.nishpdf` file that holds the PDF, your notes and the audio. Double-click it on another PC to import everything.

## Build

The GitHub workflow builds both files on every push and attaches them to a release when you push a `v*` tag.

To build locally (Windows, Node 22, Rust stable):

```
npm install
npm run vendor
npx tauri icon assets/app-icon.png
npx tauri build
```

`npm run vendor` copies pdf.js and pdf-lib into `src/vendor`, so the app never loads anything from the internet.

### Test the interface in a browser

The interface also runs in a normal browser, with an in-memory stand-in for the Windows side:

```
npm run vendor
python -m http.server 8123
# open http://127.0.0.1:8123/src/index.html?open=/test-fixtures/etude-48.pdf
```

`tests/` has Playwright checks for every feature (`npm i -D playwright`, then `node tests/ui.cjs`, `tests/ui-extra.cjs` and `tests/ui-panes.cjs`).

## Built with

Tauri 2, pdf.js, pdf-lib and the Inter typeface. See THIRD_PARTY_NOTICES.md.
