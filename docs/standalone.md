# Standalone browser file

[`media/index.html`](../media/index.html) is a complete offline application. Copy that one file
to an air-gapped computer and open it in a current Chrome or Edge browser. It includes its
styles, scripts and fonts, and makes no network request unless you choose a cloud place.

Use **Home**, **Board** and **Diagrams** in the shared top bar. **New board** starts a project;
it joins an open diagrams-only project or starts a fresh one when a board is already open.
The first ticket in an empty board also starts a project. **Continue** restores that tab's
project, or the last one used when you open a new tab.

In supported browsers, **Open a project** can select a dedicated folder. Direct folder access
requires permission for the directory and its subdirectories. It reads and writes the three
board files and `diagrams/`. **Forget this folder** removes only LedgerBoard's remembered
handle, never the files. Choose **Save to folder** to save a new draft; it never overwrites
existing board files.

Other browsers can import a complete board bundle or ZIP, or start a project in this browser.
An import makes a copy; LedgerBoard does not watch or modify the original. Choose **Download a
copy** to export a ZIP. A project in browser storage is kept under **Continue** after the tab
closes. If storage is refused, the bar says it will be gone when the tab closes; download a copy
before closing or reloading in that case.

Useful addresses inside the standalone file:

| Address | Opens |
| --- | --- |
| `#board` | Board |
| `#diagrams` | Diagram gallery |
| `#example` | The editable sample board |
| `#flow` | The sample's linked diagram |
| `#example/analytics` | Sample analytics |
| `#together` | The linked board and diagram example |
| `#about` | The landing page |

The hosted site uses [`https://ledgerboard.app/`](https://ledgerboard.app/) and also offers
`/diagram/` for the Studio and `/about/` for the landing page. See
[browser support](browser-support.md) and [web privacy](web-privacy.md).
