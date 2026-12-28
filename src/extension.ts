import * as vscode from 'vscode';
import { discoverBoardRepositories } from './boardDiscovery';
import { BoardPanel } from './boardPanel';
import {
  BoardRepository,
  REPAIR_BACKUP_FILE,
  type BoardBundle,
  type BoardRepairPreview,
  type BundleFileName,
} from './boardRepository';
import { boardModel } from './model';
import { startupProfile } from './startupProfile';

let recentRepository: BoardRepository | undefined;

export function activate(context: vscode.ExtensionContext): void {
  startupProfile.activate(context);
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  status.name = 'LedgerBoard';
  status.text = '$(project) LedgerBoard';
  status.tooltip = 'Open your board';
  status.command = 'ledgerBoard.openBoard';
  status.show();

  context.subscriptions.push(
    status,
    vscode.commands.registerCommand('ledgerBoard.initializeBoard', (uri?: vscode.Uri) => initializeBoard(context, uri)),
    vscode.commands.registerCommand('ledgerBoard.openBoard', () => openBoard(context)),
    vscode.commands.registerCommand('ledgerBoard.addOutcome', () => addTicket(context)),
    vscode.commands.registerCommand('ledgerBoard.validateBoard', () => validateBoard(context)),
    vscode.commands.registerCommand('ledgerBoard.normalizeBoard', () => normalizeBoard(context)),
    vscode.commands.registerCommand('ledgerBoard.repairBoard', () => repairBoard(context)),
    vscode.commands.registerCommand('ledgerBoard.restoreRepairBackup', () => restoreRepairBackup()),
    vscode.commands.registerCommand('ledgerBoard.openStandard', () => openStandard(context)),
    vscode.commands.registerCommand('ledgerBoard.openDiagrams', (uri?: vscode.Uri) => openDiagrams(context, uri)),
  );
  startupProfile.mark('activation-ready');
}

async function initializeBoard(context: vscode.ExtensionContext, uri?: vscode.Uri): Promise<void> {
  try {
    const root = await chooseTargetFolder(uri);
    if (!root) {return;}

    const repository = new BoardRepository(root);
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: `Creating a board in ${repository.name}…` },
      () => repository.initialize(),
    );
    const detail = result.created.length > 0
      ? `Added ${joinWords(result.created)}.${result.preserved.length ? ` Kept ${joinWords(result.preserved)} as ${result.preserved.length === 1 ? 'it was' : 'they were'}.` : ''}`
      : '';
    void vscode.window.showInformationMessage(detail
      ? `Your board is ready in ${repository.name}. ${detail}`
      : `There is already a board in ${repository.name}. Nothing was changed.`);
    recentRepository = repository;
    BoardPanel.show(context, repository);
  } catch (error) {
    void vscode.window.showErrorMessage(`The board could not be created: ${errorMessage(error)}`);
  }
}

async function openBoard(context: vscode.ExtensionContext): Promise<void> {
  startupProfile.begin('open-board');
  try {
    const repository = await chooseExistingBoard(context);
    if (!repository) {return;}
    recentRepository = repository;
    BoardPanel.show(context, repository);
  } catch (error) {
    void vscode.window.showErrorMessage(`The board could not be opened: ${errorMessage(error)}`);
  }
}

async function openDiagrams(context: vscode.ExtensionContext, uri?: vscode.Uri): Promise<{ name: string } | undefined> {
  try {
    const file = await BoardPanel.showDiagrams(context, uri instanceof vscode.Uri ? uri : undefined);
    return file ? { name: file.name } : undefined;
  } catch (error) {
    void vscode.window.showErrorMessage(`LedgerBoard could not open the diagram: ${errorMessage(error)}`);
    return undefined;
  }
}

async function addTicket(context: vscode.ExtensionContext): Promise<void> {
  startupProfile.begin('add-ticket');
  try {
    const repository = await recentOrChooseExistingBoard(context);
    if (!repository) {return;}
    BoardPanel.show(context, repository).openNewCard();
  } catch (error) {
    void vscode.window.showErrorMessage(`LedgerBoard could not add a ticket: ${errorMessage(error)}`);
  }
}

