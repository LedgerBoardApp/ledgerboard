# OneDrive projects

In the web app, a project is one folder. It holds the board, its history and settings, diagrams,
shape packs and ticket links. Choose **Where it is saved** in the project menu, or
**Choose where to save** on a new project, then select **OneDrive**. The default is
`Apps/LedgerBoard/<project name>`; **Somewhere else in my OneDrive** uses a separate consent and
lets you choose a folder in your drive. The folder keeps the name it was created with even if
you rename the project later.

New projects have a working copy in this browser's IndexedDB. It is available under **Continue**
after a tab closes. If the browser cannot keep it, the bar says it will be gone when the tab
closes. Safari may remove browser storage if you do not return for a week; choosing a place keeps
the project outside that limit. An installed app does not show Safari's warning.

## Opening and moving

**Open a project** is available from the start page, the project menu and the empty board. It
lists projects on this device first, then projects in OneDrive after sign-in. A folder with
`BOARD.md` is a board project; a folder with diagrams but no board is a diagram project. The
folder list reads names and never creates anything while browsing. Opening a project already on
this device reuses that copy; opening it on another computer downloads a working copy. It reads
up to six files at once and shows progress. Closing the dialog cancels opening without leaving
a partial project.

Moving copies the complete project and switches only when the copy has arrived. The old copy
stays where it was. **Remove from this device** removes only the local working copy; it does not
delete OneDrive files. It asks first when something has not been saved to a place.
**Sign out of OneDrive** leaves the project in place.

Older releases saved a board as three files directly in `Apps/LedgerBoard` and saved separate
diagram versions there. The project list still shows the old board by its title and groups the
latest versions of the old diagrams as **Diagrams saved earlier**. If two computers saved
different versions from the same original, both are kept. Opening either makes a project
folder and copies the files; it never changes the originals. Opening it again reuses that
folder, including from another computer.

OneDrive Files On-Demand can also synchronize an ordinary folder on a computer. Opening that
folder directly uses the browser-folder or VS Code adapter; OneDrive controls downloads and
conflicts outside LedgerBoard.

## Changes and conflicts

The app checks when a project opens and when its window gets focus again, at most once every
ten seconds; there is no polling timer. It reads only changed files. The board uses the last
saved contents as the common ancestor for a three-way merge. Changes to different fields merge
without a question; if two new tickets get the same number, both are kept and the local one
gets the next free number. Moving a ticket within its column never asks: the local position
wins. The history takes the other copy's rows in order, then adds local rows missing there.

When the same field has two different values, or a ticket was deleted in one place and changed
in the other, one dialog asks which to use. It covers the ticket title, details, person,
priority, label, column and renamed columns or labels. The other side is **on another
computer** for a OneDrive project, or **in the file** for a folder on this computer and VS
Code. **Keep both texts** puts your details first, followed by the other text. Several choices
appear one after another; **Use mine for all three** and **Use the others for all three**
answer them together.

Closing the dialog leaves the choice for **Later**. The bar says **Changed in both places**
with a **Choose** button. Your version stays visible, including after reopening the tab.
Unrelated edits and incoming changes continue to save; only the unanswered value waits. The
other value stays in OneDrive or the file until you choose. If the values become identical,
the question goes away. A diagram changed in both places asks in the same dialog; **Keep both**
preserves the other version beside the current one. Deletions are applied to an unchanged
working copy with Undo; changed local files stay here. If the project folder disappears, the
local copy remains and the bar offers to choose a place again.

If a file cannot be read, the dialog names it, says what is wrong and keeps the version here.
Use **Save mine again** to replace it or **Look again** after fixing it. **Details** exposes
the technical message and the Markdown comparison for anyone keeping the board in Git.

When offline, changes stay on this device and save when the connection returns. A 401 renews
the sign-in once and repeats the request once; only a second 401 asks you to sign in again.
The app reports conflicts, full storage, throttling and failed saves without discarding work.
If the answer to a save is lost, only matching ticket fields are treated as received; other
offline edits still merge or ask. A refused upload does not leave a stale question after you
return to the saved version.
Microsoft Graph does not offer a three-file transaction. The working copy saves the board
files together in IndexedDB, sends them in order, and checks them together before accepting
an outside change.

## Microsoft access and data

The public browser uses the LedgerBoard Microsoft SPA registration. It requests
`Files.ReadWrite.AppFolder` by default, and `Files.ReadWrite` only when you choose a folder
elsewhere in your drive. It does not request `Files.ReadWrite.All`, profile, email or directory
access. No client secret is used. The public client ID is not a credential.

The browser contacts only these Microsoft addresses for project storage:

| Address | Use |
| --- | --- |
| `https://login.microsoftonline.com` | Sign-in, consent and token renewal |
| `https://graph.microsoft.com` | Project folder names, file revisions and content |
| `https://my.microsoftpersonalcontent.com` | Personal OneDrive file content when Microsoft redirects there |

Business OneDrive may instead return a short-lived HTTPS download address under the account's
SharePoint host; the request sends no bearer token to that address. The static application
permits the exact reviewed origins above and the reviewed SharePoint download hosts.

Access and refresh tokens stay in current-tab JavaScript memory only. They are not in IndexedDB,
localStorage, the service worker, Markdown, or downloads. The working copy keeps the project
folder ID and file revisions so a renamed folder can still be found and concurrent changes
can be detected. It does not store an account name or a per-file provider ID.

To remove OneDrive access, choose **Sign out of OneDrive** and, if desired, revoke the
registration in Microsoft account permissions. Removing a project from this device does not
delete its OneDrive folder. To delete that folder, use OneDrive itself.

## Registration and references

The public Pages build enables whole-project OneDrive storage. VS Code keeps separate diagram
versions; it does not change board Markdown through those versions.
Register the exact HTTPS origin and pathname as a Single-page application redirect URI,
including `https://ledgerboard.app/` and `https://ledgerboard.app/diagram/`. The authorization
code flow uses PKCE, a random state and a public client; it does not use a client secret.
The authority is fixed at `https://login.microsoftonline.com`. A different authority, broad
Graph permission, or a backend token mediator requires a separate review.

- [Using an app folder in OneDrive and SharePoint](https://learn.microsoft.com/en-us/onedrive/developer/rest-api/concepts/special-folders-appfolder?view=odsp-graph-online)
- [Microsoft identity authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
- [MSAL Browser sign-in and token guidance](https://learn.microsoft.com/en-us/entra/msal/javascript/browser/login-user)
