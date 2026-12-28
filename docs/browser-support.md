# Browser support

LedgerBoard detects browser capabilities and secure context support. It does not select a
workflow by user-agent or operating-system name.

| Browser family | Direct folder read/write | Files and browser copies | Install/offline shell |
| --- | --- | --- | --- |
| Current desktop Chrome and Edge with File System Access API | Supported | Pick a folder or open a ZIP copy | Supported where the browser exposes PWA installation |
| Firefox | Not available today | Pick a ZIP copy or project files; drop a folder, ZIP or diagrams anywhere | Installation behavior follows the browser/platform; offline shell support is not a promise of live folder access |
| Safari and other WebKit browsers | Not available today | Pick a ZIP copy or project files; drop a folder, ZIP or diagrams anywhere | Installation/offline behavior varies by OS and browser policy |

## Direct folder mode

The direct workflow requires a secure context and `showDirectoryPicker`. Permission applies to the
whole selected directory and its subdirectories. Use a dedicated board folder. Supported browsers
may remember only the `FileSystemDirectoryHandle`. On refresh or a later visit in the same browser
profile, LedgerBoard checks read/write permission without prompting and automatically opens and
validates the current files if access is granted. The application root still shows **Home**; choose
**Continue** to return to the restored board. Direct landing-page or sample entry, including a
reload, defers file reads; return to **Home > open your own** to open them explicitly.
If access needs review, the page asks you to open the project again; it requests access to the
saved folder only when you press that button. A canceled or invalid selection does not replace the last successfully opened folder.
LedgerBoard stores no board text for reconnect unless a field question is still open; only the
values in both places and that field's original value are kept, so closing the tab loses neither.

While the tab is visible, direct folder mode checks file metadata about once per second and again
on focus. It rereads stable content, preserves filters, scroll and focus, and can merge disjoint
edits from VS Code or another program working in that same folder. A conflicting field is kept
for a nonmodal decision; raw Markdown and recovery export remain available. This is local
filesystem detection, not an instant cross-device synchronization service.

The browser controls its own picker and permission prompt. **Forget this folder** removes the
saved reference, not local files.

The workspace header switches between **Home**, **Board**, and **Diagrams** without reloading.
The landing page offers **New board** and **New diagram**; **Open a project** opens a project
dialog, and **Open a file** remains separate. The standalone file uses `#board` and `#diagrams` (`#diagram` is also
accepted); the hosted application also opens Diagram Studio directly at `/diagram/`. An opened
project is kept in this browser. A single external diagram opens as a file; it stays separate
until it is saved to a project or downloaded.

## New board and explicit folder save

**New board** joins an open diagrams-only project in its current place and with its existing
name; if a board is already open, it starts a fresh project instead. The first ticket on an
empty Board tab starts a project too. It uses the default Inbox, Next, Doing, Review / Blocked,
and Done columns, has no people or tickets, and is a valid bundle of the same three Markdown
files. A browser project reports **Only in this browser**; if browser storage is refused, it
reports **Gone when this tab closes**. Each tab remembers its own project; a new tab starts with
the project used last. While a board opens, repeated actions share it and the first ticket keeps
its chosen column and any text already typed. Once Enter submits a ticket, Escape only closes the
field; the ticket still saves when the board opens. A new board shows its empty preview immediately;
the old board cannot be changed while a switch is in progress. If opening fails, the old board
returns and **New board** can retry.
If a project is still saving when the tab closes or reloads, reopening it keeps the ticket once,
with its number and history. Later edits to that ticket are kept too.
On a visible standalone board, press <kbd>N</kbd> to add a ticket or <kbd>/</kbd> to focus search.
On a focused ticket, <kbd>Alt</kbd> with left or right moves it between columns; up or down moves
it one visible place within its column, skipping tickets hidden by search or filters. The
shortcuts leave typing, dialogs, and active edits alone.

**Analytics** has an **Overview** and **Reports**. In Reports, select a number, bar or chart
segment to see its current tickets. Chart arrows move between days and columns without adding a
tab stop for every bar. **By label** and **By person** show eight rows, with a button for the
rest. The filters stay while the page is open; **More** downloads the numbers and controls
whether people's names are shown (they are visible by default). A board started in the browser
uses the computer's time zone; an existing board keeps the zone in its files. Reports show dates
and activity in that zone. The quick guide explains how to link a diagram to a ticket and is
also available from the project menu.

**Save to folder** first explains that permission covers the folder and its subfolders. The
separate **Choose folder** action opens the browser picker; choose a dedicated folder that contains
no existing board files. LedgerBoard validates the draft, checks all three names before creating
files, writes the three canonical filenames, and verifies exact content and complete-bundle
validity on readback before switching to direct editing. It does not overwrite an existing board
file. Canceling the picker or denying permission leaves the draft in the tab. A partial write or
readback failure reports that created files were left in place; the draft remains available for a
different folder or ZIP export. A successful save can remember the selected directory handle. **Open a project** also accepts
folders that contain only diagrams; the first ticket writes the three missing board files there.
Empty folders offer a choice before anything is written.

Browsers without direct folder support still offer **New board** and **Download a copy**. The ZIP
contains the three canonical files and the project's diagrams; it does not claim to write to a folder.

## Files and browser copies

Every page accepts file drops: Home, Board, the sample, Diagrams, the drawing studio and Reports.
An external diagram opens as **Open a file** does. Drop it on a ticket to add a copy to the
project and link it to that ticket. Several diagrams go into the project together. On a ticket,
**Pick a file** is below **Draw a new one** when there are no project diagrams, or the last entry
in **Choose a diagram** and **Add another** when there are diagrams.

In **Open a project**, **This computer** picks a folder in Chrome and Edge. In Firefox and
Safari it opens the file picker for a ZIP copy or for `BOARD.md`, `KANBAN-CONFIG.md` and
`KANBAN-HISTORY.md`. The diagrams folder is optional. The same files can be dropped, and a
dropped folder includes its contents. Chrome and Edge also offer **Open a ZIP copy** below the
place cards; in Firefox and Safari, **This computer** does both. LedgerBoard can open its own
downloads and ZIPs made by Windows, macOS or GitHub.

The files are validated before opening. A copy is kept in this browser, appears in **Continue**
and among the projects, and can move to OneDrive or GitHub. Opening the same copy again makes
another project with a distinct name; work already open is untouched. Malformed or duplicate
files fail without a partial project. Choose the files again if the browser cannot reread them.
This is not live filesystem synchronization: LedgerBoard does not change or watch the original
files. **Download a copy** makes a ZIP that can be opened again in any supported browser.

## Test matrix

The standalone Playwright suite repeats the direct-folder, file import, permission, PWA, and offline
flows. Its Chromium project exercises File System Access API mocks/OPFS and real service-worker
behavior. Firefox and WebKit runs exercise file picking, dropping and browser copies, including
validation, edits, and ZIP reopening. Browser installation and operating-system integration can
still differ by platform and are not substitutes for the documented board-folder permission rules.

Public Pages saves whole projects to OneDrive and keeps GitHub's explicit board-copy actions.
The browser uses LedgerBoard's public application ID and an exact SPA redirect URI; users sign
in to their own account and are never asked for an application ID. The separate OneDrive diagram
versions remain available in VS Code.

The optional Google Drive board proof of concept additionally requires the reviewed token-broker
origin and a browser popup. Public Pages removes that board module. Diagram versions use the
separate `drive.file` broker and native Google picker; no picker script is loaded.