async function validateBoard(context: vscode.ExtensionContext): Promise<void> {
  const repository = await recentOrChooseBoardForMaintenance();
  if (!repository) {return;}

  let sources: BoardBundle | undefined;
  try {
    sources = await repository.read();
    const validation = repository.validate(sources);
    const warningDetail = validation.warnings.length > 0
      ? ` ${validation.warnings.length} ${validation.warnings.length === 1 ? 'note' : 'notes'} about compatibility.`
      : '';
    const summary = `The board files are fine: ${validation.cardCount} ticket${validation.cardCount === 1 ? '' : 's'}, ${validation.config.entities.length} label${validation.config.entities.length === 1 ? '' : 's'}, ${validation.config.people.length} ${validation.config.people.length === 1 ? 'person' : 'people'}, ${validation.historyEvents.length} ${validation.historyEvents.length === 1 ? 'entry' : 'entries'} in the history.${warningDetail}`;
    if (validation.requiresMigration) {
      const action = await vscode.window.showWarningMessage(
        `${summary} The settings file is from an older version and can be updated. Nothing was changed yet.`,
        'See the update',
        'Not now',
      );
      if (action === 'See the update') {
        await repairRepository(context, repository);
      }
      return;
    }
    await vscode.window.showInformationMessage(
      summary,
    );
  } catch (error) {
    const problem = boardProblem(error, sources);
    const actions = [...repairActions(problem, sources), `Open ${problem.file}`];
    const action = await vscode.window.showErrorMessage(
      `Something in the board files is not right. ${problem.message}`,
      ...actions,
    );
    if (action === 'See the repair' || action === 'Show all problems') {
      await repairRepository(context, repository);
    } else if (action === `Open ${problem.file}`) {
      await openBundleMarkdown(repository, problem.file, problem.line);
    }
  }
}

async function normalizeBoard(context: vscode.ExtensionContext): Promise<void> {
  const repository = await recentOrChooseBoardForMaintenance();
  if (!repository) {return;}
  await normalizeRepository(context, repository);
}

async function repairBoard(context: vscode.ExtensionContext): Promise<void> {
  const repository = await recentOrChooseBoardForMaintenance();
  if (!repository) {return;}
  await repairRepository(context, repository);
}

async function repairRepository(context: vscode.ExtensionContext, repository: BoardRepository): Promise<void> {
  let sources: BoardBundle | undefined;
  try {
    const preview = await repository.previewRepair();
    sources = preview.base;
    if (preview.repairs.length === 0 && preview.remainingIssues.length === 0) {
      await vscode.window.showInformationMessage('The board files are fine. There is nothing to repair.');
      return;
    }

    if (!preview.canApply) {
      const first = preview.remainingIssues[0] ?? preview.repairs[0];
      const problem = first ? boardProblem({ message: first.diagnosis, fileName: first.fileName, line: first.line, code: first.code }, sources) : undefined;
      if (problem && !problem.canRepair) {
        const action = await vscode.window.showErrorMessage(`There is nothing to repair. ${problem.message}`, `Open ${problem.file}`);
        if (action === `Open ${problem.file}`) {
          await openBundleMarkdown(repository, problem.file, problem.line);
        }
        return;
      }
      const heading = preview.remainingIssues.length > 1 ? 'LedgerBoard cannot repair this without guessing. These places need you:'
        : `This cannot be repaired by itself. ${problem?.message || 'Correct the board files by hand, then try again.'}`;
      const action = await vscode.window.showErrorMessage(
        heading,
        { modal: true, detail: describeRepairSteps(preview.remainingIssues, sources) },
        `Open ${problem?.file || first?.fileName || 'BOARD.md'}`,
      );
      if (action === `Open ${problem?.file || first?.fileName || 'BOARD.md'}` && first) {
        await openBundleMarkdown(repository, problem?.file || first.fileName, problem?.line || first.line);
      }
      return;
    }

    const confirmation = await vscode.window.showWarningMessage(
      `Repair this board? ${preview.repairs.length} safe ${preview.repairs.length === 1 ? 'change will' : 'changes will'} be made. The files as they are now are kept in ${REPAIR_BACKUP_FILE}.`,
      { modal: true, detail: describeRepairSteps(preview.repairs, sources, true) },
      'Repair',
    );
    if (confirmation !== 'Repair') {return;}

    const result = await repository.applyRepair(preview);
    const action = await vscode.window.showInformationMessage(
      `Repaired: ${joinWords(result.changedFiles)}. The files as they were are kept in ${result.backupFile}.`,
      'Open the board',
      'Undo the repair',
    );
    if (action === 'Open the board') {
      BoardPanel.show(context, repository);
    } else if (action === 'Undo the repair') {
      await restoreRepositoryBackup(repository);
    }
  } catch (error) {
    const problem = boardProblem(error, sources);
    const action = await vscode.window.showErrorMessage(
      `The repair did not work. ${problem.message}`,
      `Open ${problem.file}`,
    );
    if (action === `Open ${problem.file}`) {await openBundleMarkdown(repository, problem.file, problem.line);}
  }
}

