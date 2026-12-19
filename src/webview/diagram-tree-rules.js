// Rules for the diagrams folder tree: names, relative paths, sorting and unique
// names. The VS Code host, the web app host and the tests load this one file,
// so every host accepts and rejects exactly the same names and paths.
(function initDiagramTreeRules(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.LedgerBoardDiagramTreeRules = api;
})(globalThis, function diagramTreeRulesFactory() {
  "use strict";

  const DIAGRAMS_FOLDER = "diagrams";
  const DIAGRAM_EXTENSION = ".ledgerdraw";
  const LEGACY_DIAGRAM_EXTENSION = ".ledger.json";
  const DIAGRAM_EXTENSIONS = Object.freeze([DIAGRAM_EXTENSION, LEGACY_DIAGRAM_EXTENSION]);
  /** The most segments a tree path may have, so a diagram sits at most five folders deep. */
  const TREE_DEPTH_LIMIT = 6;
  const TREE_ENTRY_LIMIT = 5000;
  const NAME_LENGTH_LIMIT = 120;
  const UNIQUE_NAME_ATTEMPTS = 10000;
  const FORBIDDEN_CHARACTERS = /[/\\:*?"<>|\u0000-\u001f\u007f]/;
  const EDGE_DOT_OR_SPACE = /^[. ]|[. ]$/;
  const RESERVED_WINDOWS_NAMES = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;
  const NUMBERED_STEM = /^(.*\S) (\d{1,6})$/;
  const LONE_HIGH_SURROGATE = /[\ud800-\udbff]$/;
  const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

  /** The reason a single file or folder name is rejected, or null when it is acceptable. */
  function nameProblem(name) {
    if (typeof name !== "string" || name.length === 0) return "Enter a name.";
    if (name.length > NAME_LENGTH_LIMIT) return `A name can have at most ${NAME_LENGTH_LIMIT} characters.`;
    if (FORBIDDEN_CHARACTERS.test(name)) {
      return "A name cannot contain / \\ : * ? \" < > | or control characters.";
    }
    if (EDGE_DOT_OR_SPACE.test(name)) return "A name cannot start or end with a dot or a space.";
    if (RESERVED_WINDOWS_NAMES.test(name.split(".")[0].trimEnd())) {
      return `${name} is a reserved name on Windows. Choose another name.`;
    }
    return null;
  }

  /** The canonical diagram extension a name ends with, ignoring case, or "". */
  function diagramExtension(name) {
    if (typeof name !== "string") return "";
    const lower = name.toLowerCase();
    return DIAGRAM_EXTENSIONS.find((extension) => lower.length > extension.length && lower.endsWith(extension)) ?? "";
  }

  function diagramStem(name) {
    const extension = diagramExtension(name);
    return extension ? name.slice(0, name.length - extension.length) : name;
  }

  function diagramNameProblem(name) {
    const problem = nameProblem(name);
    if (problem) return problem;
    return diagramExtension(name) ? null : "A diagram name must end in .ledgerdraw or .ledger.json.";
  }

  function isValidFolderName(name) {
    return nameProblem(name) === null;
  }

  function isValidDiagramName(name) {
    return diagramNameProblem(name) === null;
  }

  /** Two names that differ only by case or Unicode composition collide on common file systems. */
  function nameKey(name) {
    return name.normalize("NFC").toLowerCase();
  }

  /**
   * Splits a relative POSIX path under the diagrams folder. The empty path is
   * the diagrams folder itself and is accepted only with `allowRoot`.
   */
  function parseTreePath(path, { allowRoot = false } = {}) {
    if (typeof path !== "string") return { segments: null, problem: "The path must be text." };
    if (path === "") {
      return allowRoot ? { segments: [], problem: null } : { segments: null, problem: "Choose a diagram or folder." };
    }
    if (path.startsWith("/") || path.includes("\\")) {
      return { segments: null, problem: "Use a path relative to the diagrams folder, separated by /." };
    }
    const segments = path.split("/");
    if (segments.length > TREE_DEPTH_LIMIT) {
      return { segments: null, problem: `A diagram path can have at most ${TREE_DEPTH_LIMIT} levels.` };
    }
    for (const segment of segments) {
      if (segment === "" || segment === "." || segment === "..") {
        return { segments: null, problem: "A path cannot contain empty, . or .. parts." };
      }
      const problem = nameProblem(segment);
      if (problem) return { segments: null, problem };
    }
    return { segments, problem: null };
  }

  function joinTreePath(folder, name) {
    return folder ? `${folder}/${name}` : name;
  }

  function parentTreePath(path) {
    const index = path.lastIndexOf("/");
    return index < 0 ? "" : path.slice(0, index);
  }

  function treeLeafName(path) {
    return path.slice(path.lastIndexOf("/") + 1);
  }

  /** Whether `path` is `ancestor` or lies inside it, comparing names as the file system would. */
  function isWithinTreePath(path, ancestor) {
    const pathKey = nameKey(path);
    const ancestorKey = nameKey(ancestor);
    return ancestorKey === "" || pathKey === ancestorKey || pathKey.startsWith(`${ancestorKey}/`);
  }

  /** Natural order ("Step 2" before "Step 10"), then a deterministic code-unit tie-break. */
  function compareNames(left, right) {
    return collator.compare(left, right) || (left < right ? -1 : left > right ? 1 : 0);
  }

  function compareTreeEntries(left, right) {
    const rank = (entry) => (entry.type === "folder" ? 0 : 1);
    return rank(left) - rank(right) || compareNames(left.name, right.name);
  }

  /**
   * Orders a flat entry list as a depth-first tree: each folder is followed by
   * its own folders and then its files, all in natural name order.
   */
  function sortTreeEntries(entries) {
    const groups = new Map();
    for (const entry of entries) {
      const parent = parentTreePath(entry.path);
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(entry);
    }
    for (const group of groups.values()) group.sort(compareTreeEntries);
    const sorted = [];
    const visit = (parent) => {
      const group = groups.get(parent);
      if (!group) return;
      groups.delete(parent);
      for (const entry of group) {
        sorted.push(entry);
        if (entry.type === "folder") visit(entry.path);
      }
    };
    visit("");
    for (const parent of [...groups.keys()].sort(compareNames)) visit(parent);
    return sorted;
  }

  /**
   * Returns `name` when its key is not in `takenKeys`, otherwise the first free
   * "name 2", "name 3"… that keeps the diagram extension, or null when none fits.
   */
  function uniqueTreeName(name, takenKeys) {
    if (!takenKeys.has(nameKey(name))) return name;
    const extension = diagramExtension(name);
    const suffix = name.slice(name.length - extension.length);
    const stem = name.slice(0, name.length - extension.length);
    const numbered = NUMBERED_STEM.exec(stem);
    const base = numbered ? numbered[1] : stem;
    let counter = numbered ? Number(numbered[2]) + 1 : 2;
    for (let attempt = 0; attempt < UNIQUE_NAME_ATTEMPTS; attempt += 1, counter += 1) {
      const number = ` ${counter}`;
      const room = NAME_LENGTH_LIMIT - number.length - suffix.length;
      const kept = base.slice(0, room).replace(LONE_HIGH_SURROGATE, "").trimEnd();
      const candidate = `${kept}${number}${suffix}`;
      if (!takenKeys.has(nameKey(candidate)) && nameProblem(candidate) === null) return candidate;
    }
    return null;
  }

  /**
   * The full new name for a renamed entry. A file keeps its current extension
   * when the requested name has none, and a rename never changes the file type,
   * because a legacy diagram is converted by writing a new file beside it.
   */
  function renamedEntryName(currentName, requested, type) {
    if (type === "folder" || typeof requested !== "string") return { name: requested, problem: nameProblem(requested) };
    const currentExtension = diagramExtension(currentName);
    const requestedExtension = diagramExtension(requested);
    if (requestedExtension && currentExtension && requestedExtension !== currentExtension) {
      return { name: requested, problem: "Renaming cannot change the diagram file type." };
    }
    const name = requestedExtension || !currentExtension
      ? requested
      : `${requested}${currentName.slice(currentName.length - currentExtension.length)}`;
    return { name, problem: diagramNameProblem(name) };
  }

  /**
   * Walks everything below a folder before it is deleted. `listChildren(ref)`
   * resolves to `[{ name, kind, ref }]`, where kind is "directory", "file" or
   * anything else for links and special entries. Managed folders are walked;
   * every other entry is counted as unmanaged and never entered. The walk stops
   * and reports `incomplete` past the listing limits, because what it did not
   * see cannot be proven safe to delete. `signature` identifies the managed
   * entries, so a second survey can prove that nothing changed in between.
   */
  async function surveyTreeFolder(path, ref, listChildren) {
    const survey = { folders: [], files: [], unmanaged: 0, unmanagedFiles: 0, incomplete: false, signature: "" };
    const queue = [{ path, ref }];
    let seen = 0;
    for (let index = 0; index < queue.length && !survey.incomplete; index += 1) {
      const folder = queue[index];
      const depth = folder.path.split("/").length;
      const children = [...await listChildren(folder.ref)].sort((left, right) => compareNames(left.name, right.name));
      for (const child of children) {
        seen += 1;
        if (depth >= TREE_DEPTH_LIMIT || seen > TREE_ENTRY_LIMIT) {
          survey.incomplete = true;
          break;
        }
        const item = { path: joinTreePath(folder.path, child.name), name: child.name, ref: child.ref, parent: folder.ref };
        if (child.kind === "directory" && isValidFolderName(child.name)) {
          survey.folders.push(item);
          queue.push(item);
        } else if (child.kind === "file" && isValidDiagramName(child.name)) {
          survey.files.push(item);
        } else {
          survey.unmanaged += 1;
          if (child.kind === "file") survey.unmanagedFiles += 1;
        }
      }
    }
    survey.signature = [
      ...survey.folders.map((item) => `folder ${item.path}`),
      ...survey.files.map((item) => `file ${item.path}`),
    ].sort().join("\n");
    return survey;
  }

  /** Why a surveyed folder must not be deleted, as a message for the user, or null when it may be. */
  function folderDeleteProblem(path, survey) {
    if (survey.incomplete) {
      return `${path} holds more than LedgerBoard can check (over ${TREE_ENTRY_LIMIT.toLocaleString("en-US")} items, `
        + `or items nested more than ${TREE_DEPTH_LIMIT} levels deep), so nothing was deleted. `
        + "Delete it in your file manager instead.";
    }
    if (survey.unmanaged === 0) return null;
    const count = survey.unmanaged;
    const noun = survey.unmanagedFiles === count ? "file" : "item";
    return `${path} also contains ${count} ${noun}${count === 1 ? "" : "s"} that LedgerBoard does not manage, `
      + `so nothing was deleted. Remove ${count === 1 ? "it" : "them"} in your file manager first.`;
  }

  return Object.freeze({
    DIAGRAMS_FOLDER,
    DIAGRAM_EXTENSION,
    DIAGRAM_EXTENSIONS,
    LEGACY_DIAGRAM_EXTENSION,
    NAME_LENGTH_LIMIT,
    TREE_DEPTH_LIMIT,
    TREE_ENTRY_LIMIT,
    compareNames,
    compareTreeEntries,
    diagramExtension,
    diagramNameProblem,
    diagramStem,
    folderDeleteProblem,
    isValidDiagramName,
    isValidFolderName,
    isWithinTreePath,
    joinTreePath,
    nameKey,
    nameProblem,
    parentTreePath,
    parseTreePath,
    renamedEntryName,
    sortTreeEntries,
    surveyTreeFolder,
    treeLeafName,
    uniqueTreeName,
  });
});
