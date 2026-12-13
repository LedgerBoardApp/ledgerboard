// Describes the LedgerBoard build that is actually running. Shared by the web
// app shell, the VS Code panel host, and the release tooling that stamps it, so
// all three agree on one contract instead of guessing from the latest release.
(function initBuildInfo(root, factory) {
  const api = factory(root);

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === "object") {
    root.LedgerBoardBuildInfo = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function buildInfoFactory(root) {
  "use strict";

  const SCHEMA_VERSION = 1;
  const ELEMENT_ID = "ledgerboardBuildInfo";
  const REPOSITORY_URL = "https://github.com/LedgerBoardApp/ledgerboard";
  const CHANNELS = Object.freeze(["release", "preview", "development"]);
  const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  const REVISION_PATTERN = /^[0-9a-f]{40}$/;
  const FIELDS = Object.freeze(["schema", "channel", "version", "revision", "releaseUrl"]);
  const DOCUMENT_PATTERN = new RegExp(
    `(<script type="application\\/json" id="${ELEMENT_ID}">)([\\s\\S]*?)(<\\/script>)`,
  );
  const SERVICE_WORKER_PLACEHOLDER = "__LEDGERBOARD_BUILD_INFO__";

  const UNKNOWN_BUILD = Object.freeze({
    schema: SCHEMA_VERSION,
    channel: "development",
    version: null,
    revision: null,
    releaseUrl: null,
  });

  function releaseUrlFor(version) {
    if (!VERSION_PATTERN.test(version ?? "")) {
      throw new Error(`A release URL needs a semantic version, received ${JSON.stringify(version)}.`);
    }
    return `${REPOSITORY_URL}/releases/tag/v${version}`;
  }

  function validateBuildInfo(info) {
    if (!info || typeof info !== "object" || Array.isArray(info)) {
      return ["Build metadata must be an object."];
    }
    const findings = [];
    for (const key of Object.keys(info)) {
      if (!FIELDS.includes(key)) findings.push(`Build metadata has an unexpected field: ${key}.`);
    }
    if (info.schema !== SCHEMA_VERSION) {
      findings.push(`Build metadata schema must be ${SCHEMA_VERSION}.`);
    }
    if (!CHANNELS.includes(info.channel)) {
      findings.push(`Build channel must be one of: ${CHANNELS.join(", ")}.`);
    }
    if (info.version !== null && !VERSION_PATTERN.test(String(info.version))) {
      findings.push("Build version must be a semantic version or null.");
    }
    if (info.revision !== null && !REVISION_PATTERN.test(String(info.revision))) {
      findings.push("Build revision must be a full 40-character commit ID or null.");
    }
    if (info.releaseUrl !== null && typeof info.releaseUrl !== "string") {
      findings.push("Build release URL must be a string or null.");
    }

    if (info.channel === "release") {
      if (info.version === null) findings.push("A release build must carry its version.");
      if (VERSION_PATTERN.test(String(info.version)) && info.releaseUrl !== releaseUrlFor(info.version)) {
        findings.push("A release build must link the GitHub Release for its own version.");
      }
    } else {
      if (info.releaseUrl !== null) {
        findings.push("Only a release build may link a GitHub Release.");
      }
      if (info.channel === "preview") {
        if (info.version !== null) {
          findings.push("A preview build must not claim a release version.");
        }
        if (info.revision === null) {
          findings.push("A preview build must identify its source revision.");
        }
      }
    }
    return findings;
  }

  function assertBuildInfo(info) {
    const findings = validateBuildInfo(info);
    if (findings.length > 0) {
      throw new Error(`Invalid build metadata:\n- ${findings.join("\n- ")}`);
    }
    return Object.freeze({
      schema: info.schema,
      channel: info.channel,
      version: info.version,
      revision: info.revision,
      releaseUrl: info.releaseUrl,
    });
  }

  function createReleaseBuildInfo({ tag, version, revision = null }) {
    if (tag !== undefined && tag !== `v${version}`) {
      throw new Error(`Release tag ${tag} does not match version ${version}.`);
    }
    return assertBuildInfo({
      schema: SCHEMA_VERSION,
      channel: "release",
      version,
      revision,
      releaseUrl: VERSION_PATTERN.test(version ?? "") ? releaseUrlFor(version) : null,
    });
  }

  function createPreviewBuildInfo({ revision }) {
    return assertBuildInfo({
      schema: SCHEMA_VERSION,
      channel: "preview",
      version: null,
      revision,
      releaseUrl: null,
    });
  }

  function createDevelopmentBuildInfo({ version = null, revision = null } = {}) {
    return assertBuildInfo({
      schema: SCHEMA_VERSION,
      channel: "development",
      version,
      revision,
      releaseUrl: null,
    });
  }

  function serializeBuildInfo(info) {
    const valid = assertBuildInfo(info);
    return JSON.stringify(valid).replace(/</g, "\\u003c");
  }

  function parseBuildInfo(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    return validateBuildInfo(parsed).length === 0 ? assertBuildInfo(parsed) : null;
  }

  function stampBuildInfoDocument(html, info) {
    if (!DOCUMENT_PATTERN.test(html)) {
      throw new Error(`The document has no #${ELEMENT_ID} build metadata element to stamp.`);
    }
    const serialized = serializeBuildInfo(info);
    return html.replace(DOCUMENT_PATTERN, (_match, open, _content, close) => `${open}${serialized}${close}`);
  }

  function readBuildInfoDocument(html) {
    const match = DOCUMENT_PATTERN.exec(html);
    return match ? parseBuildInfo(match[2]) : null;
  }

  function stampBuildInfoServiceWorker(source, info) {
    if (!source.includes(SERVICE_WORKER_PLACEHOLDER)) {
      throw new Error(`The service worker has no ${SERVICE_WORKER_PLACEHOLDER} placeholder to stamp.`);
    }
    return source.replace(SERVICE_WORKER_PLACEHOLDER, serializeBuildInfo(info));
  }

  // The running document's own metadata. An unstamped or damaged copy reports
  // an unknown development build rather than borrowing another version.
  function readCurrentBuildInfo(doc = root && root.document) {
    const element = doc && typeof doc.getElementById === "function"
      ? doc.getElementById(ELEMENT_ID)
      : null;
    return (element && parseBuildInfo(element.textContent)) || UNKNOWN_BUILD;
  }

  function compareVersions(left, right) {
    const a = VERSION_PATTERN.exec(left ?? "");
    const b = VERSION_PATTERN.exec(right ?? "");
    if (!a || !b) return null;
    for (let index = 1; index <= 3; index += 1) {
      const difference = Number(a[index]) - Number(b[index]);
      if (difference !== 0) return Math.sign(difference);
    }
    return 0;
  }

  function shortRevision(revision) {
    return REVISION_PATTERN.test(revision ?? "") ? revision.slice(0, 7) : null;
  }

  function describeBuild(info) {
    const build = validateBuildInfo(info).length === 0 ? info : UNKNOWN_BUILD;
    if (build.channel === "release") return `LedgerBoard ${build.version}`;
    if (build.channel === "preview") return `LedgerBoard preview ${shortRevision(build.revision)}`;
    if (build.version) return `LedgerBoard ${build.version} (development build)`;
    return "LedgerBoard development build";
  }

  let current = null;

  return Object.freeze({
    CHANNELS,
    ELEMENT_ID,
    REPOSITORY_URL,
    SCHEMA_VERSION,
    SERVICE_WORKER_PLACEHOLDER,
    UNKNOWN_BUILD,
    assertBuildInfo,
    compareVersions,
    createDevelopmentBuildInfo,
    createPreviewBuildInfo,
    createReleaseBuildInfo,
    describeBuild,
    parseBuildInfo,
    readBuildInfoDocument,
    readCurrentBuildInfo,
    releaseUrlFor,
    shortRevision,
    stampBuildInfoDocument,
    stampBuildInfoServiceWorker,
    validateBuildInfo,
    get current() {
      current ??= readCurrentBuildInfo();
      return current;
    },
  });
});