async function restoreRepairBackup(): Promise<void> {
  const repository = await recentOrChooseBoardForMaintenance();
  if (!repository) {return;}

  try {
    if (!await repository.hasRepairBackup()) {
      await vscode.window.showInformationMessage('There is nothing to undo. This board was never repaired.');
      return;
    }
  } catch (error) {
    await vscode.window.showErrorMessage(`The board could not be brought back. ${errorMessage(error)}`);
    return;
  }
  const confirmation = await vscode.window.showWarningMessage(
    `Go back to the board as it was before the last repair? What was changed since then is replaced.`,
    { modal: true },
    'Go back',
  );
  if (confirmation !== 'Go back') {return;}
  await restoreRepositoryBackup(repository);
}

async function restoreRepositoryBackup(repository: BoardRepository): Promise<void> {
  try {
    await repository.restoreLatestRepairBackup();
    await BoardPanel.refreshAfterMaintenance();
    await vscode.window.showInformationMessage(
      'The board is back to how it was before the last repair.',
    );
  } catch (error) {
    await vscode.window.showErrorMessage(`The board could not be brought back. ${errorMessage(error)}`);
  }
}

async function normalizeRepository(context: vscode.ExtensionContext, repository: BoardRepository): Promise<void> {
  try {
    const bundle = await repository.read();
    const analysis = boardModel.analyzeBoardSource(bundle.boardSource);
    if (analysis.errors.length === 0) {
      await vscode.window.showInformationMessage('BOARD.md is already tidy.');
      return;
    }
    if (!analysis.canNormalize) {
      const first = analysis.errors[0];
      const problem = boardProblem({ ...first, message: first.message, fileName: 'BOARD.md' }, bundle);
      const action = await vscode.window.showErrorMessage(
        `BOARD.md cannot be tidied by itself. ${problem.message}`,
        `Open ${problem.file}`,
      );
      if (action === `Open ${problem.file}`) {await openBundleMarkdown(repository, problem.file, problem.line);}
      return;
    }

    const changes = [...new Set(analysis.errors.map((item) => item.message))];
    const confirmation = await vscode.window.showWarningMessage(
      `Tidy BOARD.md? ${changes.length} small formatting ${changes.length === 1 ? 'mistake is' : 'mistakes are'} corrected. Tickets and history stay as they are.`,
      { modal: true, detail: changes.slice(0, 5).map((message) => boardProblem({ message, fileName: 'BOARD.md' }, bundle).message).join('\n') },
      'Tidy',
    );
    if (confirmation !== 'Tidy') {return;}

    const result = await repository.normalizeBoard(bundle.boardSource);
    if (result.changed) {
      await vscode.window.showInformationMessage('BOARD.md is tidy now. Tickets and history are unchanged.');
      BoardPanel.show(context, repository);
    }
  } catch (error) {
    const problem = boardProblem(error);
    const action = await vscode.window.showErrorMessage(
      `BOARD.md could not be tidied. ${problem.message}`,
      `Open ${problem.file}`,
    );
    if (action === `Open ${problem.file}`) {await openBundleMarkdown(repository, problem.file, problem.line);}
  }
}

