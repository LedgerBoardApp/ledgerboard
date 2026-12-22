(function defineDiagramGithubPanel(root) {
  'use strict';

  function create(editor, { board } = {}) {
    const get = (name) => document.getElementById(`diagramGithub${name}`);
    const panel = get('Versions');
    const status = get('Status');
    const connect = get('Connect');
    const install = get('Install');
    const disconnect = get('Disconnect');
    const selection = get('Selection');
    const repository = get('Repository');
    const branch = get('Branch');
    const breadcrumbs = get('Breadcrumbs');
    const entries = get('Entries');
    const saveControls = get('SaveControls');
    const name = get('Name');
    const save = get('Save');
    const useFolder = get('UseFolder');
    let connected = false;
    let revokePending = false;
    let busy = false;
    let repositories = [];
    let path = '';
    let dedicated = null;
    let opened = false;
    let available = false;
    let boardAction = null;
    let openedBoard = false;

    function update() {
      connect.hidden = connected || revokePending;
      connect.disabled = busy;
      disconnect.hidden = !connected && !revokePending;
      disconnect.disabled = busy;
      disconnect.textContent = revokePending ? 'Retry GitHub disconnection' : 'Disconnect GitHub';
      selection.hidden = !connected;
      repository.disabled = branch.disabled = busy || !connected;
      saveControls.hidden = !connected || !repository.value || !editor.isOpen() || Boolean(boardAction);
      save.disabled = busy || !repository.value || !branch.value || !name.value.trim() || !editor.isOpen();
      useFolder.hidden = !boardAction || !connected || !repository.value || !branch.value;
      useFolder.disabled = busy || !repository.value || !branch.value;
      useFolder.textContent = boardAction === 'save' ? 'Save board to this folder' : 'Open board from this folder';
      entries.inert = breadcrumbs.inert = busy;
    }

    async function request(action, data) {
      const result = await editor.request(`diagramGithub${action}`, data);
      if (typeof result.connected === 'boolean') {
        connected = result.connected;
        revokePending = result.revokePending === true;
      }
      if (!result.ok) status.textContent = result.message || 'The GitHub operation did not complete.';
      return result;
    }

    async function run(task, focus) {
      if (busy) return;
      busy = true;
      const previous = document.activeElement;
      update();
      try { return await task(); }
      finally {
        busy = false;
        update();
        if (focus && (document.activeElement === document.body || document.activeElement === previous)) focus.focus();
      }
    }

    function defaultName() {
      const state = editor.store?.getState?.();
      const current = state?.file?.name;
      if (typeof current === 'string' && /\.(?:ledgerdraw|ledger\.json)$/i.test(current)) return current;
      const title = state?.document?.title || 'Untitled diagram';
      const helper = root.LedgerBoardDiagram?.diagramFileName;
      return typeof helper === 'function' ? helper(title) : 'diagram.ledgerdraw';
    }

    function folderButton(label, value, current = false) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'diagram-outline-item';
      button.textContent = label;
      button.setAttribute('aria-label', label);
      if (current) button.setAttribute('aria-current', 'location');
      else button.addEventListener('click', () => void run(async () => {
        if (await browse(value)) breadcrumbs.querySelector('[aria-current="location"]')?.focus();
      }, button));
      return button;
    }

    function showEntries(value) {
      const parts = path ? path.split('/') : [];
      const crumbs = [folderButton('Repository root', '', !parts.length)];
      for (const [index, part] of parts.entries()) {
        crumbs.push(folderButton(part, parts.slice(0, index + 1).join('/'), index === parts.length - 1));
      }
      breadcrumbs.replaceChildren(...crumbs);
      const rows = value.map((entry) => {
        const row = document.createElement('li');
        if (entry.type === 'dir') {
          const button = folderButton(entry.name, entry.path);
          button.setAttribute('aria-label', `Open folder ${entry.name}`);
          row.append(button);
        } else {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'diagram-outline-item';
          button.textContent = entry.name;
          button.setAttribute('aria-label', `Open file ${entry.name}`);
          button.addEventListener('click', () => void run(async () => {
            const { sequence } = editor.current();
            const result = await request('Read', { repository: repository.value, path: entry.path, branch: branch.value });
            if (!result.ok) return;
            if (editor.openVersion(result.file, sequence)) {
              status.textContent = `Opened ${entry.name} as a local copy.`;
              if (dedicated) { opened = true; dedicated.close(); }
            } else status.textContent = 'The current diagram stayed open. Choose the GitHub file again to retry.';
          }, button));
          row.append(button);
        }
        return row;
      });
      if (!rows.length) {
        const row = document.createElement('li');
        row.className = 'diagram-panel-note';
        row.textContent = 'No diagram files or folders here.';
        rows.push(row);
      }
      entries.replaceChildren(...rows);
    }

    async function browse(value = '') {
      if (!repository.value) return false;
      const result = await request('Contents', { repository: repository.value, path: value, branch: branch.value });
      if (!result.ok) return false;
      path = value;
      showEntries(result.entries);
      return true;
    }

    async function loadRepositories() {
      const result = await request('Repositories');
      if (!result.ok) return;
      repositories = result.repositories;
      repository.replaceChildren(new Option('Choose a repository…', ''), ...repositories.map((repo) => new Option(repo.fullName, repo.fullName)));
      if (!repositories.length) status.textContent = 'No repositories are available. Install the GitHub App and select repositories, then reconnect.';
      update();
    }

    async function chooseRepository() {
      path = '';
      branch.replaceChildren(new Option('Choose a branch…', ''));
      entries.replaceChildren();
      breadcrumbs.replaceChildren();
      if (!repository.value) return;
      const selected = repositories.find((item) => item.fullName === repository.value);
      const result = await request('Branches', { repository: repository.value });
      if (!result.ok) return;
      const branches = [...result.branches];
      if (selected?.defaultBranch && !branches.includes(selected.defaultBranch)) branches.unshift(selected.defaultBranch);
      branch.replaceChildren(...branches.map((value) => new Option(value, value)));
      if (selected && branches.includes(selected.defaultBranch)) branch.value = selected.defaultBranch;
      if (!branch.value && branches.length) branch.value = branches[0];
      await browse();
    }

    connect.addEventListener('click', () => void run(async () => {
      status.textContent = 'Connecting to GitHub…';
      const result = await request('Connect');
      if (!result.ok) return;
      status.textContent = `Connected as ${result.login}.`;
      await loadRepositories();
    }, connect));
    disconnect.addEventListener('click', () => void run(async () => {
      const result = await request('Disconnect');
      if (!result.ok) return;
      repository.replaceChildren(new Option('Choose a repository…', ''));
      branch.replaceChildren(new Option('Choose a branch…', ''));
      entries.replaceChildren();
      breadcrumbs.replaceChildren();
      path = '';
      status.textContent = 'Disconnected from GitHub. Repository files were kept.';
    }, connect));
    repository.addEventListener('change', () => void run(chooseRepository, repository));
    branch.addEventListener('change', () => void run(() => browse(path), branch));
    name.addEventListener('input', update);

    async function saveDiagram(expectedSha) {
      const source = editor.versionSnapshot();
      if (!source) { status.textContent = 'Finish editing the diagram before saving to GitHub.'; return; }
      const result = await request('Save', { repository: repository.value, path, branch: branch.value, name: name.value.trim(), source, expectedSha });
      if (result.code === 'exists') {
        const dialog = root.LedgerBoardStudio?.ui?.dialog;
        const replace = dialog?.confirm ? await dialog.confirm({
          title: 'Replace the GitHub file?', message: 'A file with this name already exists. Replace it with the open diagram? GitHub keeps the previous version in commit history.',
          confirmLabel: 'Replace file', cancelLabel: 'Keep existing file', danger: true,
        }) : root.confirm('Replace the existing GitHub file?');
        if (!replace) { status.textContent = 'The existing GitHub file was not replaced.'; return; }
        const retry = await request('Save', { repository: repository.value, path, branch: branch.value, name: name.value.trim(), source, expectedSha: result.sha });
        if (!retry.ok) return;
        status.textContent = `Saved ${retry.name} to GitHub.`;
        await browse(path);
        return;
      }
      if (!result.ok) return;
      status.textContent = `Saved ${result.name} to GitHub.`;
      await browse(path);
    }
    save.addEventListener('click', () => void run(() => saveDiagram(), save));

    async function boardOperation(expected) {
      if (!board) return;
      if (boardAction === 'open') {
        const result = await request('BoardRead', { repository: repository.value, path, branch: branch.value });
        if (!result.ok) return;
        let openedBundle = false;
        try { openedBundle = await board.open(result.bundle, 'GitHub'); }
        catch { status.textContent = 'The GitHub board is not a valid LedgerBoard bundle. The current board stayed open.'; return; }
        if (openedBundle) {
          status.textContent = 'Opened the GitHub board as a local copy.';
          if (dedicated) { openedBoard = true; dedicated.close(); }
        } else status.textContent = 'The current board stayed open.';
        return;
      }
      let bundle;
      try { bundle = board.bundle(); }
      catch { status.textContent = 'The current board is not valid. Fix it before saving to GitHub.'; return; }
      if (!bundle) { status.textContent = 'Open a board before saving it to GitHub.'; return; }
      const result = await request('BoardSave', { repository: repository.value, path, branch: branch.value, bundle, expected });
      if (result.code === 'exists') {
        const replace = root.confirm('Replace the existing board files in this GitHub folder?');
        if (!replace) { status.textContent = 'The existing GitHub board was not replaced.'; return; }
        const retry = await request('BoardSave', { repository: repository.value, path, branch: branch.value, bundle, expected: result.revisions });
        if (!retry.ok) return;
        status.textContent = 'Saved board to GitHub.';
        return;
      }
      if (result.ok) status.textContent = 'Saved board to GitHub.';
    }
    useFolder.addEventListener('click', () => void run(() => boardOperation(), useFolder));

    function open(action, returnTo) {
      if (!['open', 'save', 'board-open', 'board-save'].includes(action)) return false;
      if (action.startsWith('board-') && !board) return false;
      boardAction = action.startsWith('board-') ? action.slice(6) : null;
      if (!panel.closest('dialog[open]')) {
        const dialog = root.LedgerBoardStudio?.ui?.dialog;
        if (!dialog?.modal) return false;
        const host = panel.parentElement;
        const body = document.createElement('div');
        body.className = 'studio-versions';
        panel.hidden = false;
        panel.open = true;
        body.append(panel);
        const closed = dialog.modal({
          title: boardAction ? `${boardAction === 'save' ? 'Save board to' : 'Open board from'} GitHub`
            : action === 'save' ? 'Save to GitHub' : 'Open from GitHub',
          description: boardAction ? 'Choose a repository, branch and folder for the three board Markdown files. Local board files remain unchanged.'
            : action === 'save' ? 'Choose a repository, branch and folder for this diagram. Board files are never sent.'
              : 'Choose a repository, branch and folder to open a diagram as a local copy. Board files are never sent.',
          body, actions: [{ label: 'Done', value: 'done', primary: true, submit: true }],
          className: 'studio-versions-dialog', initialFocus: connected ? repository : connect,
        });
        dedicated = panel.closest('dialog[open]');
        void closed.then(() => {
          host?.append(panel);
          dedicated = null;
          const active = document.activeElement;
          if (openedBoard) document.getElementById('boardTitle')?.focus({ preventScroll: true });
          else if (opened) document.getElementById('studioCanvas')?.focus({ preventScroll: true });
          else if ((!active || active === document.body) && returnTo?.isConnected) returnTo.focus({ preventScroll: true });
          opened = false;
          openedBoard = false;
          boardAction = null;
          update();
        });
      }
      if (action === 'save' && !name.value) name.value = defaultName();
      update();
      return true;
    }

    return Object.freeze({
      async start() {
        available = (await request('Status')).available === true;
        panel.hidden = !available;
      },
      available: () => available,
      open,
      update,
    });
  }

  root.LedgerBoardDiagramGithubPanel = Object.freeze({ create });
})(window);
