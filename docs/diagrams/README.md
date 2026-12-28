# Diagram Studio

The Diagram Studio is LedgerBoard's editor for flowcharts, system maps, wireframes and sketches.
It runs in the VS Code panel and in the web app, works with or without a board, and keeps diagrams
on your device. Diagrams are [`.ledgerdraw` files](format.md): compact, line-based text that is
easy to review, diff and merge in Git.

- **Where diagrams live.** Diagrams are stored in a `diagrams/` folder inside the project folder.
  In VS Code that is the open board's folder, or the first workspace folder when no board is open.
  In the web app it is the folder or cloud project you choose. The Studio creates `diagrams/` the
  first time you add a diagram or folder. A project can have a board, diagrams, or both; its first
  ticket adds the board without replacing the diagrams. Diagrams never change the board's
  Markdown files and are not part of the board ZIP.
- **Folders and Home.** The folder tree in the sidebar and the Home gallery both show every diagram
  in `diagrams/` and its subfolders. Create, rename, move, duplicate and delete diagrams and folders
  from either.
- **Starting points.** Start from an editable flowchart, architecture or organization drawing,
  or add it as a page in an open diagram. The grid previews local, built-in starting points
  without installing packs or contacting a service.
- **Autosave.** The Studio saves automatically as you work: every change is written to its file
  shortly after you make it, and the save status chip in the top bar shows whether everything is
  saved. There is no save button to forget.
- **Shape packs.** The shape library has eight built-in packs: Basic shapes, Flowchart, Symbols,
  Annotation, Azure groups, AWS groups (legacy boundary frames), Cloud boundaries (Azure, AWS and
  Google Cloud) and Services (original vendor-neutral service icons). **Shapes and icons**
  installs and manages local `.ledgerpack.json` files shared in `diagrams/packs/`; drawings with
  missing packs keep their placeholders.