async function openStandard(context: vscode.ExtensionContext): Promise<void> {
  const uri = vscode.Uri.joinPath(context.extensionUri, 'BOARD-STANDARDS.md');
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false });
}

async function chooseExistingBoard(context: vscode.ExtensionContext): Promise<BoardRepository | undefined> {
  const discovery = await discoverWithProgress('Looking for boards…');
  const repositories = discovery.valid.map((candidate) => candidate.repository);

  if (repositories.length === 1) {return rememberRepository(repositories[0]);}
  if (repositories.length > 1) {
    const selected = await vscode.window.showQuickPick(
      repositories.map((repository) => ({
        label: repository.name,
        description: vscode.workspace.asRelativePath(repository.root, false),
        repository,
      })),
      { title: 'LedgerBoard', placeHolder: 'Which board do you want to open?' },
    );
    return selected?.repository ? rememberRepository(selected.repository) : undefined;
  }

  if (discovery.invalid.length > 0) {
    const invalid = discovery.invalid[0];
    const problem = boardProblem(invalid.failure, invalid.sources);
    const actions = [...repairActions(problem, invalid.sources), `Open ${problem.file}`, 'Choose another folder'];
    const action = await vscode.window.showErrorMessage(
      `There is a board in ${invalid.repository.name}, but it cannot be opened. ${problem.message}`,
      ...actions,
    );
    if (action === 'See the repair' || action === 'Show all problems') {
      recentRepository = invalid.repository;
      await repairRepository(context, invalid.repository);
      return undefined;
    }
    if (action === `Open ${problem.file}`) {
      await openBundleMarkdown(invalid.repository, problem.file, problem.line);
      return undefined;
    }
    if (action === 'Choose another folder') {
      return chooseBoardFolder();
    }
    return undefined;
  }

  const action = await vscode.window.showInformationMessage(
    'There is no board in this workspace yet.',
    'Create one',
    'Choose a folder',
  );
  if (action === 'Create one') {
    await vscode.commands.executeCommand('ledgerBoard.initializeBoard');
    return undefined;
  }
  if (action === 'Choose a folder') {
    return chooseBoardFolder();
  }
  return undefined;
}

async function chooseBoardForMaintenance(): Promise<BoardRepository | undefined> {
  const discovery = await discoverWithProgress('Looking for boards…');
  const candidates = [
    ...discovery.valid.map((item) => ({ repository: item.repository, issue: '' })),
    ...discovery.invalid.map((item) => ({ repository: item.repository, issue: boardProblem(item.failure, item.sources).message })),
  ];
  if (candidates.length === 1) {return rememberRepository(candidates[0].repository);}
  if (candidates.length > 1) {
    const selected = await vscode.window.showQuickPick(
      candidates.map((candidate) => ({
        label: candidate.repository.name,
        description: vscode.workspace.asRelativePath(candidate.repository.root, false),
        detail: candidate.issue || 'No problems found',
        repository: candidate.repository,
      })),
      { title: 'LedgerBoard', placeHolder: 'Which board?' },
    );
    return selected?.repository ? rememberRepository(selected.repository) : undefined;
  }
  return chooseBoardFolder(false);
}

async function recentOrChooseExistingBoard(context: vscode.ExtensionContext): Promise<BoardRepository | undefined> {
  if (recentRepository && await recentRepository.exists()) {return recentRepository;}
  return chooseExistingBoard(context);
}

async function recentOrChooseBoardForMaintenance(): Promise<BoardRepository | undefined> {
  if (recentRepository && await recentRepository.exists()) {return recentRepository;}
  return chooseBoardForMaintenance();
}

function rememberRepository(repository: BoardRepository): BoardRepository {
  recentRepository = repository;
  return repository;
}

function discoverWithProgress(title: string): Thenable<Awaited<ReturnType<typeof discoverBoardRepositories>>> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title },
    () => discoverBoardRepositories(),
  );
}

