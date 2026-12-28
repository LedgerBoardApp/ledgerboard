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
  const PACK_FOLDER = "packs";
  const PACK_EXTENSION = ".ledgerpack.json";
  const PACK_BYTE_LIMIT = 4 * 1024 * 1024;
  const PACK_COUNT_LIMIT = 2048;
  const PACK_TOTAL_BYTE_LIMIT = 64 * 1024 * 1024;
  const PACK_SCAN_LIMIT = 5000;
  const BUILT_IN_PACK_IDS = Object.freeze(["basic", "flowchart", "symbols", "annotation", "azure-groups", "aws-groups", "cloud-boundaries", "services"]);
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

  function isPackFolderName(name) {
    return typeof name === "string" && nameKey(name) === PACK_FOLDER;
  }

  function isPackFileName(name) {
    return typeof name === "string" && name.toLowerCase().endsWith(PACK_EXTENSION);
  }

  function isIconFragmentName(name) {
    return /^(?:azure|aws|google)-icons-[a-z0-9-]+\.ledgerpack\.json$/i.test(name);
  }

  function packFileNameProblem(name) {
    const problem = nameProblem(name);
    if (problem) return problem;
    return isPackFileName(name) && name.length > PACK_EXTENSION.length
      ? null : `A shape pack filename must end in ${PACK_EXTENSION}.`;
  }

  /** An existing root packs/ with ordinary contents remains a diagram folder; pack files are hidden. */
  function packFolderVisible(name, children) {
    return !isPackFolderName(name) || children.some((child) => !isPackFileName(child.name));
  }

  function packSizeProblem(size) {
    return Number.isFinite(size) && size > PACK_BYTE_LIMIT ? "A shape pack exceeds the 4 MiB limit." : null;
  }

  function packByteLength(text) {
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code <= 0x7f) bytes += 1;
      else if (code <= 0x7ff) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length
        && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
      if (bytes > PACK_BYTE_LIMIT) return bytes;
    }
    return bytes;
  }

  function packLimitProblem(count, total) {
    if (count > PACK_COUNT_LIMIT) return `The packs folder can hold at most ${PACK_COUNT_LIMIT} shape packs.`;
    if (total > PACK_TOTAL_BYTE_LIMIT) return "The packs folder can hold at most 64 MiB of shape packs in total.";
    return null;
  }

  function packError(message, code = "invalid") {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function packInput(name, source, parse) {
    const nameProblem = packFileNameProblem(name);
    if (nameProblem) throw packError(nameProblem);
    const parsed = parse(source);
    if (!parsed.ok) throw packError(parsed.errors.join("\n"));
    if (BUILT_IN_PACK_IDS.includes(parsed.id)) {
      throw packError(`Shape pack "${parsed.id}" is built in; built-in packs always win.`, "exists");
    }
    return parsed;
  }

  function packEntryProblem(entry) {
    const problem = packFileNameProblem(entry.name);
    if (problem) return problem;
    if (entry.kind === "link") return `${entry.name} is a link. LedgerBoard does not follow links in the packs folder.`;
    if (entry.kind !== "file") return `${entry.name} is not a regular shape pack file.`;
    return null;
  }

  function packEntryOrder(left, right) {
    return compareNames(left.name, right.name);
  }

  async function findPackFile(folder, name, adapter) {
    const problem = packFileNameProblem(name);
    if (problem) throw packError(problem);
    let found = null;
    let visited = 0;
    for await (const entry of adapter.entries(folder)) {
      if (++visited > PACK_SCAN_LIMIT) throw packError(`The packs folder has more than ${PACK_SCAN_LIMIT.toLocaleString("en-US")} entries to inspect. Nothing was changed.`);
      if (nameKey(entry.name) !== nameKey(name)) continue;
      if (found && found.name !== entry.name) {
        throw packError(`More than one file has the name "${name}". Nothing was changed.`, "exists");
      }
      if (!found || entry.name === name) found = entry;
    }
    if (!found) throw packError(`${name} was moved or deleted. Refresh the pack list.`, "stale");
    return found;
  }

  async function packFileStat(entry, adapter) {
    const problem = packEntryProblem(entry);
    if (problem) throw packError(problem);
    const stat = await adapter.stat(entry.ref);
    if (stat.kind === "link") throw packError(`${entry.name} is a link. LedgerBoard does not follow links in the packs folder.`);
    if (stat.kind !== "file") throw packError(`${entry.name} is not a regular shape pack file.`);
    return stat;
  }

  /** Lists at most one entry beyond the cap, including failures without following links. */
  async function listPackFiles(folder, adapter) {
    const entries = [];
    let count = 0;
    let total = 0;
    let visited = 0;
    let scanTruncated = false;
    const names = new Map();
    if (!folder) return { entries, count, total, truncated: false };
    for await (const entry of adapter.entries(folder)) {
      if (++visited > PACK_SCAN_LIMIT) { scanTruncated = true; break; }
      if (!isPackFileName(entry.name)) continue;
      count += 1;
      if (count > PACK_COUNT_LIMIT) break;
      const problem = packEntryProblem(entry);
      const item = { name: entry.name, ref: entry.ref };
      if (problem) item.error = problem;
      else {
        try {
          const stat = await packFileStat(entry, adapter);
          item.size = stat.size;
          if (isIconFragmentName(entry.name) && stat.modified !== undefined) item.modified = stat.modified;
          total += stat.size;
          const sizeProblem = packSizeProblem(stat.size);
          if (sizeProblem) item.error = `${entry.name} exceeds the 4 MiB pack limit.`;
        } catch (error) {
          item.error = error.message ?? String(error);
        }
      }
      entries.push(item);
    }
    for (const entry of entries) {
      const id = nameKey(entry.name);
      if (!names.has(id)) names.set(id, []);
      names.get(id).push(entry);
    }
    for (const group of names.values()) {
      if (group.length < 2) continue;
      for (const entry of group) entry.error = `More than one file has the name "${entry.name}". Nothing was changed.`;
    }
    const limit = packLimitProblem(count, total)
      || (scanTruncated ? `The packs folder has more than ${PACK_SCAN_LIMIT.toLocaleString("en-US")} entries to inspect.` : null);
    return { entries: entries.sort(packEntryOrder), count, total, truncated: count > PACK_COUNT_LIMIT || scanTruncated, ...(limit ? { error: limit } : {}) };
  }

  async function readPackFile(folder, name, adapter) {
    const problem = packFileNameProblem(name);
    if (problem) throw packError(problem);
    if (!folder) throw packError(`${name} was moved or deleted. Refresh the pack list.`, "stale");
    const entry = await findPackFile(folder, name, adapter);
    const stat = await packFileStat(entry, adapter);
    const sizeProblem = packSizeProblem(stat.size);
    if (sizeProblem) throw packError(`${entry.name} exceeds the 4 MiB pack limit.`);
    const source = await adapter.read(entry.ref);
    if (typeof source !== "string" || source.charCodeAt(0) === 0xfeff) throw packError(`${entry.name} is not valid UTF-8 text without a byte-order mark.`);
    if (packSizeProblem(packByteLength(source))) throw packError(`${entry.name} exceeds the 4 MiB pack limit.`);
    return { name: entry.name, source };
  }

  async function writePackFile(folder, name, source, adapter, parse) {
    const parsed = packInput(name, source, parse);
    const listing = await listPackFiles(folder, adapter);
    const existing = listing.entries.find((entry) => nameKey(entry.name) === nameKey(name));
    if (existing) {
      if (parsed.pack?.iconSet?.fragment === true && !existing.error) {
        const current = parse(await adapter.read(existing.ref));
        if (current.ok && current.pack.iconSet?.fragment === true && current.id === parsed.id
          && current.pack.shapes.length === 1 && parsed.pack.shapes.length === 1
          && current.pack.shapes[0].id === parsed.pack.shapes[0].id) {
          return { name: existing.name, existing: true };
        }
      }
      throw packError(`${name} already exists. Nothing was overwritten.`, "exists");
    }
    if (listing.error && listing.truncated) throw packError(listing.error);
    const limit = packLimitProblem(listing.count + 1, listing.total + packByteLength(source));
    if (limit) throw packError(limit);
    for (const entry of listing.entries) {
      if (entry.error || packSizeProblem(entry.size)) continue;
      if (parsed.pack?.iconSet?.fragment === true && isIconFragmentName(entry.name)) continue;
      const other = parse(await adapter.read(entry.ref));
      if (other.ok && other.id === parsed.id) {
        if (parsed.pack?.iconSet?.fragment === true && other.pack?.iconSet?.fragment === true
          && parsed.pack.iconSet.provider === other.pack.iconSet.provider
          && parsed.pack.shapes.length === 1 && other.pack.shapes.length === 1
          && parsed.pack.shapes[0].id !== other.pack.shapes[0].id) continue;
        throw packError(`Shape pack "${parsed.id}" is already registered by ${entry.name}. Nothing was written.`, "exists");
      }
    }
    await adapter.write(folder, name, source);
    const written = await readPackFile(folder, name, adapter);
    if (written.source !== source) throw packError(`${name} did not read back as written. Check the file before continuing.`, "error");
    return { name: written.name };
  }

  async function deletePackFile(folder, name, adapter) {
    const problem = packFileNameProblem(name);
    if (problem) throw packError(problem);
    if (!folder) throw packError(`${name} was moved or deleted. Refresh the pack list.`, "stale");
    const entry = await findPackFile(folder, name, adapter);
    await packFileStat(entry, adapter);
    await adapter.remove(folder, entry);
    return {};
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
    PACK_FOLDER,
    PACK_EXTENSION,
    PACK_BYTE_LIMIT,
    PACK_COUNT_LIMIT,
    PACK_TOTAL_BYTE_LIMIT,
    PACK_SCAN_LIMIT,
    BUILT_IN_PACK_IDS,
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
    isPackFolderName,
    isPackFileName,
    isWithinTreePath,
    joinTreePath,
    nameKey,
    nameProblem,
    packFileNameProblem,
    packFolderVisible,
    packSizeProblem,
    packByteLength,
    packLimitProblem,
    packError,
    packInput,
    listPackFiles,
    readPackFile,
    writePackFile,
    deletePackFile,
    parentTreePath,
    parseTreePath,
    renamedEntryName,
    sortTreeEntries,
    surveyTreeFolder,
    treeLeafName,
    uniqueTreeName,
  });
});