- **Local only by default.** The Studio collects no telemetry and makes no network requests unless
  you choose an explicit cloud action: [GitHub, Google Drive or OneDrive versions](#github-google-drive-and-onedrive-versions).
  The optional [VS Code model requests](#propose-changes-with-the-vs-code-model) can also share
  diagram content, and only after you approve the exact text.

Related references:

- [The `.ledgerdraw` format](format.md): the file specification, its limits and how it compares with
  other drawing formats.
- [Shape packs](packs.md): the shape pack format and the provenance of every built-in shape.
- [Azure architecture packs](packs/azure.md): original boundaries, a sample drawing and a local
  import guide for the official Azure service icons.
- [AWS architecture packs](packs/aws.md): original group frames, a sample drawing and a local
  import guide for the official AWS service and resource icons.
- [Diagram folder host protocol](host-protocol.md): how each host lists, reads and writes the
  diagrams folder.

## Contents

- [Using the Studio](#using-the-studio)
  - [Open the Studio](#open-the-studio)
  - [Manage diagrams and folders](#manage-diagrams-and-folders)
  - [Starting points](#starting-points)
  - [Draw](#draw)
  - [Add shapes from the library](#add-shapes-from-the-library)
  - [Install and manage shape packs](#install-and-manage-shape-packs)
  - [Connect shapes](#connect-shapes)
  - [Edit text and labels](#edit-text-and-labels)
  - [Select and arrange](#select-and-arrange)
  - [Tidy up shapes and lines](#tidy-up-shapes-and-lines)
  - [Auto layout](#auto-layout)
  - [Boundaries](#boundaries)
  - [Format](#format)
  - [Outline](#outline)
  - [Find shapes](#find-shapes)
  - [Layers](#layers)
  - [Pages](#pages)
  - [Copy and paste](#copy-and-paste)
  - [Zoom, pan and view options](#zoom-pan-and-view-options)
  - [Undo and redo](#undo-and-redo)
  - [Export](#export)
  - [Import Mermaid](#import-mermaid)
  - [Review a proposal](#review-a-proposal)
  - [Propose changes with the VS Code model](#propose-changes-with-the-vs-code-model)
  - [Tidy with Copilot](#tidy-with-copilot)
  - [Link diagrams to tickets](#link-diagrams-to-tickets)
  - [Older `.ledger.json` diagrams](#older-ledgerjson-diagrams)
  - [GitHub, Google Drive and OneDrive versions](#github-google-drive-and-onedrive-versions)
  - [Autosave and the save status](#autosave-and-the-save-status)
  - [Changes made outside the Studio](#changes-made-outside-the-studio)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Developer reference](#developer-reference)

## Using the Studio

### Open the Studio

- Choose **Diagrams** beside **Board** in the web app or in the VS Code panel. Switching views never
  reloads the page, and an open ticket draft or diagram stays as it was.
- In VS Code, run **LedgerBoard: Open Diagrams** to open the Studio without a board, or right-click
  a `.ledgerdraw` or `.ledger.json` file in Explorer and choose **Open Diagrams** to open that file.
- In the web app, open `/diagram/` directly; `/#diagrams` and `/#diagram` also open the gallery.
  An address such as `/diagram/#d=checkout` identifies a diagram by its document ID, never by its
  file name or contents. Reloading can reopen a unique match in an authorized folder, even offline
  with the installed app. If access is missing, choose the folder again or open the file. An
  address does not store a draft.

Without a diagrams folder, Home still offers **Draw your first diagram** and the same starting
points. In the web app, **Open** offers **Open a project**, **Open a file…** and **Import
Mermaid…**. The project dialog also offers **Choose folder…**, OneDrive and GitHub. In VS Code,
open a workspace folder to keep diagrams. A drawing started without a folder exists only in this
window until you download it or choose **Save a copy as…**.

The Studio fills the window under the header and has four areas:

- The **top bar** holds **← Diagrams** (back to Home), or the ticket you came from, the diagram's
  name, linked tickets and their chain button, a save status when it needs attention, undo and redo,
  zoom out, fit and zoom in, **Share** and **More**. More also opens **Zoom levels**, **View options**,
  **Find…**, **Keyboard shortcuts**, **Shapes**, **Folders**, **Format**, **Outline** and **Layers**.
- The **sidebar** opens on Shapes while drawing. It has **Shapes**, **Azure**, **AWS** and **Google**
  tabs; the folder tree opens from Home or **More** > **Folders**. Drag the sidebar edge to resize
  it, and double-click the edge to restore the default width.
- The **canvas** has a quiet floating tool dock and page tabs at the bottom left. The lilac dotted
  surround is only for editing; it is never exported or printed.
- The **Format** panel has **Format**, **Outline** and **Layers** tabs. It opens only when you ask
  for it and stays open until you close it.

In a window 720 pixels wide or less the sidebar and Format panel open over the canvas. On a phone the
shape palette sits at the bottom; swipe across shapes in every tab, and **Shapes and icons** sits beside
search without taking another row. Format covers that palette, not the selected drawing.

### Manage diagrams and folders

**Home** appears when no diagram is open; choose **Diagrams** in the top bar to close the diagram
and return to it. Choosing the app's **Diagrams** tab while a drawing is open saves it and shows
Home; from **Board**, it returns to the last drawing, whose back action says **All diagrams**.
Home shows a picture, the name, linked tickets and a chain button for each
diagram. The **Folders** button opens the closed-by-default folder tree. Diagrams are grouped under
**Top level** when there are folders, or **All diagrams** without them, and one heading per folder;
each heading has a **New here** button. With at least 12
diagrams, **Recent** shows the four most recently changed diagrams first. Hover a picture or its
name for the full name and when it was last changed. An older
`.ledger.json` diagram is marked **Older format** on Home and in the tree. The gallery searches
names, folders and linked tickets; filters for Flowcharts, Azure, AWS and Google Cloud appear only
when at least two kinds are present. The quiet **Open** menu offers **Open a project**,
**Open a file…** and **Import Mermaid…** (see [Import Mermaid](#import-mermaid)). With no diagrams,
Home shows **Draw your first diagram**, **Start with an empty page, or change one of these.** and
the starting points as pictures. While Home is showing, click a shape in the **Shapes** tab, or
press <kbd>Enter</kbd> on it, to start a new diagram that contains it.

The **Diagrams** tab in the sidebar shows the same diagrams as a tree, with **New diagram**,
**New folder**, **Refresh** and a search box above it. Select a diagram to open it, or right-click
a row, a card or empty space for its menu.

| To | Do this |
|---|---|
| Create a diagram | Choose **New diagram** on Home, in the tree or in the top bar to pick an empty page or a starting point. Choose **New here** in a folder heading or **New diagram here** in its menu. A blank diagram opens with its name ready to type. |
| Create a folder | Open **Folders** and choose **New folder**, or choose **New folder here** in a folder's menu, then type its name. |
| Rename | Press <kbd>F2</kbd> or choose **Rename**. For the open diagram, you can also click its name in the top bar. |
| Duplicate | Press <kbd>Ctrl</kbd>+<kbd>D</kbd> in the tree or on a Home card, or choose **Duplicate**. |
| Move | Drag a picture or row onto a folder, or onto empty space in the tree for the top level, or choose **Move to**. |
| Delete | Press <kbd>Delete</kbd> or <kbd>Ctrl</kbd>+<kbd>Backspace</kbd> in the tree or on a Home card, or choose **Delete…** in its menu. VS Code offers **Move to trash…** instead. |
| Find | Type in **Search diagrams** or the tree's search box. |
| Show the open diagram in the tree | Choose **More actions** > **Show in sidebar**. |

The web app deletes permanently after you confirm; VS Code moves the item to the trash. A name can
have up to 120 characters. It cannot contain `/ \ : * ? " < > |` or control characters, start or
end with a dot or a space, or be a reserved Windows device name such as `CON` or `NUL`. Names are
compared without regard to case: a new diagram, folder or copy whose name is taken gets " 2", " 3"
and so on, and a rename to a taken name is refused. A folder name cannot end with `.ledgerdraw` or
`.ledger.json`. Renaming a `.ledgerdraw` diagram also sets its title to the new name, and renaming
an older-format diagram keeps its `.ledger.json` extension. The folder can hold up to 5,000
entries, nested up to six levels deep.

Renaming or moving a folder carries everything inside it along, including files LedgerBoard does
not manage. Deleting a folder is refused, and nothing is removed, when the folder also holds files
LedgerBoard does not manage, such as images or notes, or more than it can check (over 5,000 items
or more than six levels deep). Remove those files in your file manager first.

Home's **Open** menu or **More actions** > **Open a file…** opens a diagram from anywhere, and
edits save back to that file. **Save a copy as…** writes the diagram to a new file you choose, and
later changes save to the copy. **Close diagram** returns to Home.

### Starting points

Choose **New diagram** on Home, in the tree or in the top bar to open one grid of starting points.
It offers **Empty page**, **Flowchart**, **Swimlanes**, **Decision tree**, **Sequence**, **Org chart**,
**Site map**, **Screen sketch**, **Web app on Azure**, **Hub and spoke network**, **AKS baseline**,
**Chat with your documents**, **Web app on AWS**, **Three-tier web app**, **Event-driven app**,
**Web app on Google Cloud** and **Data pipeline**. Choose a picture to create and open a diagram
in the current folder. It is titled after the starting point; if that name is taken, the usual
`2`, `3` suffix rules apply. The new drawing has its own ID and is independent of the reference.
The grid is local and does not fetch templates.
When a cloud icon set is on this device, **Use official icons** is checked by default for the
cloud starting points. The choice is remembered; clear it to use the original built-in artwork.
Only the icons used in a new drawing are shared with its project.

The starting points are editable. The cloud drawings have right-angled lines with rounded
corners that stay tidy as you move the services. Sequence, Swimlanes and Screen sketch keep their
parts together. In an open diagram choose **Add template page** beside the page tabs or in a tab's
menu. It opens the same grid as **New page**, adds and selects the page, and fits it in the window;
undo removes it without changing the other pages. Files made from earlier templates still open as before.

### Draw

Choose a tool in the floating dock, or press its key while the canvas has focus. The dock stays
centred over the visible canvas; its shortcut letters appear in tooltips.

| Tool | Key | Use |
|---|---|---|
| Select | <kbd>V</kbd> | Select, move, resize and rotate shapes |
| Hand | <kbd>H</kbd> | Drag to pan |
| Rectangle, Rounded rectangle, Ellipse, Diamond | <kbd>R</kbd>, <kbd>U</kbd>, <kbd>O</kbd>, <kbd>D</kbd> | Drag to draw, or click to place a shape of the default size |
| More shapes | | Shows 12 common and recently used shapes; **More shapes…** opens the library |
| Arrow, Line | <kbd>A</kbd>, <kbd>L</kbd> | Drag between two shapes or points |
| Text | <kbd>T</kbd> | Click to type, drag to set the text box width, or click a shape to edit its text |
| Pen | <kbd>P</kbd> | Draw freehand; strokes are smoothed |
| Eraser | <kbd>E</kbd> | Drag across shapes; the unlocked shapes it touched are removed when you release, including whole groups |

While drawing a shape, hold <kbd>Shift</kbd> for equal sides and <kbd>Alt</kbd> to draw from the
centre. New shapes snap to the grid. After you draw a shape, the tool returns to Select and you can
type the shape's text straight away. To keep a tool for several shapes, <kbd>Shift</kbd>+click it,
press <kbd>Shift</kbd> with its key, press its key twice quickly, or turn on **Keep the tool after
use** (<kbd>Q</kbd>) at the end of the dock.

New shapes use an ink outline and bold labels; new arrows have an open head and rounded elbow bends.
Pages with older plain shapes keep that look, and a default style you choose in [Format](#format)
always wins. An empty canvas says **Drag a shape in, or start from one of these.** and offers four
small starting pictures: Flowchart, Azure, AWS and Google Cloud. Short phones show only the
suggestions that fit between the tools and the page tabs.

### Add shapes from the library

The **Shapes** tab starts with Box, Start or end, Decision, Note and Text, followed by Group.
Then come Basic shapes, Flowchart, Symbols, Annotation, Services and any added packs, in that order.
Up to eight recently used shapes appear above them when you reopen the palette or switch back to
Shapes; the list does not move while you draw. The phone palette omits section headings and
recently used shapes. Type in **Search shapes** to search every library.
The **Azure**, **AWS** and **Google Cloud** tabs start with their boundaries, then named services in
groups. Cloud tabs use original, built-in service icons until official icons are added; each service
keeps its provider's name on the canvas.

- Click a shape, or press <kbd>Enter</kbd> or <kbd>Space</kbd>, to add it at the centre of the view.
  If a shape is already centred there, the new one moves 24 units down and to the right. Clicking
  or dragging a quick shape or Group opens its label for typing; keyboard insertion stays in the
  library.
- Drag a shape onto the canvas to place it under the pointer.
- A boundary starts at about 300 by 180 so services fit inside; its name is bold at the top left.
- With one shape selected, <kbd>Alt</kbd>+click a library shape, or press <kbd>Alt</kbd>+<kbd>Enter</kbd>,
  to add it beside the selected shape and connect the two.
- Right-click a shape, or press <kbd>Shift</kbd>+<kbd>F10</kbd>, for **Insert at centre** and
  **Insert and connect**.

**Quick create** finds a shape without leaving the canvas. Press <kbd>/</kbd> or
<kbd>Ctrl</kbd>+<kbd>K</kbd>, double-click empty canvas, or choose **Add shape here…** in the canvas
menu. Type to search, use <kbd>↑</kbd> and <kbd>↓</kbd> to choose, and press <kbd>Enter</kbd> to
add the shape and start typing its text.

### Install and manage shape packs

In **Shapes**, choose **Shapes and icons** to see built-in and installed sets, with their name,
count and a **Show** switch. Version, licence and origin are under **Details**. Choose **Add pack…**, select a local `.ledgerpack.json`
file, review its provenance and choose **Install pack** to copy it unchanged into `diagrams/packs/`.
Nothing is copied or registered before confirmation; invalid files show their first five errors.
Commit that file to share it with the team. It is available in the next session in both hosts.

Turning **Show** off is a preference on this device: it hides a pack from categories, library search
and quick create without changing drawings. **Remove** asks first, then removes the local file;
drawings that use it keep their placeholders. A non-blocking notice names missing packs used by the
open drawing and offers **Manage packs…**. The root `packs/` is hidden from the diagram tree when
empty or holding only pack files; an existing root `packs/` containing ordinary diagrams or folders
still works. Nested folders such as `Team/packs/` are always ordinary diagram folders. See
[Installing a pack](packs.md#installing-a-pack) for limits, collisions and provenance.

On the **Azure**, **AWS** and **Google Cloud** tabs, **Add icons** opens the vendor ZIP picker;
**or a folder** opens a separate picker for an unpacked folder. The set stays on this device; a drawing shares only the icons it uses in
`diagrams/packs/`. The [Azure](packs/azure.md), [AWS](packs/aws.md) and
[Google Cloud](packs/google.md) guides link to the official downloads and terms.

The built-in **Azure groups** pack provides Subscription, Resource group, Virtual network, Subnet,
Region and Availability zone boundaries without vendor artwork. The
[Azure import guide](packs/azure.md) explains how to add service icons; the manager
links to it while no Azure icon pack is installed. The [sample drawing](packs/azure-sample.ledgerdraw)
uses only boundaries and basic shapes and opens without downloaded icons.

The built-in **AWS groups** pack provides AWS Cloud, Region, Availability Zone, VPC, public subnet,
private subnet, security group and Auto Scaling group frames without vendor artwork. The
[AWS import guide](packs/aws.md) explains how to add service and resource icons; the
manager links to it while no AWS icon pack is installed. The [sample drawing](packs/aws-sample.ledgerdraw)
uses only group frames and basic shapes and opens without downloaded icons.

### Connect shapes

- Select a shape to show a dot on each side. Click a dot to add a connected shape of
  the same kind and style on that side. Drag a dot to another shape to connect the two, or drop it on
  empty canvas to choose a new connected shape in quick create.
- With the Arrow or Line tool, drag from one shape to another. Ends snap to the nearest connection
  point and stay attached when either shape moves. Service lines meet the icon, not the space
  reserved for its name. Hold <kbd>Ctrl</kbd> while dragging an end to leave it unattached.
- Select a line and drag one of its ends to reconnect it, or choose **Start from** or
  **End at** in its menu.
- Drag the small handle in the middle of a segment to add a bend, drag a bend to move it, and
  double-click a bend to remove it.
- Choose a **Line shape** (**Straight**, **Right angles** or **Curved**) in the line's menu or in
  **Format** > **Line**. Right-angled lines route around other shapes. If no route can be
  found, the line follows its bends at right angles; it stays solid and can cross a shape. New
  right-angled lines have rounded bends; existing lines keep their square corners unless their file
  already specifies a radius.
- Set the start and end arrowheads, swap them, and move the label along the line in
  **Format** > **Line**.
- An arrow can connect a shape to itself, and two shapes can be joined by arrows in both directions.
  Parallel lines without bends are drawn apart so none hides another, further apart when they
  are labelled.
- Long line labels wrap to fit between the shapes and arrowheads at each end. When automatic
  labels overlap at a crossing, the first line in paint order keeps the crossing and the others
  prefer a clear spot on their own line. Wherever there is room, a label moves off its line, clear of
  the end shapes, of other labels and of other lines. A label you position in
  **Format** > **Line** stays where you put it. Copying and pasting preserves the layout.
  During a drag, labels stay readable and keep their previous side while it still fits; the preview
  matches where they land when you release. Near-coincident labelled lines get separate lanes;
  a short dashed leader connects a label that still needs room to its own arrow, including in exports.
- With one shape selected, press <kbd>Alt</kbd>+<kbd>Shift</kbd> and an arrow key to add a connected
  copy on that side, or choose **Add connected shape…** in its menu to pick the new shape.

### Edit text and labels

Double-click a shape or line, or select it and press <kbd>Enter</kbd> or <kbd>F2</kbd>, to edit
its text. <kbd>Shift</kbd>+<kbd>Enter</kbd> starts a new line. <kbd>Enter</kbd>, <kbd>Tab</kbd> or
clicking elsewhere keeps the text, and <kbd>Ctrl</kbd>+<kbd>S</kbd> keeps it and saves.
<kbd>Esc</kbd> also keeps the text; <kbd>Ctrl</kbd>+<kbd>Z</kbd> restores what was there before.
A text shape left empty is removed. Text font, size, style, alignment and colour are
in **Format** > **Text**.

Text and labels can have up to 4,096 characters. Typing or pasting past the limit is refused, never
shortened, and a counter such as `3,950 / 4,096` appears from 3,900 characters. In a `.ledgerdraw`
diagram, a shape that is too short for the text you type grows to fit it. To size shapes to their
text at any time, select them and choose **Fit to text** in the canvas menu or **Fit** in
**Format** > **Text**; each is one undo step.

### Select and arrange

- Click a shape to select it, and <kbd>Shift</kbd>+click to add or remove one. Clicking any
  member of an ordinary group selects the whole group; a boundary's members select individually.
- A selection shows a small toolbar with fill colours, a label action, **Format** and delete.
- Drag across empty canvas to select the shapes inside the rectangle. Hold <kbd>Alt</kbd> to select
  everything it touches, and <kbd>Shift</kbd> to add to the selection.
- Drag a selection to move it. Hold <kbd>Shift</kbd> to keep to one axis, <kbd>Alt</kbd> to move a
  copy, and <kbd>Ctrl</kbd> to ignore the grid and smart guides.
- Drag a handle to resize. Hold <kbd>Shift</kbd> to keep the proportions and <kbd>Alt</kbd> to resize
  from the centre. Drag the rotation handle to rotate, holding <kbd>Shift</kbd> for 15° steps.
- Arrow keys move the selection by 1 unit, or 10 with <kbd>Shift</kbd>. <kbd>[</kbd> and
  <kbd>]</kbd> select the previous or next shape in reading order. <kbd>Esc</kbd> selects the
  group around a selected member, then clears the selection.

Right-click a selection, or press <kbd>Shift</kbd>+<kbd>F10</kbd>, for **Order**, **Align and
distribute**, **Group**, **Ungroup**, **Lock** and **Unlock**. Aligning needs two or more shapes
and distributing needs three. The same commands are in **Format** > **Arrange**. Locked shapes
cannot be moved, resized, edited or erased, but lines attached to them still follow the
shapes at their ends.

<a id="tidy-up-and-clean-connectors"></a>

### Tidy up shapes and lines

Choose **Tidy up** or **Tidy up lines** in **Format** > **Arrange**, the canvas menu, or
**More actions**. On the canvas, press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd> to tidy or
<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>E</kbd> to clean. Each command applies immediately and is one undo
step. The status line says how many shapes or lines changed; if nothing changes it says
**Nothing to tidy** and adds no undo step.

**Tidy up** needs two or more selected nodes; with no selection it tidies the current page.
It keeps matching left, centre or right edges in columns and matching top, middle or bottom edges
in rows. The tolerance is the smaller of **12 world units** or **15% of the smaller node dimension**.
Rows and columns move together when possible, so shapes of different sizes keep their shared centre.
Rows and columns of at least three nodes get even gaps unless another shape or boundary stands between
them. Overlaps are separated without putting shapes on top of each other, and an already straight line
does not get a kink. The command keeps only an improvement; if nothing gets better it says
**Nothing to tidy**. On a crowded page it keeps the best improvement it finds without waiting for
every possible pass. An ordinary group moves as a unit. With **Snap to grid** on in **View options**,
the result snaps to the grid (20 units by default), without introducing new overlaps. Locked and hidden
shapes stay fixed and are avoided. An untouched drawing made from an older template stays as it was;
Sequence, Swimlanes and Screen sketch keep their parts together.

**Tidy up lines** handles selected lines, lines attached to selected shapes, or the
current page when nothing is selected. It removes collinear bends and dead-end spurs, then separates
coincident routes in stable ID order with the renderer's 12-unit lane spacing (widened for labels
where room permits). It leaves endpoints, routing style, arrowheads, text and any authored label
position intact. To let it choose the nearest facing side as well, turn on **Attach lines to the nearest side** in
**Arrange**, the canvas menu or **More actions**. This checkbox is off by default; pinned ports stay
as authored unless it is enabled. Lines with a locked end are skipped, and hidden or locked
lines are never edited.

### Auto layout

Choose **Auto layout…** in **Format** > **Arrange**, the canvas menu, or **More actions**, or press
<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>L</kbd> on the canvas. It lays out two or more selected shapes;
with nothing selected it lays out the current page. Select a boundary to lay out its contents.
Pen strokes are not laid out.

| Option | What it does |
|---|---|
| **Layout** | **Layered** (default) follows lines and separates disconnected parts; **Tree** lays out each root and its descendants as a forest; **Grid** wraps in paint order. |
| **Direction** | Layered and Tree support **Top to bottom** (default), **Left to right**, **Bottom to top**, and **Right to left**. Grid ignores direction. |
| **Spacing** | **Compact**, **Normal** (default), or **Spacious**. |
| **Redraw the lines** | On by default: lines between laid-out shapes use facing sides and lose manual bends. Endpoints and an authored label position are preserved. |
| **Leave unconnected shapes where they are** | Off by default. Turn it on to keep shapes with no lines fixed. |

The proposed positions are drawn on the canvas; the review line says how many shapes move.
Changing an option redraws the preview without saving. Choose **Apply** to commit it as one undo
step, or **Cancel** or <kbd>Esc</kbd> to leave the diagram unchanged. The layout keeps the
original top-left position. Locked and hidden shapes stay fixed and are avoided as obstacles.
An ordinary group moves as one unit. Boundary contents are laid out before their frame is fitted
around them, even when **Fit to contents** is off; the setting itself does not change. Nested
boundaries are fitted from the inside out. For a tree,
the first selected shape is the root when it is among the selection; otherwise the first root in
paint order is used.

<a id="containers"></a>

### Boundaries

A boundary is a group with a visible frame. Choose **Group** under **Boundaries**, or **Frame** in **Shapes** > **Basic shapes** >
**Boundaries** to insert an empty boundary, or select one or more shapes and choose **Put a boundary around it**
in **Format** > **Arrange** or the canvas menu (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd>).
The new frame is transparent and paints behind its members. Click its empty body to select the
boundary; click a member to select that member. Double-click the frame, or select the boundary and
press <kbd>Enter</kbd>, to name it in its header.

Drag a shape into a boundary to join it, or drag it out to leave. A shape joins the innermost
visible, unlocked boundary containing **more than half** of its axis-aligned box area; exactly half
stays outside. Moving a member that is still inside keeps it there. The same rule applies to a
selection of shapes, and a boundary can nest in another boundary. Dropping a library shape onto
the body joins it too; dropping a **Frame** there nests a new, empty boundary. For a keyboard equivalent,
select the shapes and choose **Move into a boundary…**
(<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>M</kbd>), then choose a boundary by name, or choose
**Remove from boundary** (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>U</kbd>). Joining and leaving are
announced and belong to the same undo step as the move.

Moving a boundary moves all its descendants; bound lines stay attached. A boundary placed
from the library starts at a fixed size and never shrinks around its first member. Dropping a member
over an edge grows it just enough to hold that member, in the same undo step. An explicitly wrapped
boundary starts fitted; existing boundaries keep their saved setting. **Fit to contents** in
**Arrange** or the canvas menu fits the union of members, plus 24 units on every side and a 32-unit
header; nested boundaries fit from the inside out. Hidden and locked members still count, but hidden
or locked frames cannot be join targets. An empty boundary keeps its current size. Resizing a frame
by hand turns fitting off and never scales its members.

The **Outline** shows boundaries and their nesting. Copying, pasting or duplicating a boundary
keeps its frame, members and nested structure with fresh IDs. **Ungroup** leaves the frame as an
ordinary shape and keeps every member; deleting a selected boundary deletes its frame and members,
as with other groups. SVG, PNG and print show the frame behind its contents. Mermaid still exports
the frame as a rectangle and reports the group as an omission; it does not encode nesting.

### Format

Choose **Format** on a selection's toolbar or in **More** to open the Format panel; the same button,
its close button or **More** > **Hide panel** closes it. It stays open through selection changes
and deselection, and the choice is remembered. On desktop, opening it narrows the visible canvas
without moving the drawing under the pointer unless the selected thing would be covered; then it
pans just enough to keep the selection and its toolbar in view. The **Format** tab edits the
selection. Changes apply to every selected shape, and a value that differs between them shows as
**Mixed**.

With one shape selected, the top of the tab shows its kind, a **Locked** chip when it is locked,
**Duplicate** and **Delete**, and a field for its text or line label. Typing there does not
change the diagram until you apply it: <kbd>Enter</kbd>, <kbd>Tab</kbd> or leaving the field
applies the text as one undo step, <kbd>Shift</kbd>+<kbd>Enter</kbd> starts a new line and
<kbd>Esc</kbd> cancels. Until then the field shows **Not applied**. Text over the 4,096-character
limit stays in the field, with a count of how far over it is, and is applied once you shorten it.

- **Style**: fill, stroke colour and width, dash, sketchy outline, corner rounding, opacity and
  shadow.
- **Text**: font family and size, bold, italic, alignment and colour, and **Fit**, which sizes the
  selected shapes to their text.
- **Line**: line shape, start and end arrowheads, swap, and label position.
- **Arrange**: order, align, distribute, auto layout, tidy up, tidy up lines, group and lock.
- **Boundaries**: put a boundary around a selection, move into or remove from one, and switch **Fit to contents**.
- **Position and size**: X, Y, width, height and rotation.
- **Connect to…** connects the selection to another shape without a pointer.

In number fields, <kbd>↑</kbd> and <kbd>↓</kbd> change the value, by 10 with <kbd>Shift</kbd> and
by a tenth with <kbd>Alt</kbd>. <kbd>Enter</kbd>, <kbd>Tab</kbd> or leaving the field applies a
typed value, and <kbd>Esc</kbd> restores it. A field also accepts simple arithmetic such as
`120+40`.

In a Format field with no unapplied typing, <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes the last change
to the diagram and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> or <kbd>Ctrl</kbd>+<kbd>Y</kbd>
redoes it. Typing that is not applied yet counts as an unsaved change, so it is never lost: see
[Autosave and the save status](#autosave-and-the-save-status).

With nothing selected, **Format** shows the page settings, **Page** (its name and the background,
grid, snapping and guide preferences), and **Default style**, the style that new shapes, text and
arrows start with. **Reset** restores the default style.

### Outline

The **Outline** tab lists the page's shapes in reading order, with their connections, so you can
work through a diagram without a pointer. Use <kbd>↑</kbd> and <kbd>↓</kbd> to move and select
(<kbd>Shift</kbd> adds), <kbd>Home</kbd>, <kbd>End</kbd>, <kbd>Page Up</kbd> and
<kbd>Page Down</kbd> to jump, or type the start of a name. <kbd>Space</kbd> adds or removes a
shape, <kbd>Enter</kbd> shows the selection on the canvas and moves focus there, <kbd>F2</kbd> or
a double-click shows the shape and edits its text, and <kbd>Delete</kbd> removes it.
<kbd>Ctrl</kbd>+<kbd>F</kbd> moves to the filter box; in the filter, <kbd>Esc</kbd> clears it and
<kbd>↓</kbd> or <kbd>Enter</kbd> returns to the list.

<a id="find-objects"></a>

### Find shapes

Press <kbd>Ctrl</kbd>+<kbd>F</kbd> on the canvas (or choose **More** > **Find…**) to search
the open diagram. The find bar searches shape text and line labels, shape names and
descriptions, and the names of installed pack shapes such as “Virtual machine”. It ignores case
unless **Match case** is checked. **All pages** is the default; choose **This page** to limit it
to the current page. Hidden shapes are excluded, and locked shapes are included.

The count shows the current match and total, for example `3 of 12`. The first match selects
automatically; <kbd>Enter</kbd> goes to the next and <kbd>Shift</kbd>+<kbd>Enter</kbd> to the
previous, wrapping at either end. The canvas pans to the match and switches pages when needed.
Matches are marked without dimming the drawing. <kbd>Esc</kbd> closes the bar and leaves the
selection in place. The list stops at 10,000 matches and marks a larger result with `+`.
The Outline’s own <kbd>Ctrl</kbd>+<kbd>F</kbd> still filters only that page; typing in any text
field keeps its normal shortcut behavior.

### Layers

Each page has one or more layers. New shapes go on the active layer, marked with a dot. In the
**Layers** tab, **Add layer** creates a layer, and each row can be made active, renamed, hidden,
shown, locked and unlocked. The row menu offers **Rename**, **Move up**, **Move down**, **Move
selection here** and **Delete layer**. Deleting a layer moves its shapes to the Base layer, which
cannot be deleted. Hiding or locking a layer never removes or changes its shapes.

### Pages

The page tabs at the bottom left switch between pages. Choose **+** to add a blank page, or
**Add template page** beside it to choose from the starting-point grid. Double-click a tab, or press
<kbd>F2</kbd>, to rename it, and right-click it, or press <kbd>Shift</kbd>+<kbd>F10</kbd>, for
**Rename**, **Duplicate**, **Add template page**, **Move left**, **Move right** and **Delete**.
Deleting a page that has shapes asks first, and the last page cannot be deleted. A diagram can
have up to 32 pages. Page and layer names can have up to 120 characters; a longer name is refused,
not shortened.

### Copy and paste

<kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>X</kbd> and <kbd>Ctrl</kbd>+<kbd>V</kbd> copy,
cut and paste shapes, including between diagrams. Pasted shapes land at the pointer, and pasting
again offsets each copy a little further. Pasted shapes are unlocked, and a line end attached
to a shape that was not copied becomes free. Pasting plain text adds a text shape. Files cannot be
pasted onto the canvas. <kbd>Ctrl</kbd>+<kbd>D</kbd> duplicates the selection, and
<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd> and <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> copy and
paste a style.

### Zoom, pan and view options

- Scroll or swipe to pan, and hold <kbd>Shift</kbd> to scroll sideways. Drag with the middle mouse
  button, hold <kbd>Space</kbd> and drag, or use the Hand tool to pan.
- Hold <kbd>Ctrl</kbd> while scrolling, or press <kbd>+</kbd> and <kbd>-</kbd>, to zoom. The bar
  has minus, fit and plus; **More** > **Zoom levels** also has **Zoom to 100%** and **Zoom to selection**.
  On a phone, fit leaves about 20 pixels around the drawing.
- **More** > **View options** turns the grid, snapping to the grid and smart guides on and off, chooses the
  canvas theme (**Match editor**, **Light** or **Dark**), and shows or hides the sidebar and
  Format panel. It also toggles the **Mini-map** (<kbd>M</kbd> on the canvas, or
  <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>).
- The optional mini-map in the bottom-right corner shows the page, its shapes and lines, and
  a rectangle for the visible canvas. Click to centre the view there, or drag to pan. Focus it with
  <kbd>Tab</kbd> and use arrow keys to pan; <kbd>Shift</kbd> makes larger steps, and <kbd>Esc</kbd>
  returns focus to the canvas. It never appears in print, SVG or PNG exports.

The view options (including the mini-map) and the page background, grid, snapping and guide settings
in **Format** are kept on this device, not in the diagram. The default style and recent shapes last
for the current session.

In a high contrast or other forced-colours mode, the Studio uses the system colours. The canvas
draws outlines, lines, arrowheads and labels in the system text colour and drops shadows and
transparency. Fills you chose are kept, with black or white text, whichever contrasts more. Small
glyphs inside shapes also switch to black or white when their colour would be hard to read on the
fill. Exports are unaffected: SVG and PNG files always use the light theme.

### Undo and redo

<kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes and <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> or
<kbd>Ctrl</kbd>+<kbd>Y</kbd> redoes, as do the buttons in the top bar. Each step is one complete
gesture or command, such as moving a whole selection or applying an import, and the Studio keeps up
to 200 steps for the open diagram. Undo works after an autosave.

### Export

**Share** in the top bar gives away the open diagram, including in the interactive preview:

- **PNG image** saves the current page on a white or transparent background at 0.5x, 1x, 2x or 3x.
  A PNG is limited to 4,096 pixels on either side and 8,388,608 pixels in total; choose a smaller
  scale or export SVG for larger pictures.
- **SVG** saves a picture of the visible layers. When there is more than one page, **SVG — this
  page** and **SVG — all pages** are separate; the all-pages picture stacks the named pages in order.
- **Print** prints the current page, or **Print — this page** and **Print — all pages** when there
  is more than one page.
- **Mermaid text** saves the current page as a Mermaid flowchart after you review what it leaves
  out. See [Import Mermaid](#import-mermaid).
- **LedgerBoard file** downloads the whole editable diagram, including hidden layers, as a
  `.ledgerdraw` file. For an older `.ledger.json` diagram, the copy is upgraded to the new format;
  the original file is not changed.

In VS Code, each export asks where to save the file. In the web app, exports download. After a
`.ledgerdraw` download, the Studio asks you to confirm that you kept the file. Once you confirm, a
draft's chip says **Downloaded**, and the Studio stops warning before you leave the draft until you
change it again. If the browser cannot write files, **Save a copy as…**
downloads the diagram instead.

Choose **Share** > **Print** or use the browser's print command to print the whole current
page, not just the visible canvas. **Print — all pages** prints each page separately in diagram order.
Printing hides the Studio chrome, scales each page to fit the paper and always uses the light theme.

### Import Mermaid

With a diagram open, choose **More** > **Import Mermaid…** and paste the contents of a Mermaid
code fence, not the fence or the Markdown note. The flowchart is added to the current page. On
Home, **Import Mermaid…** turns a flowchart into a new diagram named "Imported flowchart" instead.
Start with `flowchart LR`, `flowchart TD`, `flowchart RL` or `flowchart BT`. Use one statement per
line, simple non-reserved IDs and double-quoted labels:

```mermaid
flowchart LR
  A["Checkout"] -->|"send"| B("Mail")
  A -- "check" --> C{"Payment received?"}
  D(("Retry"))
```

Square brackets, parentheses, double parentheses and braces import as rectangle, rounded
rectangle, ellipse and diamond respectively. Bare IDs default to rectangles. Use `#quot;` or
decimal escapes such as `#124;` for label punctuation. The parser reports unsupported syntax
with line numbers and refuses the entire import; directives, HTML, click handlers, links,
subgraphs, chains and cycles are not supported. The limit is 512 KiB and 480 nodes and arrows
combined.

**Preview** shows the proposed page and the object changes before **Apply** places anything.
On an existing page, optionally enter `sourceId existingId` on separate lines under **Map
source IDs to existing nodes**. Only those nodes may change shape or label; their positions and
sizes stay as they were. Targets must be visible and unlocked. Unmapped nodes get new objects
on the active writable layer, even when their IDs collide. Identical visible
directed arrows and labels are reused; old objects and arrows are never automatically deleted.
Use **Undo** to reverse the whole import. The preview does not save a file or edit a note.
Once applied, the import follows the same save rules as other diagram edits. If the file
changes during review, the open draft is kept and the stale preview cannot be applied.

**Share** > **Mermaid text** lists what the export loses, then **Export with losses** saves an
`.mmd` file. Export preserves supported node IDs, shapes, labels and directed topology, using
`flowchart LR`. It does not preserve layout, paint order, styling, line ports, waypoints,
metadata or other pages. Ink, groups and hidden objects are listed as omissions. The Studio refuses
incompatible topology, for example free-ended arrows, undirected lines or arrows that form a cycle,
and verifies that the exported source can be imported again before offering it.

### Review a proposal

A proposal is a reviewed list of changes to one page, such as one prepared with
`npm run diagram -- propose` (see [Proposal API](#proposal-api)). Choose **More** > **Paste
changes (JSON)…**, paste the JSON, then choose **Preview**. The Studio shows the proposed page and lists
the before and after records for each addition, replacement or removal. Review on the proposal's
page; it must not change hidden or locked objects. **Apply** commits all the reviewed operations as
one undoable edit. Use **Cancel** or <kbd>Esc</kbd> to leave the diagram untouched. Editing the
input clears the preview, and an outdated proposal or changed diagram must be reviewed again.

### Propose changes with the VS Code model

In the VS Code panel, choose **More** > **Propose with VS Code…**, describe an edit, then choose
**Review payload**. Select shapes first to share just those editable shapes and the editable
lines between them. With no selection, the payload covers editable shapes and their
lines on the current page. It includes their IDs, types, labels and positions or endpoints,
but excludes other pages, hidden and locked objects, ink, groups, file and board content,
ticket links, and metadata. To narrow a payload, cancel and change the selection.

Read **Exact payload to send**, including the model instructions, before choosing **Approve
and send**. Only this text goes to the VS Code Copilot model; the provider may process it
outside the device. LedgerBoard adds no workspace context, uses no model tools or fallback,
and does not save prompts. The web app and CLI do not have a model option.

**Cancel** or <kbd>Esc</kbd> stops waiting and discards late results; it cannot retract text
already sent. If the model is unavailable, blocked by quota or access, or produces an invalid
reply, nothing changes. Check access and review a fresh request, or paste a proposal
offline. The Studio discards a reply if the open diagram or page changed while waiting.

A model can suggest adding, removing, connecting and relabeling objects; it cannot move or
restyle existing objects. Read the text diff and proposed diagram before choosing **Apply**.
Diagrams autosave after **Apply**, just like any other edit. **Undo** reverses the whole
proposal, including after an autosave.

### Tidy with Copilot

In the VS Code panel, choose **More** > **Tidy with Copilot…**. Optionally describe the layout,
for example `group by tier` or `databases at the bottom`, then choose **Review payload**.
Select shapes first to share only those editable shapes and lines between them; with no
selection it shares the editable shapes and their lines on the current page. Selecting a
group or boundary includes its editable shapes, not its group record or frame. The exact payload
contains the instruction (empty when omitted) and, for each scoped object, only `id`, `kind`,
optional `shape`, `text`, `box` or line `from`/`to`, as applicable. It excludes hidden and
locked objects and their descendants, ink, other pages, groups and boundary frames, file and
board content, ticket links and other metadata. To narrow it, cancel and change the selection.

Read **Exact payload to send**, including the model instructions, before choosing **Approve and
send**. Only that text goes to the VS Code Copilot model; it may be processed outside the device.
LedgerBoard adds no workspace context, model tools or fallback, and does not save prompts.
There is no model option in the web app or CLI.

The model returns a JSON layout plan, never coordinates or executable operations. The exact
shape is:

```json
{
  "direction": "LR",
  "groups": [{"name": "Frontend", "members": ["a", "b"]}],
  "rank": {"a": 0, "b": 1},
  "labels": [{"id": "c", "text": "Orders API"}]
}
```

At least one of `direction`, `groups`, `rank` and `labels` must be present; the sections
are otherwise optional. `direction` is `TB` (top to bottom), `LR` (left to right), `BT`
(bottom to top) or `RL` (right to left). A group has a nonblank `name` and at least one
editable shape ID in `members`; names cannot repeat, even with different case or surrounding
whitespace. A shape cannot occur twice in a group or in two groups. `rank` maps editable shape
IDs to integer layer hints from 0 to 99; equal ranks share a layer and empty tiers are compacted.
`labels` has unique editable shape or line IDs and string text; an empty string clears a
label. IDs must come from the exact payload, and unknown fields and duplicate JSON keys are
refused. The caps are 20 groups, 100 members per group, 100 rank hints, 100 labels and 200
combined member/rank/label entries. Names and labels follow the 4,096-character diagram text
limit; the instruction is capped at 1,000 characters and the exact payload and model response
at 32 KiB each. The model cannot create or delete shapes or lines, or move them directly.

LedgerBoard converts groups to named local boundaries; it reuses a unique visible, unlocked
boundary with that name, or creates a frame and group locally. Ranks are hints to the existing
layered layout engine, not positions. The local engine computes positions and line routing;
an existing shape's kind and size are preserved. New boundaries use the active writable layer.
**Review** shows the text diff and proposed drawing before **Apply** commits the complete result
as one undo step, including after autosave. **Cancel** or <kbd>Esc</kbd> discards the review and
stops waiting; it cannot retract text already sent and discards late replies. A change to the
open diagram or page while waiting also discards the reply, even if you return to that page.
If the model is unavailable, blocked or replies invalidly, nothing changes.

### Link diagrams to tickets

The board shows a live first-page picture for each linked ticket without opening Diagrams first.
Choose it to open the drawing; **Back to ticket** returns to the same ticket. Done tickets show
only a small diagram icon. In a ticket panel choose **Choose a diagram** to search and link one
when the project already has diagrams, or **Draw a new one** to create a named drawing already
linked to that ticket; its creation is announced without covering the shapes. **Remove the link**
does not delete the diagram; **Undo** reverses a link or unlink. **Show the picture on the card**
is on by default and writes an optional `Diagram picture: off` detail only when turned off.

The chain button on a gallery card or open drawing lists open tickets with tick boxes; **New
ticket** adds a ticket in the first column and links it at once. If there is no board, that starts
it. A diagram opened from a separate disk file is copied into the project before linking; the
original file is unchanged. **Link diagrams** in the board toolbar opens a tray: drag a picture
onto a ticket or choose a ticket without dragging. When it is empty, **New diagram** starts one.
The old **Linked diagrams** action still filters the gallery; **Show all diagrams** clears that
filter. An open diagram's linked tickets also appear as chips in the top bar. A ticket not on the
open board is marked **not on this board**. Links live in each drawing's ticket ID list, never in
the board Markdown; only the picture preference travels there.

### Older `.ledger.json` diagrams

Diagrams saved by earlier releases use the version 1 `.ledger.json` format. They open read-only,
with a banner, and are marked **Older format** on Home and in the tree. Choose **Upgrade to the new
format** in the banner or in **More actions** to write an editable `.ledgerdraw` copy beside the
original and open it. The upgrade keeps everything in the drawing, and the original file is never
changed or deleted. An older-format diagram can still be renamed, moved and deleted; a rename keeps
its `.ledger.json` extension. When a folder holds both `name.ledgerdraw` and
`name.ledger.json`, only the `.ledgerdraw` is listed. A file saved by a newer LedgerBoard release
that uses a later format version does not open; the Studio explains why and leaves the file
unchanged.

### Autosave and the save status

Edits to a diagram in the diagrams folder, or opened from a file, save automatically about a third
of a second after each change: the Studio saves automatically as you work. Each save rechecks the
file before writing and verifies the result. Typing in a Format field, or a page or layer name,
that is not applied yet also counts as an unsaved change: saving, switching or closing the
diagram, renaming it and <kbd>Ctrl</kbd>+<kbd>S</kbd> apply it first. The chip next to the
diagram's name shows the state:

| Chip | Meaning |
|---|---|
| **Saved** | Every change is in the file. Hover to see when it was last saved. |
| **Unsaved changes** | A change is saved in a moment, or typing in a field is not applied yet. Click the chip to save now, or press <kbd>Ctrl</kbd>+<kbd>S</kbd>. |
| **Saving…** | The Studio is writing the file. |
| **Needs attention** | Changes are not saving automatically, for example because the file changed elsewhere or cannot be written. Click the chip to go to the banner that explains what to do. |
| **Draft — not saved yet** | The diagram is not in a file yet. Click the chip, then choose **Save a copy as…** or **Download .ledgerdraw copy** to keep it. |
| **Downloaded** | A draft whose downloaded copy you confirmed keeping, and which has not changed since. The copy you kept has every change, but the draft is still not saved to a folder. |
| **Read-only** | The diagram uses the older format, so it opens read-only until you upgrade it, or the file cannot be changed. |

Before the window closes or reloads, the Studio finishes any pending save. While a diagram has
unsaved changes, the web app asks before the page is closed or reloaded, and an installed app update
waits until the diagram is saved. Closing a diagram whose changes could not be saved asks whether to
discard them or keep editing.

<a id="google-drive-and-onedrive-versions"></a>

### GitHub, Google Drive and OneDrive versions

Choose **More actions** > **Version history…** to save the open diagram to Google Drive or OneDrive
and to reopen saved versions. These are explicit actions: ordinary editing and autosave stay local,
and nothing leaves your device until you connect and save. Only the open diagram is sent, never
the board's Markdown files. Ticket IDs stay in the copy; ticket titles and board content never
leave with a diagram. A saved version never
replaces an earlier one. A version is named and typed by the format of its content: a
`.ledgerdraw` file (`application/vnd.ledgerboard.drawing`) for a current diagram, or a
`.ledger.json` file (`application/json`) for an older one. A version whose name does not match its
content is refused. Opening a version verifies it and produces an unsaved local copy, never a
remote editing target; <kbd>Save</kbd> writes to a local destination, not back to the cloud.

**GitHub.** Choose **Open from GitHub…** on Home or **More actions → Save to GitHub…** while a
diagram is open. Connect with your own GitHub account, install LedgerBoard Diagrams on selected
repositories, and choose a repository, branch and folder. Existing filenames are not replaced
without confirmation; GitHub retains the previous file in commit history. Only `.ledgerdraw` and
`.ledger.json` files are shown; saved copies keep ticket IDs but not ticket titles or board content.

The public web app keeps **Cloud storage…** beside the board for explicit GitHub copies.
Choose **Where it is saved** and **OneDrive** instead to save the entire project together with
automatic synchronization.

**Google Drive.** The connector is separate from the hidden board app-data connector and uses only
the `drive.file` scope. **Review consent & connect** opens Google's native authorization and
**Choose Drive folder…** opens its native picker. Choose an existing My Drive folder, or leave the
selection at the My Drive root. **Open existing Drive file…** opens a user-selected `.ledger.json`
as a verified local copy. **Create version** writes the current committed diagram to a new visible
file; **Open as local copy** verifies the stored digest, file identity and stable revision;
**Compare versions** shows differences only between versions of the same diagram. If a create
cannot be verified, **Check pending version** reads the original reserved file ID without writing,
and **Retry same version** rechecks first and resends only the captured snapshot with that same
ID. It never falls back to another ID or overwrites anything. Disconnect clears local access and
tries to revoke the broker grant without deleting files.

**OneDrive.** The public web app uses whole-project OneDrive storage; the separate diagram
version panel remains in VS Code. It uses the dedicated app folder by default. Enter a
relative path such as `Projects/Design`, then choose **Use folder** to reopen it or **Create folder
if missing** to create only missing segments. The root is the app folder when the path is empty.
The public browser uses LedgerBoard's registration; visitors do not enter a Microsoft application
ID. VS Code uses its Microsoft authentication provider and can use a public application ID from
settings. **Access folders anywhere in my
OneDrive** is a separate opt-in for delegated `Files.ReadWrite`, not `Files.ReadWrite.All`. It lets
you choose folders in your own OneDrive; the default `Files.ReadWrite.AppFolder` remains narrower.
**Save OneDrive version…** creates a new immutable version. **Refresh versions** lists versions and
ordinary `.ledger.json` files in the chosen folder. If an upload acknowledgement is lost, **Check
interrupted save** verifies the original name and digest without replaying the upload. Disconnect
clears local access and never deletes OneDrive files.

See [diagram cloud storage](../diagram-cloud-storage.md) for setup, privacy and provider smoke
checks.

### Changes made outside the Studio

The Studio watches the open file: VS Code reports changes as they happen, and the web app checks
every few seconds and when its window regains focus. A diagram without unsaved changes reloads
automatically, keeping the current page if it still exists, the current tool and any selection that
is still visible. If you have unsaved changes, including typing in a field that is not applied yet,
the Studio keeps your draft, pauses autosave and shows a banner with these choices:

- **Compare** lists each value in your diagram next to the value in the file.
- **Reload from disk** discards your changes after you confirm.
- **Save a copy** keeps your changes in a new file.
- **Try again** saves again, for example after access is restored.

These checks do not lock other apps out of the file, so avoid editing the same diagram in two apps
at once.

## Keyboard shortcuts

Choose **Keyboard shortcuts** in the top bar, or press <kbd>?</kbd> on the canvas, to see the canvas
shortcuts in the Studio. In these tables, <kbd>Ctrl</kbd> means <kbd>⌘</kbd> (Command) on macOS, and
<kbd>Alt</kbd> is <kbd>Option</kbd>. On macOS, the shortcut sheet, menus and tooltips show the
symbols <kbd>⌃</kbd>, <kbd>⌥</kbd>, <kbd>⇧</kbd> and <kbd>⌘</kbd>, so <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd>
appears as <kbd>⇧⌘Z</kbd>.

**Tools** (canvas focused)

| Keys | Action |
|---|---|
| <kbd>V</kbd>, <kbd>H</kbd> | Select, Hand |
| <kbd>R</kbd>, <kbd>U</kbd>, <kbd>O</kbd>, <kbd>D</kbd> | Rectangle, Rounded rectangle, Ellipse, Diamond |
| <kbd>A</kbd>, <kbd>L</kbd> | Arrow, Line |
| <kbd>T</kbd>, <kbd>P</kbd>, <kbd>E</kbd> | Text, Pen, Eraser |
| <kbd>Shift</kbd>+tool key, or the tool key twice | Choose the tool and keep it after use |
| <kbd>Q</kbd> | Keep the tool after use, on or off |
| <kbd>Space</kbd> (hold) | Pan while held |
| <kbd>Esc</kbd> | Cancel the current gesture, return to Select, select the parent group, then clear the selection |

**Edit** (canvas focused)

| Keys | Action |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>Z</kbd> | Undo |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd>, <kbd>Ctrl</kbd>+<kbd>Y</kbd> | Redo |
| <kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>X</kbd>, <kbd>Ctrl</kbd>+<kbd>V</kbd> | Copy, cut, paste |
| <kbd>Ctrl</kbd>+<kbd>D</kbd> | Duplicate |
| <kbd>Delete</kbd>, <kbd>Backspace</kbd> | Delete |
| <kbd>Ctrl</kbd>+<kbd>A</kbd> | Select all |
| <kbd>Ctrl</kbd>+<kbd>G</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> | Group, ungroup |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd> | Put a boundary around the selection |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>M</kbd> | Move into a boundary chosen by name |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>U</kbd> | Remove the selection from its boundary |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>L</kbd> | Auto layout: preview the selection or page |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>T</kbd> | Tidy up: tidy the selection or page immediately |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>E</kbd> | Tidy up lines: tidy the selection or page immediately |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> | Lock or unlock |
| <kbd>Ctrl</kbd>+<kbd>]</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>]</kbd> | Bring forward, bring to front |
| <kbd>Ctrl</kbd>+<kbd>[</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>[</kbd> | Send backward, send to back |
| <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>V</kbd> | Copy style, paste style |
| <kbd>Ctrl</kbd>+<kbd>S</kbd> | Save now |

While Auto layout is open, <kbd>Tab</kbd> moves through its options and buttons, <kbd>Enter</kbd>
activates a button, and <kbd>Esc</kbd> cancels without changing the diagram.

In **More** > **Tidy with Copilot…**, <kbd>Tab</kbd> moves between the instruction, **Review
payload**, **Approve and send**, **Apply** and **Cancel**; <kbd>Enter</kbd> activates a button
and <kbd>Esc</kbd> cancels without applying anything. The exact payload and review receive focus
when ready.

**Canvas** (canvas focused)

| Keys | Action |
|---|---|
| Arrow keys | Move the selection by 1, or pan when nothing is selected |
| <kbd>Shift</kbd>+arrow keys | Move the selection by 10, or pan further |
| <kbd>[</kbd>, <kbd>]</kbd> | Select the previous or next object in reading order |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+arrow key | Add a connected shape on that side of the selected shape |
| <kbd>Enter</kbd>, <kbd>F2</kbd> | Edit text or label |
| <kbd>/</kbd>, <kbd>Ctrl</kbd>+<kbd>K</kbd> | Quick create |
| <kbd>Ctrl</kbd>+<kbd>F</kbd> | Find across the diagram |
| <kbd>Shift</kbd>+<kbd>F10</kbd>, <kbd>ContextMenu</kbd> | Open the menu for the selection or the canvas |
| <kbd>?</kbd> | Keyboard shortcuts |

In Find, <kbd>Enter</kbd> and <kbd>Shift</kbd>+<kbd>Enter</kbd> select the next and previous match;
<kbd>Esc</kbd> closes the bar without clearing the selection.

In the **Shapes** library, <kbd>Tab</kbd> reaches **Shapes and icons**; <kbd>Enter</kbd> opens it.
In the manager, <kbd>Tab</kbd> and <kbd>Shift</kbd>+<kbd>Tab</kbd> move through **Add pack…**,
**Show**, **Remove** and **Close**; <kbd>Space</kbd> toggles a switch,
<kbd>Enter</kbd> activates a button, and <kbd>Esc</kbd> closes the dialog.

**Text editing**

| Keys | Action |
|---|---|
| <kbd>Shift</kbd>+<kbd>Enter</kbd> | New line |
| <kbd>Enter</kbd>, <kbd>Tab</kbd> | Finish editing and keep the text |
| <kbd>Esc</kbd> | Finish the text and keep it |
| <kbd>Ctrl</kbd>+<kbd>S</kbd> | Keep the text and save |

**Mouse**

| Keys | Action |
|---|---|
| <kbd>Shift</kbd>+click | Add to or remove from the selection |
| <kbd>Shift</kbd>+drag | Keep to one axis, draw or resize with equal proportions, rotate in 15° steps |
| <kbd>Alt</kbd>+drag a selection | Move a copy |
| <kbd>Alt</kbd>+drag a handle or a new shape | Resize or draw from the centre |
| <kbd>Alt</kbd>+drag across empty canvas | Select everything the rectangle touches |
| <kbd>Ctrl</kbd>+drag | Turn snapping off while dragging: move or resize without the grid and smart guides, or keep a line end unattached |
| <kbd>Ctrl</kbd>+scroll | Zoom |
| <kbd>Shift</kbd>+scroll | Pan sideways |
| Middle-button drag | Pan |
| Double-click a shape or line | Edit its text |
| Double-click empty canvas | Quick create |
| Double-click a bend | Remove the bend |

**View**

| Keys | Action |
|---|---|
| <kbd>+</kbd>, <kbd>-</kbd>, <kbd>Ctrl</kbd>+<kbd>+</kbd>, <kbd>Ctrl</kbd>+<kbd>-</kbd> | Zoom in, zoom out |
| <kbd>0</kbd>, <kbd>Shift</kbd>+<kbd>1</kbd> | Zoom to fit |
| <kbd>1</kbd>, <kbd>Shift</kbd>+<kbd>0</kbd>, <kbd>Ctrl</kbd>+<kbd>0</kbd> | Zoom to 100% |
| <kbd>2</kbd>, <kbd>Shift</kbd>+<kbd>2</kbd> | Zoom to the selection |
| <kbd>M</kbd>, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> | Show or hide the mini-map |
| In the mini-map: arrow keys; <kbd>Shift</kbd>+arrow keys; <kbd>Esc</kbd> | Pan; pan further; return focus to the canvas |
| <kbd>Ctrl</kbd>+<kbd>\\</kbd> | Show or hide the sidebar |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>\\</kbd> | Show or hide Format |

**Top bar, sidebar and Format**

| Where | Keys | Action |
|---|---|---|
| Top bar | <kbd>←</kbd>, <kbd>→</kbd> | Move between controls |
| Diagram name | <kbd>F2</kbd>, then <kbd>Enter</kbd> or <kbd>Esc</kbd> | Rename, then keep or cancel |
| Sidebar and Format panel tabs | <kbd>←</kbd>, <kbd>→</kbd>, <kbd>Home</kbd>, <kbd>End</kbd> | Switch tabs |
| Sidebar edge | <kbd>←</kbd>, <kbd>→</kbd> (<kbd>Shift</kbd> for larger steps), <kbd>Home</kbd>, <kbd>End</kbd>, <kbd>Enter</kbd> | Resize; narrowest, widest, default width |
| Tool dock | <kbd>←</kbd>, <kbd>→</kbd>, <kbd>Home</kbd>, <kbd>End</kbd>; <kbd>Esc</kbd> | Move between tools; return to the canvas |
| Format number fields | <kbd>↑</kbd>, <kbd>↓</kbd> (<kbd>Shift</kbd> ×10, <kbd>Alt</kbd> ×0.1); <kbd>Enter</kbd>, <kbd>Tab</kbd>; <kbd>Esc</kbd> | Change; apply; restore |
| Format text and label field | <kbd>Enter</kbd>, <kbd>Tab</kbd>; <kbd>Shift</kbd>+<kbd>Enter</kbd>; <kbd>Esc</kbd> | Apply; new line; cancel |
| Format field with nothing to apply | <kbd>Ctrl</kbd>+<kbd>Z</kbd>; <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd>, <kbd>Ctrl</kbd>+<kbd>Y</kbd> | Undo; redo the last change to the diagram |

**Diagrams tree**

| Keys | Action |
|---|---|
| <kbd>↑</kbd>, <kbd>↓</kbd>, <kbd>Home</kbd>, <kbd>End</kbd> | Move |
| <kbd>→</kbd>, <kbd>←</kbd> | Expand or collapse a folder |
| <kbd>Enter</kbd>, <kbd>Space</kbd> | Open |
| <kbd>F2</kbd> | Rename |
| <kbd>Delete</kbd>, <kbd>Ctrl</kbd>+<kbd>Backspace</kbd> | Delete or move to the trash |
| <kbd>Ctrl</kbd>+<kbd>D</kbd> | Duplicate |
| <kbd>Shift</kbd>+<kbd>F10</kbd>, <kbd>ContextMenu</kbd> | Open the menu |
| Letters | Jump to the next matching name |
| In search: <kbd>↓</kbd>, <kbd>Enter</kbd>, <kbd>Esc</kbd> | Move to the results, open the first match, clear the search |

On a Home card, <kbd>Enter</kbd> opens the diagram, <kbd>F2</kbd> renames it,
<kbd>Delete</kbd> or <kbd>Ctrl</kbd>+<kbd>Backspace</kbd> deletes it, <kbd>Ctrl</kbd>+<kbd>D</kbd>
duplicates it, and <kbd>Shift</kbd>+<kbd>F10</kbd> or <kbd>ContextMenu</kbd> opens its menu. While
Home is showing, <kbd>Enter</kbd> or <kbd>Space</kbd> on a library shape starts a new diagram with
that shape.

**Starting points**

| Where | Keys | Action |
|---|---|---|
| New diagram button | <kbd>↓</kbd>, <kbd>Shift</kbd>+<kbd>F10</kbd>, <kbd>ContextMenu</kbd> | Open its menu; choose **Starting points** |
| Cards | <kbd>←</kbd>, <kbd>→</kbd>, <kbd>↑</kbd>, <kbd>↓</kbd>, <kbd>Home</kbd>, <kbd>End</kbd> | Move between cards; first or last |
| Cards | <kbd>Enter</kbd>, <kbd>Space</kbd>; <kbd>Esc</kbd> | Choose a drawing; close without choosing |

**Shapes library and quick create**

| Where | Keys | Action |
|---|---|---|
| Library | <kbd>↑</kbd>, <kbd>↓</kbd>, <kbd>←</kbd>, <kbd>→</kbd>, <kbd>PageUp</kbd>, <kbd>PageDown</kbd>, <kbd>Home</kbd>, <kbd>End</kbd> | Move; <kbd>←</kbd> and <kbd>→</kbd> collapse and expand a section heading |
| Library | <kbd>Enter</kbd>, <kbd>Space</kbd> | Add at the centre of the view |
| Library | <kbd>Alt</kbd>+<kbd>Enter</kbd> | Add and connect to the selected shape |
| Library | <kbd>Shift</kbd>+<kbd>F10</kbd>, <kbd>ContextMenu</kbd> | Open the menu |
| Library | A letter, <kbd>/</kbd>, <kbd>Ctrl</kbd>+<kbd>K</kbd> | Search |
| Library search | <kbd>↓</kbd>, <kbd>Enter</kbd>, <kbd>Esc</kbd> | Move to the results, add the first, clear the search |
| Quick create | <kbd>↑</kbd>, <kbd>↓</kbd>, <kbd>Tab</kbd>; <kbd>Enter</kbd>; <kbd>Esc</kbd> | Choose; add; close |

**Outline, layers and pages**

| Where | Keys | Action |
|---|---|---|
| Outline | <kbd>↑</kbd>, <kbd>↓</kbd> (<kbd>Shift</kbd> adds), <kbd>Home</kbd>, <kbd>End</kbd>, <kbd>PageUp</kbd>, <kbd>PageDown</kbd>, letters | Move and select; jump to a matching name |
| Outline | <kbd>Space</kbd>; <kbd>Enter</kbd>; <kbd>F2</kbd>; <kbd>Delete</kbd>, <kbd>Backspace</kbd> | Add or remove from the selection; show on the canvas; edit text; delete |
| Outline | <kbd>Ctrl</kbd>+<kbd>F</kbd>; in the filter, <kbd>↓</kbd>, <kbd>Enter</kbd>; <kbd>Esc</kbd> | Filter; back to the list; clear the filter |
| Layers | <kbd>↑</kbd>, <kbd>↓</kbd>; <kbd>F2</kbd>; <kbd>Delete</kbd>; <kbd>Shift</kbd>+<kbd>F10</kbd>, <kbd>ContextMenu</kbd> | Move; rename; delete; open the menu |
| Page tabs | <kbd>←</kbd>, <kbd>→</kbd>, <kbd>Home</kbd>, <kbd>End</kbd>; <kbd>Enter</kbd>, <kbd>Space</kbd> | Move; switch to the page |
| Page tabs | <kbd>F2</kbd>; <kbd>Delete</kbd>, <kbd>Backspace</kbd> | Rename; delete |
| Page tabs | <kbd>Alt</kbd>+<kbd>←</kbd>, <kbd>Alt</kbd>+<kbd>→</kbd> (or <kbd>Ctrl</kbd>+<kbd>Shift</kbd> with an arrow) | Move the page |
| Page tabs | <kbd>Shift</kbd>+<kbd>F10</kbd>, <kbd>ContextMenu</kbd> | Open the menu |

## Developer reference

The rest of this page is for people who build on the diagram files and modules. New diagrams use
the [`.ledgerdraw` format](format.md); the scene schema below is version 1, the `.ledger.json`
format that earlier releases wrote and that the Studio still opens read-only. Version 2 extends the
same scene model with shape packs, rotation, locking and richer styles.

### Command line

From a repository checkout with Node 22:

```shell
npm run diagram -- validate docs/diagrams/checkout.ledger.json
npm run diagram -- diff before.ledger.json after.ledger.json
npm run --silent diagram -- propose docs/diagrams/checkout.ledger.json p1 docs/diagrams/queue.ops.json
npm run --silent diagram -- render docs/diagrams/checkout.ledger.json > docs/diagrams/checkout.svg
npm run diagram -- check-preview docs/diagrams/checkout.ledger.json docs/diagrams/checkout.svg
npm run --silent diagram -- info docs/diagrams/checkout.ledgerdraw
npm run diagram -- upgrade docs/diagrams/checkout.ledger.json checkout.ledgerdraw
npm run diagram -- pack-from-svg INPUT_DIR OUT_DIR --id PREFIX --name TEXT --license TEXT --origin TEXT [--map MAPPING.json] [--size 64] [--split category|count] [--strict]
```

The diagram-file commands accept version 1 and `.ledgerdraw` files, and `diff` can compare one with the other.
`diff` prints a JSON comparison, `propose` prints a validated proposal and `render` prints an
inert SVG with deterministic UTF-8 bytes. Previews draw version 1 files through the same version 2
model the editor uses, so a file and its upgrade produce identical SVG. `check-preview` compares a
saved SVG against those bytes and fails if it is missing or stale. Both preview commands default to
the first page; pass a page ID as their final argument to choose another. Use `--silent` if
redirecting npm output to a **different** file. `info` prints a drawing's ID, title, tickets and
version from its first line. `upgrade` prints the `.ledgerdraw` text of a version 1 file, or writes
it to a named output file that must not already exist. The CLI never overwrites or changes an input
file and never contacts a service. Invalid input produces a diagnostic on stderr and a nonzero exit.

`pack-from-svg` builds local shape packs from a folder of SVG icons. It validates the packs before
writing, reports exact, approximated and skipped icons in `report.json`, and refuses to overwrite
or modify inputs. See [Building a pack from SVG files](packs.md#building-a-pack-from-svg-files) for
mapping, splitting, limits and provenance requirements.

The [checkout SVG](checkout.svg) is a generated preview, not the editable source. To show a
preview in a note, explicitly add a relative Markdown image link to the SVG.

### Scene schema (version 1)

This section describes the version 1 `.ledger.json` scene, which version 2 extends; see
[`format.md`](format.md) for the `.ledgerdraw` encoding and the version 2 fields.

See the [canonical checkout sample](checkout.ledger.json) and, for version 2, the
[`.ledgerdraw` sample](checkout.ledgerdraw) and its [specification](format.md). Unknown fields are rejected unless
namespaced under `extensions`. IDs are case-sensitive, stable, and opaque to consumers; document,
page and object IDs match `[A-Za-z][A-Za-z0-9_-]{0,63}`. Generate IDs once, not from labels or
positions. Object IDs are scoped to a page, and page IDs to a document.

| Record | Required fields | Optional fields |
|---|---|---|
| Document | `version: 1`, `id`, `title`, `tickets`, `pages` (ID map), `pageOrder` | `description`, `extensions` |
| Page | `name`, `objects` (ID map), `order` | `description`, `extensions` |
| `rect`, `roundedRect`, `ellipse`, `diamond`, `text` | `kind`, `box: [x,y,width,height]` | Object options below |
| `line`, `arrow` | `kind`, `from`, `to` | `bends` (ordered points), object options |
| `ink` | `kind`, `chunks` (ordered nonempty arrays of points) | Object options |
| `group` | `kind`, `members` (ordered object IDs) | Object options |

`tickets` is a list of distinct board IDs such as `AO-002` (`AO-` followed by at least three
digits). An empty list means no ticket links;
the format does not look up a board. Each order list contains every corresponding map ID exactly
once. Object order is back to front. Groups can nest without cycles, and an object has at most one
direct group. Groups do not override paint order.

An endpoint is a free `[x,y]` point or `[nodeId,port]`, where `port` is `north`, `east`, `south`,
`west`, or `center`. References are to nodes on the same page, not another connector, ink or group.
Two bound ends on an arrow define a directed connection. Version 1 rejects directed connection
cycles and self-loops; version 2 allows them, so a flowchart can show a retry loop or two arrows
between the same pair of shapes. Undirected lines and free ends are not part of this graph.
`bends` are authored waypoints, not a generated route. A missing `bends` means a straight
connector.

Object options are `text`, `name`, `description`, `style`, and `extensions`. Text is always plain
data: render via text APIs, never as HTML, scripts or links. Omitted labels and descriptions have
no content. An explicit `name` can supply an accessible name independently of `text`.
Optional style fields are `fill` and `stroke` (`none` or `#RRGGBB`), `strokeWidth` (0–100),
`opacity` (0–1), `fontSize` (1–200), `dash` (`solid`, `dashed`, `dotted`), and `arrowhead`
(`none`, `end`). When omitted, use the host theme's fill and stroke, width 1, opacity 1, font size
14, solid dash and an end arrowhead for `arrow` only. Defaults are not materialized into the file.

Coordinates and dimensions are finite world units in increments of 0.01; coordinates, including
box right and bottom bounds, are within ±100,000. Box dimensions are positive. Source and
canonical output are each at most 4 MiB of UTF-8. Limits per scene: 1–16 pages, 5,000 objects,
100,000 points across all ink and bends, and 500 ticket IDs. A bend list or ink chunk has at most
256 points; repeat chunks to continue a stroke. Known text fields allow 4,096 UTF-16 code units.
JSON nesting is capped at 32 object/array levels. Duplicate JSON keys are rejected even when
spelled differently with escapes. `extensions` preserves opaque JSON data under dotted lowercase
namespace names such as `org.example`; consumers must not execute it or fetch anything from it.
Extension numbers use finite JSON numbers as represented by JavaScript.

#### Optional editor extensions

These settings are additive v1 data. Readers that do not recognize them can still render the
basic shapes, connectors and authored waypoints and must preserve the extensions when writing.

| Where | Namespace | Value |
|---|---|---|
| Page | `app.ledgerboard.layers` | Up to 32 `{id,name,hidden,locked}` records, back to front. Layer IDs are page-local. |
| Object | `app.ledgerboard.layers` | The ID of its layer. Missing or unknown membership uses `base`. |
| Connector | `app.ledgerboard.routing` | `true` enables derived obstacle routing. `bends` still holds the authored pins only. |
| Shape | `app.ledgerboard.symbol` | A built-in symbol ID. The ordinary shape is the fallback when the ID is unknown. |

Pages without layer metadata have one visible, unlocked `base` layer, named Base. Layers change
display order while preserving object order within each layer. A connector is visible only if
its own layer and the layers of any bound ends are visible. Hiding or reordering never removes
objects or changes binding data.

### Canonical bytes and compatibility

Read UTF-8 without a BOM. Write LF, a final newline, fixed document and page field order, sorted
map keys, and one compact record or order entry per line. Record fields and nested opaque keys sort
by UTF-16 code unit. The writer preserves explicit array order and optional fields; it does not
insert timestamps, viewport state, history, prompts, storage metadata or generated routes.

An unsupported positive version is read-only: the reader returns the original source for
download, and the CLI refuses to treat it as v1. Opening never rewrites a file. Future migrations
must be explicit, validate both versions, show the proposed change, and preserve the original or a
backup before saving. Keep each version's canonical fixtures available.

Version 2 documents are written as `.ledgerdraw` text with its own canonical form; see
[Canonical form](format.md#canonical-form). Every valid version 1 document is a valid version 2
document with only its version changed, and the explicit `upgrade` command performs exactly that
change. A `.ledgerdraw` file with a higher version is read-only in the same way.

### Editing and comparison API

The dependency-free ES modules in `src/webview/` run in Node and in browser modules:

- `diagram-codec.mjs`: `readDiagram(source)` reads either format and returns
  `{kind:"editable",document}` or `{kind:"unsupported",version,source}`. Malformed input throws.
  `writeDiagram(document)` validates and returns canonical text for the document's version.
  Decode file bytes as strict UTF-8 before calling the reader. `diagram-document.mjs` holds the
  shared validator `validateDiagram` and the version 1 writer `writeDiagramJson`.
- `diagram-transaction.mjs`: `applyTransaction(document, operations)` returns
  `{document,inverse}` without changing the input. Operations are `putPage` (`id,page`),
  `removePage` (`id`), `putObject` (`page,id,object`), `removeObject` (`page,id`),
  `setOrder` (`page,order`), `setPageOrder` (`order`), `setPageMetadata` (`id,metadata` containing
  `name` and optionally `description,extensions`), and `setMetadata` (`metadata` containing
  `title,tickets` and optional `description,extensions`). `put` replaces or creates one record;
  include order changes when adding/removing IDs. Use one transaction per committed edit. Up to
  500 operations in a version 1 document, or 20,000 in a version 2 document, are staged in order,
  and the final scene is validated as a unit. Apply `inverse`
  to the returned document to restore its predecessor's canonical bytes. The host owns history
  and must not apply an inverse to a different revision.
- `diagram-diff.mjs`: `diffDiagrams(before,after)` groups changes into `topology` (including
  added/removed records, groups and bound ends), `labels`, `appearance` (including paint order),
  `movement` (including free endpoints, bends and ink), and `metadata`. Changes identify the
  relevant page/object and field; `null` denotes an absent optional field. Add/remove entries
  summarize identity rather than repeating every field.

### Cloud version transports

`diagram-drive-versions.mjs` holds the Google Drive create-only transport and host, and
`diagram-onedrive-versions.js` the OneDrive session. Both are injected with their own broker or
transport and are independent of the board connectors. A version is named and typed by the format of
its content, and the host refuses a file whose name, type and content disagree: Drive uses
`.ledgerdraw` with `application/vnd.ledgerboard.drawing` (version 2) or `.ledger.json` with
`application/json` (version 1), and a OneDrive name ends with the same extension. Setup, scopes,
brokers and provider smoke checks are in [diagram cloud storage](../diagram-cloud-storage.md).

### Built-in symbol provenance

Every glyph below uses original geometry stored as the `symbols` shape pack in
`src/webview/diagram-pack-basic.mjs`. The symbol packs use no external assets, logos or fonts and
ship under the repository's MIT license. [Shape packs](packs.md) documents the pack format and the
provenance of every built-in shape.

| Symbol ID | Pack | Source | License |
|---|---|---|---|
| `handoff` | Process | Original LedgerBoard geometry | MIT |
| `check` | Process | Original LedgerBoard geometry | MIT |
| `service` | Systems | Original LedgerBoard geometry | MIT |
| `store` | Systems | Original LedgerBoard geometry | MIT |
| `router` | Systems | Original LedgerBoard geometry | MIT |
| `button` | Wireframe | Original LedgerBoard geometry | MIT |
| `input` | Wireframe | Original LedgerBoard geometry | MIT |

### Service icon provenance

The Services pack uses 20 original, vendor-neutral icons. The [SVG originals](../../images/service-icons/)
and [pack data](../../images/service-icons/services.ledgerpack.json) are committed beside the
extension's other artwork. No vendor logos, service artwork or external assets are used.

| Icon ID | Pack | Source | License |
|---|---|---|---|
| `ai` | Services | Original LedgerBoard artwork | MIT |
| `cache` | Services | Original LedgerBoard artwork | MIT |
| `cluster` | Services | Original LedgerBoard artwork | MIT |
| `container` | Services | Original LedgerBoard artwork | MIT |
| `database` | Services | Original LedgerBoard artwork | MIT |
| `email` | Services | Original LedgerBoard artwork | MIT |
| `events` | Services | Original LedgerBoard artwork | MIT |
| `function` | Services | Original LedgerBoard artwork | MIT |
| `gateway` | Services | Original LedgerBoard artwork | MIT |
| `internet` | Services | Original LedgerBoard artwork | MIT |
| `load-balancer` | Services | Original LedgerBoard artwork | MIT |
| `monitor` | Services | Original LedgerBoard artwork | MIT |
| `people` | Services | Original LedgerBoard artwork | MIT |
| `phone` | Services | Original LedgerBoard artwork | MIT |
| `queue` | Services | Original LedgerBoard artwork | MIT |
| `secret` | Services | Original LedgerBoard artwork | MIT |
| `server` | Services | Original LedgerBoard artwork | MIT |
| `shield` | Services | Original LedgerBoard artwork | MIT |
| `storage` | Services | Original LedgerBoard artwork | MIT |
| `web-page` | Services | Original LedgerBoard artwork | MIT |

### Editor and host API

The pure editor model is shared by the webview and tests, and every export is also published on
`window.LedgerBoardDiagram`:

- `diagram-edits.mjs` builders return `{operations,select}` for one `applyTransaction` call:
  `addNodeEdit`, `insertShapeEdit`, `quickConnectEdit`, `connectEdit`, `reconnectEdit`,
  `connectorRouteEdit`, `moveEdit`, `resizeEdit`, `rotateEdit`, `styleEdit`, `setLabelEdit` (also
  `setTextEdit`), `alignEdit`, `distributeEdit`, `tidyEdit`, `cleanConnectorsEdit`, `groupEdit`, `ungroupEdit`, `arrangeEdit`, `lockEdit`,
  `duplicateEdit`, `pasteEdit` (with `copyPayload`), `removeEdit` (which also removes connectors bound
  to removed shapes and emptied groups), `inkEdit`, `setTitleEdit` and the page edits. An edit aimed at
  locked or hidden content returns no operations and a `reason` of `locked` or `hidden`. Text is
  stored as typed: a label, title, page name or layer name longer than `textLimit(document)` (the
  `limits.text` of 4,096 UTF-16 code units) is refused whole with a `reason` of `too-long` rather than
  shortened, so an editor can keep the draft and show a counter. `setLabelEdit(document, pageId, id,
  text, {fit: true})` on a version 2 document also grows a shape too short for its new label, in the
  same operation; `fitTextEdit(document, pageId, ids)` (Fit to text) sets labelled shapes, group
  members included, to the smallest height at which their labels fit, but not below the shape's
  default height unless it is already shorter. Both measure text as the renderer lays it out (in the
  shape's text box, with the current `setTextMeasurer` measurer) and keep the shape's vertical middle,
  so ports on its sides and the connectors attached there stay where they are. Version 2
  documents get random eight-character object IDs from `newObjectId`; version 1 documents keep
  readable IDs.
- `createHistory`, `commitEdit(history, document, operations)`, `undoEdit` and `redoEdit` keep one
  transaction inverse per committed edit, up to `historyLimit` entries.
- `diagram-routing.mjs`: `connectorGeometry(page, id)` returns a connector's points, SVG path,
  arrowhead angles and label position for straight, elbow and curve routing. A self-loop leaves one
  side of its shape and re-enters the adjacent side round a corner, and repeated loops nest outside
  each other. Connectors without bends that join the same two points, such as arrows both ways
  between two shapes, are drawn 12 units apart in the order of their IDs, so none hides another.
  When one of them has a label, the spacing widens to the tallest label (its lines after wrapping at
  240 units) plus 14 units, so the labels at their middles clear each other, up to 120 units and only
  as far as keeps every end within the middle 80% of the side it joins.
  Endpoint handles should use the geometry's `start` and `end`, which include both adjustments.
  `hitTest`,
  `marqueeSelect`, `snapMove` and `snapResize` answer pointer queries; `outlineEntries(page)` and
  `describeEntry(entry)` produce the accessible outline. `findFreeSpot(page, [width, height], {near,
  avoid, clearance})` returns the nearest box around a page point, such as the view centre, that
  keeps `clearance` (20 units) from every shape, connector path and label, pen stroke and extra
  `avoid` box, searching outward ring by ring; `insertShapeEdit` uses it when given `near`.
- `diagram-find.mjs`: `diagramFindMatches(document, query, {pageId, scope, matchCase, limit})`
  returns capped matches in Outline order, wrapping from the current page. `outlineText(object)` in
  `diagram-routing.mjs` supplies the own fields shared with the Outline.
- `diagram-minimap.mjs`: `diagramMinimapGeometry(page)` caches simplified rectangles and connector
  lines; projection and pan helpers translate mini-map points and visible bounds into world coordinates.
- `diagram-render.mjs`: `renderObject(page, id, ctx)` and `renderPage(page, ctx)` (also
  `sceneElements(page, theme, {interactive})`) describe objects as `{tag,attrs,text?,children?}`
  records whose text is never parsed as markup, with light and dark themes, sketch rendering,
  arrowheads, label halos and text layout (`layoutText`, `setTextMeasurer`, `fontStack`).
  `forcedTheme` draws with CSS system colours for `(forced-colors: active)`; exports never use it.
  A connector label wraps to stay between its end shapes and moves off the path when it cannot.
  Labels then settle across the page in paint order, sliding along or stepping off their own path
  so that, wherever there is room, none covers another label, an end shape or another connector's
  line. At crossings they prefer their own line before moving off it; `connectorLabelBox(page, id)`
  returns where each one landed. A label with an authored `style.labelPosition` is placed first and
  never moved, and the other labels make room. The canvas passes previous label boxes while a page
  is edited so a clear side survives successive previews; the drawing itself stores no layout hints.
  Labelled connectors between the same nodes share lanes when their resolved ends are within 20
  units; a displaced halo more than 24 units from its own shaft gets a non-interactive leader.
  `sceneSvg(document, pageId)`, `allPagesSvg` and `scenePngPlan` serialize standalone SVG with no
  scripts or external references. `diagram-packs.mjs` provides the shape pack registry and geometry
  described in [Shape packs](packs.md).
- `diagram-geometry.mjs`: outlines, ports, anchors and endpoints of rotated shapes (`nodeOutline`,
  `nodePorts`, `nearestPort`, `endpointPosition`, `portPoint`, `facingPort`), bounds, hit testing,
  grid snapping, resize and rotation math (`resizeBox`, `rotateAngle`, `groupResize`), `fitView` and
  `readingOrder(page)`, which orders shapes by rows, then left to right. `objectBounds`, `pageBounds`
  and `placeNode` live in `diagram-routing.mjs` because bounds include routed connectors.
- `diagram-tidy.mjs`: `tidyDiagram(document, pageId, ids, {snap, gridSize})` and
  `cleanDiagramConnectors(document, pageId, ids, {facingPorts})` produce single-edit operations with
  `movedIds` or `cleanedIds`. Pure callers opt into snapping; the Studio passes the current View
  options. The renderer exports `connectorLaneSpacing` and `connectorBundleGap` for shared lane
  spacing. A no-op has no operations.

The shared webview build (`scripts/build-webview.js`) bundles the diagram modules into one
nonce-bearing classic script that publishes `window.LedgerBoardDiagram`, because the content
security policy admits no module URLs. `diagram-editor.js` defines
`window.LedgerBoardDiagramEditor.create({postMessage, standalone, showToast, confirm, onStateChange})`,
which returns `show`, `save`, `openFile`, `openProposalReview`, `request`, `confirmDiscard`,
`createNew`, `current`, `handleHostMessage`, `hasUnsavedWork`, `hasOpenGesture`, `updateSafety`
and `isOpen`. `openProposalReview(proposal,
{protectedIds})` opens the same local review as **Paste changes (JSON)…**. Its result tells the caller
whether it prepared a preview; it never applies or saves the proposal.

`diagram-mermaid.mjs` provides `parseMermaid(source)` → `{graph,diagnostics}`; diagnostics contain
`{line,message}` and `graph` is `null` on refusal. Pass a successful graph to
`previewMermaidImport(document,pageId,graph,mapping?,{layerId}?)` for a candidate `document`, transaction
`operations`, a `nodeIds` map and a before/after `changes` list. A mapping is a record of source
node IDs to existing node IDs. Apply the operations only to the same revision, after review.
`exportMermaid(document,pageId)` returns `{source,losses}` or throws for incompatible topology.

The webview and its host exchange these messages. Each request carries a `requestId`, and every
reply is a `diagramResult` with the same `requestId`:

| Message | Fields | Result |
|---|---|---|
| `diagramOpen` | None | `file: {fileId,name,source}`, or `cancelled` |
| `diagramSave` | `fileId`, `expectedSource`, `source` | `file`, or `code: "stale"` when the file no longer equals `expectedSource` |
| `diagramSaveAs` | `suggestedName`, `source`, optional open `fileId` | `file`, or `cancelled`; the chooser offers `.ledgerdraw` first and still accepts `.ledger.json` |
| `diagramExport` (VS Code) | `suggestedName`, `source`, `format: "json"` (a `.ledgerdraw` copy), `"svg"`, `"mermaid"` or `"png"`, optional open `fileId`; PNG uses bare base64 | `file: {name}`, or `cancelled` |
| `diagramList` | Optional `boardOnly` (web app) | `entries: [{fileId,name}]`, `truncated` |
| `diagramTree` | Optional `boardOnly` (web app) | `entries: [{path,type,name,fileId?,size?,modified?}]`, `truncated`, `rootAvailable`, `rootLabel` |
| `diagramRead` | `fileId` | `file` |
| `diagramWatch` (VS Code) | Optional `fileId` | Watches that one file and emits `diagramChanged {fileId}`; omit to stop watching |
| `diagramCreate` | `source`, optional tree `path` and `unique: true`, `boardOnly` (web app) | A new `file`, with its `path` when one was given; parent folders are created |
| `diagramNewFolder` | `path` | `{path}`; an existing folder is reused |
| `diagramRename` | `path`, new leaf `name` | `{path}`, plus `fileId` for a diagram, which stays valid |
| `diagramMove` | `path`, destination `folder` (`""` is the diagrams folder) | `{path}`, plus `fileId` for a diagram, which stays valid |
| `diagramDelete` | `path` | `{}`; VS Code moves the entry to the trash, the web app removes it permanently; a folder holding anything other than diagrams and folders is refused with `unmanaged` |
| `diagramTreeChanged` (VS Code, host to webview) | None | No reply; a diagram or folder appeared or disappeared under `diagrams/` |
| `diagramPackList` | Optional `boardOnly` (web app) | `entries: [{name,size?,error?}]`, `count`, `total`, `truncated`, `rootAvailable`; an optional `error` reports a folder cap |
| `diagramPackRead` | Leaf `name` ending in `.ledgerpack.json` | `file: {name,source}`; links, traversal and oversized files are refused |
| `diagramPackWrite` | Leaf `name`, `source` | `file: {name}`; validates before creating, never overwrites, and checks ID, file, count and total collisions |
| `diagramPackDelete` | Leaf `name` | `{}`; links are refused; VS Code moves to trash, the web app removes permanently |
| `diagramPackOpen` | None | `file: {name,source}`, or `cancelled`; the chooser explicitly authorizes a local file outside `diagrams/`; web fallback is a local file chooser |
| `diagramChooseFolder` (web app) | None | Authorizes the parent folder, or `cancelled` |
| `diagramModelPropose` (VS Code only) | `payload`, the exact approved user-message text | `source`, or a recoverable error; suppressed if cancelled |
| `diagramModelCancel` (VS Code only) | Same `requestId` as the model request | No reply |
| `showDiagrams` (host to webview) | Optional `file` | Reveals the view and opens the file |

A failed request replies with `ok: false`, a `code` of `stale`, `invalid`, `unsupported`,
`exists`, `permission`, `unmanaged` or `error`, and a `message`. `fileId` is an opaque handle owned by the host;
the webview sees only paths relative to the `diagrams/` folder, never a file-system path. Both hosts
decode files as strict UTF-8, keep a byte-order mark so the reader rejects it, read each write back,
and compare the file with `expectedSource` before saving. The web app replies `unsupported` when
the browser cannot open or save files, and the editor falls back to a file chooser or a download.
The [diagram folder host protocol](host-protocol.md) describes the folder tree messages, their
naming rules, limits and errors in full.

### Proposal API

The [sample operations](queue.ops.json) insert a queue without moving any existing object.
`makeProposal(document,page,ops)` emits `{version:1,base:"sha256:<64 lowercase hex digits>",page,ops}`.
The hash covers the UTF-8 **canonical** scene; equivalent whitespace does not make it stale.
`diagramDigest(document)` computes the same identity. These asynchronous APIs, and
`applyProposal(document,proposal)`, use local Web Crypto (a secure browser context or Node 22).

| Operation | Fields beyond `op` and `id` |
|---|---|
| `addNode` | `shape`, optional `text`, and exactly one of `box` or `between: [nodeA,nodeB]` |
| `connect` | `from`, `to`, optional `text`; a bare node ID abbreviates `[id,"center"]` |
| `removeEdge` | None; requires a line or arrow |
| `addObject`, `replaceObject` | `object` (complete v1 object record) |
| `removeObject` | None; requires an existing object |

Operations address only the named page. New objects go to the end of its order; replacement
retains position. `between` tries a midpoint and then fixed nearby positions for a 100×50 node
without changing another box; if none fits, supply a deliberate `box` instead. `applyProposal`
checks the exact canonical base, stages at most 499 operations and returns the same
`{document,inverse}` as a transaction. No stale, malformed or partially valid proposal can modify
the input. `makeProposal` and `applyProposal` both accept host-supplied `{protectedIds}` for the
selected page; protected records and any group or edge that refers to them cannot change.
Protection is not sourced from the proposal: pass the same trusted IDs at preview and apply.
Preview and save are separate host decisions; applying only returns a new in-memory scene.

`reviewProposal(document,proposal,{protectedIds})` validates the same base and constraints as
`applyProposal`, but returns `{document,pageId,operations,changes,orderChange}` for review. Each
object change contains `{id,before,after}`; a missing record is `null`. `orderChange` lists the
before and after order of retained objects when their relative order changes, or is `null`.

A proposal from the optional VS Code model goes through the same review. The host must apply the
operations as one transaction on the reviewed revision only.