async function chooseBoardFolder(validate = true): Promise<BoardRepository | undefined> {
  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    title: 'Choose a folder with a board',
    openLabel: 'Open board',
  });
  if (!selected?.[0]) {return undefined;}

  const repository = new BoardRepository(selected[0]);
  if (!await repository.exists()) {
    void vscode.window.showWarningMessage('There is no board in that folder. It needs BOARD.md, KANBAN-CONFIG.md and KANBAN-HISTORY.md.');
    return undefined;
  }
  if (validate) {repository.validate(await repository.read());}
  return rememberRepository(repository);
}

async function openBundleMarkdown(
  repository: BoardRepository,
  fileName: BundleFileName,
  line?: number | null,
): Promise<void> {
  const document = await vscode.workspace.openTextDocument(repository.uri(fileName));
  const editor = await vscode.window.showTextDocument(document, { preview: false });
  if (line && line > 0) {
    const position = new vscode.Position(Math.min(line - 1, document.lineCount - 1), 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
}

export function repairActions(problem: { canRepair: boolean }, sources?: BoardBundle): string[] {
  if (!problem.canRepair || !sources) {
    return [];
  }
  const preview = boardModel.planBundleRepair(sources.boardSource, sources.configSource, sources.historySource);
  return preview.canApply ? ['See the repair'] : preview.remainingIssues.length > 1 ? ['Show all problems'] : [];
}

export function describeRepairSteps(repairs: readonly BoardRepairPreview['repairs'][number][], sources?: BoardBundle, safe = false): string {
  return repairs
    .map((repair) => {
      const problem = boardProblem({ message: repair.diagnosis, fileName: repair.fileName, line: repair.line, code: repair.code }, sources);
      const entry = boardModel.repairStepAction(repair.code, problem.ticket);
      const copy = entry.copy || problem.copy;
      const action = safe || repair.code === 'duplicate-card' ? entry.action : undefined;
      return `${problem.file}${problem.line ? `, line ${problem.line}` : ''}: ${lowerFirst(copy)}${action ? ` ${action}` : ''}`;
    })
    .join('\n');
}

async function chooseTargetFolder(uri?: vscode.Uri): Promise<vscode.Uri | undefined> {
  if (uri) {
    const stat = await vscode.workspace.fs.stat(uri);
    return stat.type === vscode.FileType.Directory ? uri : vscode.Uri.joinPath(uri, '..');
  }

  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 1) {return folders[0].uri;}
  if (folders.length > 1) {
    const selected = await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Where should the board be created?' });
    return selected?.uri;
  }

  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    title: 'Where should the board be created?',
    openLabel: 'Create the board here',
  });
  return selected?.[0];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function joinWords(values: readonly string[]): string {
  if (values.length < 2) {return values[0] || '';}
  return `${values.slice(0, -1).join(', ')} and ${values.at(-1)}`;
}

export function lowerFirst(value: string): string {
  return /^(?:(?:BOARD|KANBAN-CONFIG|KANBAN-HISTORY)\.md|AO-\d{3,}|LedgerBoard)\b/.test(value)
    ? value : value.charAt(0).toLowerCase() + value.slice(1);
}

function boardProblem(error: unknown, sources?: BoardBundle) {
  const failure = typeof error === 'object' && error !== null ? error : { message: errorMessage(error) };
  const trouble = boardModel.boardTrouble(failure, sources);
  const file = boardModel.bundleFile(trouble.file) || 'BOARD.md';
  const copy = (trouble.canRepair ? trouble.copy : 'Update the LedgerBoard extension to open it.').replace(/ ?Nothing was changed\.$/, '')
    .replace(/ Use Tidy the file(?: to [^.]+)?(?:, then try again)?\./, '');
  const text = copy === 'Correct the file in a text editor and try again.' && trouble.technical
    ? trouble.technical : lowerFirst(copy);
  return { file, line: trouble.line, copy, canRepair: trouble.canRepair, ticket: trouble.ticket, message: `${trouble.title}: ${text}` };
}

export function deactivate(): void {}
