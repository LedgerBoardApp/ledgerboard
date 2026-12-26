(function defineProjectGithub(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LedgerBoardProjectGithub = api;
})(globalThis, function createProjectGithub() {
  "use strict";

  const messages = {
    "configuration-error": "GitHub sign-in is not switched on for this site yet.",
    updating: "GitHub is being updated. Try again shortly, or choose another place.",
    offline: "GitHub is unavailable. Your changes will save when the connection is back.",
    reconnect: "Sign in to GitHub to continue.",
    disconnected: "Sign in to GitHub to continue.",
    forbidden: "GitHub access was not granted. Choose another place or give LedgerBoard access again.",
    protected: "This branch is protected. Choose another branch or place to save.",
    rate: "GitHub is busy. Your changes will save shortly.",
    moved: "The GitHub branch changed. Your copy is still here.",
    "too-large": "This file is too large to save to GitHub. Choose another place or a smaller file.",
    "too-many": "This project has too many files for GitHub. Choose another place or fewer files.",
    "invalid-path": "Choose a folder and files inside this project.",
    "invalid-repository": "Choose a GitHub repository.",
    "invalid-branch": "Choose a GitHub branch that exists.",
    "invalid-changes": "Choose files to save to GitHub.",
    "invalid-message": "GitHub needs a short commit message.",
    "invalid-revision": "The GitHub revision changed. Try again.",
    "invalid-file": "GitHub did not return a valid project file.",
    unverified: "GitHub could not confirm the save. Your copy is still here.",
    cancelled: "GitHub sign-in was cancelled. Your work is still here.",
    exists: "This GitHub folder already has a project. Choose another folder; nothing was changed.",
  };

  function folderName(name) {
    return String(name || "").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 120).replace(/-+$/g, "") || "project";
  }

  function nextFolder(folder, existing) {
    const names = new Set(existing);
    const match = folder.match(/^(.*?)(?:-(\d+))?$/);
    const base = match?.[1] || folder;
    let number = match?.[2] ? Number(match[2]) + 1 : 2;
    let candidate;
    do {
      const suffix = `-${number++}`;
      candidate = `${base.slice(0, 120 - suffix.length).replace(/-+$/g, "")}${suffix}`;
    } while (names.has(candidate));
    return candidate;
  }

  function repositoriesOrder(repositories) {
    return [...repositories].sort((left, right) => Number(right.push !== false && right.mayWrite !== false) - Number(left.push !== false && left.mayWrite !== false)
      || (Date.parse(right.pushed_at) || 0) - (Date.parse(left.pushed_at) || 0) || left.fullName.localeCompare(right.fullName));
  }

  function failure(error) {
    if (error?.name === "AbortError") return error;
    const code = error?.code || "error";
    return Object.assign(new Error(messages[code] || "GitHub could not finish that. Your copy is still here."), {
      code, ...(error?.head ? { head: error.head } : {}), ...(error?.files ? { files: error.files } : {}),
      ...(error?.detail ? { detail: error.detail } : {}), ...(error?.retryAfter ? { retryAfter: error.retryAfter } : {}),
    });
  }

  function hash(source) {
    if (globalThis.LedgerBoardProjectStorage?.gitHash) return globalThis.LedgerBoardProjectStorage.gitHash(source);
    if (typeof require === "function") return require("./project-storage.js").gitHash(source);
    throw new Error("The project storage hash is unavailable.");
  }

  function createProvider({ broker, onAuthFailure = () => {} } = {}) {
    if (!broker) throw new TypeError("GitHub project storage requires its broker.");
    const heads = new Map();
    const key = (remote) => `${remote.repository}:${remote.branch || ""}:${remote.folder || ""}`;
    const wrap = async (work) => {
      try { return await work(); } catch (error) {
        if (["reconnect", "invalid-session", "disconnected"].includes(error?.code)) onAuthFailure();
        throw failure(error);
      }
    };

    async function list(repository, branch, folder) {
      return wrap(() => broker.projectList(repository, branch, folder));
    }

    async function tree(record) {
      const remote = record.remote;
      const result = await list(remote.repository, remote.branch, remote.folder);
      if (!result || !Array.isArray(result.projects)) throw failure({ code: "invalid-file" });
      const project = result.projects.find((item) => item.folder === (remote.folder || ""));
      const files = Array.isArray(project?.files) ? project.files : [];
      if (project?.limited) throw failure({ code: "too-many" });
      const head = result.head ?? null;
      heads.set(key(remote), head);
      const entries = files.map((file) => ({ ...file, commit: head }));
      Object.defineProperties(entries, { head: { value: head }, private: { value: result.private }, mayWrite: { value: result.mayWrite },
        defaultBranch: { value: result.defaultBranch }, truncated: { value: Boolean(result.truncated) } });
      return entries;
    }

    async function readMany(record, candidates) {
      if (!candidates.length) return [];
      const remote = record.remote;
      const known = candidates.find(([, item]) => item?.commit)?.[1].commit || remote.head || heads.get(key(remote));
      const commit = known || (await tree(record)).head;
      if (!commit) return candidates.map(() => null);
      const values = new Array(candidates.length);
      const groups = [];
      let group = [];
      let large = 0;
      for (const candidate of candidates) {
        const big = Number(candidate[1]?.size) > 512000;
        if (group.length === 100 || big && large >= 6) { groups.push(group); group = []; large = 0; }
        group.push(candidate);
        if (big) large++;
      }
      if (group.length) groups.push(group);
      const read = async (group) => {
        const paths = group.map(([path]) => path);
        let result;
        try { result = await wrap(() => broker.projectRead(remote.repository, commit, remote.folder || "", paths)); }
        catch (error) {
          if (error?.code !== "too-large" || group.length === 1) throw error;
          const middle = Math.ceil(group.length / 2);
          return [...await read(group.slice(0, middle)), ...await read(group.slice(middle))];
        }
        if (!Array.isArray(result?.files)) throw failure({ code: "invalid-file" });
        const files = new Map(result.files.map((file) => [file.path, file]));
        const values = [];
        for (const [index, [path, found]] of group.entries()) {
          const file = files.get(path);
          if (!file || file.source === null) { values[index] = null; continue; }
          if (typeof file.source !== "string" || typeof file.revision !== "string" || found?.revision && found.revision !== file.revision) {
            throw failure({ code: "invalid-file" });
          }
          values[index] = { source: file.source, revision: file.revision, ...(found?.modified ? { modified: found.modified } : {}) };
        }
        return values;
      };
      let offset = 0;
      for (const group of groups) {
        const result = await read(group);
        for (const value of result) values[offset++] = value;
      }
      return values;
    }

    async function read(record, path, found) {
      return (await readMany(record, [[path, found]]))[0];
    }

    async function commit(record, changes, message) {
      const remote = record.remote;
      const expected = remote.head ?? null;
      const result = await wrap(() => broker.projectCommit(remote.repository, remote.branch, remote.folder || "", expected, message, changes.additions, changes.deletions));
      if (!result || typeof result.head !== "string" || !result.files || typeof result.files !== "object") throw failure({ code: "unverified" });
      return result;
    }

    return Object.freeze({
      list, tree, read, readMany, commit, hash,
      repositories: async () => repositoriesOrder(await wrap(() => broker.repositories())),
      branches: (repository) => wrap(() => broker.branches(repository)),
      connect: (options) => wrap(() => broker.connect(options)),
      hasSession: () => Boolean(broker.hasSession?.()),
      forget: () => broker.forget?.(),
      status: () => wrap(() => broker.status?.()),
      disconnect: () => wrap(() => broker.disconnect()),
      timing: (place) => place === "github" ? { delay: 30000, max: 300000 } : null,
      installUrl: broker.installUrl || "https://github.com/apps/ledgerboard-diagrams/installations/new",
    });
  }

  return Object.freeze({ createProvider, folderName, nextFolder, repositoriesOrder });
});
