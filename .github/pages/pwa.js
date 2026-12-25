(function configureInstallablePagesApp() {
  'use strict';

  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;

  const BuildInfo = window.LedgerBoardBuildInfo;
  const currentBuild = BuildInfo?.current ?? null;
  const ACTIVATION_TIMEOUT_MS = 10_000;
  const RELOAD_TIMEOUT_MS = 10_000;
  const EXPECTED_BUILD_KEY = 'ledgerboard:update-expected-build';

  const notices = document.createElement('div');
  notices.className = 'ledgerboard-pwa-notices';
  notices.setAttribute('aria-live', 'polite');
  const installNotice = createNotice(
    'Install LedgerBoard for an app-like window and offline relaunch. Board files remain on this device.',
  );
  installNotice.hidden = true;
  const installButton = document.createElement('button');
  installButton.id = 'ledgerboardInstallButton';
  installButton.type = 'button';
  installButton.textContent = 'Install LedgerBoard';
  installNotice.append(installButton);
  notices.append(installNotice);

  const noticeControls = createUpdateControls({
    root: createNotice(),
    idPrefix: 'ledgerboardUpdate',
    headingTag: 'h2',
    primaryId: 'ledgerboardUpdateButton',
    laterId: 'ledgerboardUpdateLaterButton',
  });
  noticeControls.root.id = 'ledgerboardUpdateNotice';
  noticeControls.root.classList.add('ledgerboard-update-notice');
  noticeControls.root.hidden = true;
  notices.append(noticeControls.root);

  const updatedNotice = createNotice();
  updatedNotice.id = 'ledgerboardUpdatedNotice';
  updatedNotice.className += ' ledgerboard-updated-notice';
  updatedNotice.hidden = true;
  const updatedIcon = document.createElement('span');
  updatedIcon.className = 'ledgerboard-updated-icon';
  updatedIcon.setAttribute('aria-hidden', 'true');
  const updatedContent = document.createElement('div');
  updatedContent.className = 'ledgerboard-updated-content';
  const updatedHeading = document.createElement('h2');
  updatedHeading.id = 'ledgerboardUpdatedTitle';
  updatedHeading.textContent = 'LedgerBoard updated';
  updatedNotice.setAttribute('aria-labelledby', updatedHeading.id);
  const updatedCopy = updatedNotice.querySelector('p');
  updatedCopy.id = 'ledgerboardUpdatedCopy';
  const updatedActions = document.createElement('div');
  updatedActions.className = 'ledgerboard-pwa-actions';
  const updatedWhatsNew = createWhatsNewLink('ledgerboardUpdatedWhatsNew');
  const updatedDismiss = document.createElement('button');
  updatedDismiss.id = 'ledgerboardUpdatedDismiss';
  updatedDismiss.type = 'button';
  updatedDismiss.className = 'is-secondary';
  updatedDismiss.textContent = 'Dismiss';
  updatedDismiss.addEventListener('click', () => {
    const restoreFocus = updatedNotice.contains(document.activeElement);
    updatedNotice.hidden = true;
    if (restoreFocus) aboutTarget()?.focus();
  });
  updatedActions.append(updatedWhatsNew, updatedDismiss);
  updatedContent.append(updatedHeading, updatedCopy, updatedActions);
  updatedNotice.replaceChildren(updatedIcon, updatedContent);
  notices.append(updatedNotice);

  const offlineNotice = createNotice(
    'Offline. The installed LedgerBoard app shell is available; local Markdown files stay on this device.',
  );
  offlineNotice.id = 'ledgerboardOfflineNotice';
  offlineNotice.hidden = navigator.onLine;
  notices.append(offlineNotice);
  if (currentBuild?.channel === 'preview') {
    const previewNotice = createNotice(
      `Preview build ${BuildInfo.shortRevision(currentBuild.revision)}. `
        + 'This is not a published LedgerBoard release.',
    );
    previewNotice.id = 'ledgerboardPreviewNotice';
    notices.append(previewNotice);
  }
  document.body.append(notices);

  function updateNoticeSpace() {
    const height = [...notices.children].some((notice) => !notice.hidden)
      ? Math.ceil(notices.getBoundingClientRect().height) : 0;
    document.body.style.setProperty('--ledgerboard-pwa-notice-space', height ? `${height + 24}px` : '0px');
  }
  if (typeof window.ResizeObserver === 'function') new window.ResizeObserver(updateNoticeSpace).observe(notices);
  updateNoticeSpace();

  const aboutSection = document.getElementById('aboutUpdate');
  const aboutControls = aboutSection
    ? createUpdateControls({ root: aboutSection, idPrefix: 'aboutUpdate', primaryId: 'aboutUpdateButton' })
    : null;
  const aboutButton = document.getElementById('aboutButton');

  function aboutTarget() {
    const header = document.getElementById('startHeader');
    const boardActions = document.getElementById('boardActionsToggle');
    if (header && !header.hidden) {
      const guide = document.getElementById('startGuideButton');
      const tourBuild = document.getElementById('tourBuildButton');
      if (tourBuild?.getClientRects().length) return tourBuild;
      if (aboutButton?.getClientRects().length) return aboutButton;
      if (boardActions?.getClientRects().length) return boardActions;
      if (guide?.getClientRects().length) return guide;
    }
    if (boardActions?.getClientRects().length) return boardActions;
    return aboutButton;
  }

  let deferredInstallPrompt = null;
  const initialController = navigator.serviceWorker.controller;
  let controlled = Boolean(initialController);
  let activating = false;
  const candidates = new WeakMap();
  let candidateOrder = 0;
  // The update this tab can apply. `source` is "waiting" while a replacement
  // worker waits, or "active" once another tab has activated it.
  const update = {
    available: false,
    worker: null,
    source: null,
    build: null,
    deferred: false,
    busy: false,
    cancelled: false,
    failed: false,
    status: '',
    tone: 'info',
    order: 0,
  };

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault?.();
    deferredInstallPrompt = event;
    installNotice.hidden = false;
  });

  installButton.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    const prompt = deferredInstallPrompt;
    deferredInstallPrompt = null;
    installNotice.hidden = true;
    await prompt.prompt();
    await prompt.userChoice;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installNotice.hidden = true;
  });

  window.addEventListener('online', () => {
    offlineNotice.hidden = true;
    updateNoticeSpace();
  });
  window.addEventListener('offline', () => {
    offlineNotice.hidden = false;
    updateNoticeSpace();
  });

  window.addEventListener('ledgerboard:update-safety', render);

  for (const controls of [noticeControls, aboutControls]) {
    controls?.primary.addEventListener('click', applyUpdate);
  }
  noticeControls.later.addEventListener('click', () => {
    update.deferred = true;
    update.cancelled = true;
    render();
    aboutTarget()?.focus();
  });

  function session() {
    return window.LedgerBoardSession ?? null;
  }

  function pendingWork() {
    return session()?.updateSafety() ?? { status: 'clean' };
  }

  function safetyStatus() {
    return session()?.updateSafety().status ?? 'clean';
  }

  function sameBuild(left, right) {
    return Boolean(left && right)
      && left.channel === right.channel
      && left.version === right.version
      && left.revision === right.revision;
  }

  function runningBuild(build) {
    return sameBuild(build, currentBuild)
      || Boolean(build?.version && build.channel === currentBuild?.channel && build.version === currentBuild.version);
  }

  function describe(build) {
    return BuildInfo && build ? BuildInfo.describeBuild(build) : 'a LedgerBoard build';
  }

  // Words the incoming build relative to the running one without assuming it
  // is newer: a rollback can serve a lower version.
  function updateCopy() {
    const running = describe(currentBuild);
    const incoming = update.build;
    let copy;
    if (!incoming) {
      copy = `A LedgerBoard update is ready. You are using ${running}.`;
    } else {
      const order = BuildInfo.compareVersions(incoming.version, currentBuild?.version);
      if (order === -1) {
        copy = `${describe(incoming)} is ready to replace ${running}. It is an earlier version, `
          + 'for example after a rollback.';
      } else if (order === 0) {
        copy = `A different build of ${describe(incoming)} is ready.`;
      } else {
        copy = `${describe(incoming)} is ready. You are using ${running}.`;
      }
    }
    if (update.source === 'active') {
      copy += ' Another LedgerBoard tab already switched to it. Reload this tab when your work here is safe.';
    }
    return copy;
  }

  function primaryLabel() {
    if (update.failed) return 'Retry update';
    const status = safetyStatus();
    if (status === 'unsaved') return 'Save and reload';
    if (status === 'unexported') return 'Export before reloading';
    if (status === 'diagram') return 'Save the diagram first';
    return 'Reload to update';
  }

  function render() {
    const releaseUrl = update.build?.releaseUrl ?? null;
    for (const controls of [noticeControls, aboutControls]) {
      if (!controls) continue;
      controls.copy.textContent = update.available ? updateCopy() : '';
      controls.whatsNew.hidden = !releaseUrl;
      if (releaseUrl) {
        controls.whatsNew.href = releaseUrl;
        controls.whatsNew.textContent = `What's new in ${update.build.version}`;
      } else {
        controls.whatsNew.removeAttribute('href');
      }
      controls.status.textContent = update.status;
      controls.status.hidden = !update.status;
      controls.status.dataset.tone = update.tone;
      controls.primary.textContent = primaryLabel();
      controls.primary.disabled = update.busy;
    }
    noticeControls.root.hidden = !update.available || update.deferred;
    if (aboutSection) aboutSection.hidden = !update.available;
    for (const [id, label] of [['aboutButton', 'About LedgerBoard'], ['startGuideButton', 'Quick guide'], ['boardActionsToggle', 'Project menu'], ['tourBuildButton', 'About this build']]) {
      const button = document.getElementById(id);
      if (!button) continue;
      if (id === 'boardActionsToggle') {
        const name = document.getElementById('projectName')?.textContent || 'LedgerBoard';
        button.setAttribute('aria-label', `${name}, project menu${update.available ? ' (update available)' : ''}`);
        if (update.available) button.dataset.updateAvailable = 'true';
        else delete button.dataset.updateAvailable;
        continue;
      }
      if (update.available) button.dataset.updateAvailable = 'true';
      else delete button.dataset.updateAvailable;
      button.setAttribute('aria-label', update.available ? `${label} (update available)` : label);
    }
    updateNoticeSpace();
  }

  function setStatus(message, tone = 'info') {
    update.status = message;
    update.tone = tone;
    render();
  }

  function offerUpdate(worker, source, { status = '' } = {}) {
    if (!worker) return;
    if (update.available && update.worker === worker) {
      update.source = source;
      if (status) update.status = status;
      render();
      return;
    }
    let candidate = candidates.get(worker);
    if (!candidate) {
      candidate = { order: ++candidateOrder, source, status, promise: describeWorker(worker) };
      candidates.set(worker, candidate);
      candidate.promise.then((build) => {
        if (runningBuild(build) || (update.available && candidate.order < update.order)) return;
        if (update.available && update.worker === worker && update.failed) return;
        if (update.worker !== worker) {
          update.deferred = false;
          update.cancelled = false;
        }
        update.available = true;
        update.worker = worker;
        update.source = candidate.source;
        update.build = build;
        update.order = candidate.order;
        update.failed = false;
        update.status = candidate.status;
        update.tone = 'info';
        render();
      });
    } else {
      candidate.source = source;
      candidate.status = status;
    }
  }

  async function applyUpdate() {
    if (update.busy || !update.available) return;
    update.busy = true;
    update.failed = false;
    update.cancelled = false;
    try {
      const pending = pendingWork();
      // Unsaved diagram work is never saved implicitly: the user chooses its file.
      if (['editing', 'blocked', 'diagram'].includes(pending.status)) {
        setStatus(pending.message, 'error');
        return;
      }
      if (pending.status === 'unexported') {
        setStatus('Exporting the complete bundle before updating…');
        const result = await session().exportBeforeUpdate();
        setStatus(
          result.ok
            ? 'Bundle exported. Keep the downloaded file, then select Reload to update.'
            : `${result.message} The update is still waiting.`,
          result.ok ? 'info' : 'error',
        );
        return;
      }
      if (pending.status === 'unsaved') {
        setStatus('Saving your changes before updating…');
        const result = await session().saveBeforeUpdate();
        if (!result.ok) {
          setStatus(`${result.message} The update is still waiting.`, 'error');
          return;
        }
        if (update.cancelled) {
          setStatus('Changes saved. The update will wait until you choose to reload.');
          return;
        }
      }
      await activateAndReload();
    } finally {
      update.busy = false;
      render();
    }
  }

  async function activateAndReload() {
    if (update.source === 'waiting') {
      let worker = update.worker;
      if (worker.state === 'redundant') {
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration?.waiting) {
          failUpdate('This update is no longer available. The current version is still running.');
          return;
        }
        worker = registration.waiting;
        offerUpdate(worker, 'waiting');
      }
      setStatus('Activating the update…');
      activating = true;
      const activated = waitForActivation(worker);
      worker.postMessage('SKIP_WAITING');
      const succeeded = await activated;
      activating = false;
      if (!succeeded) {
        failUpdate(
          `The update did not activate, so this tab is still running ${describe(currentBuild)}. `
            + 'Your board is unchanged. Select Retry update to try again.',
        );
        return;
      }
      update.source = 'active';
    }
    const pending = pendingWork();
    if (pending.status !== 'clean') {
      setStatus(
        'Your board changed while the update was activating, so this tab did not reload. '
          + 'Select the update again when your work is safe.',
        'error',
      );
      return;
    }
    rememberExpectedBuild(update.build);
    setStatus('Reloading to finish the update…');
    window.setTimeout(() => {
      failUpdate(
        `The reload did not finish, so this tab is still running ${describe(currentBuild)}. `
          + 'Select Retry update to try again.',
      );
    }, RELOAD_TIMEOUT_MS);
    window.location.reload();
  }

  function failUpdate(message) {
    update.failed = true;
    forgetExpectedBuild();
    setStatus(message, 'error');
  }

  function waitForActivation(worker) {
    return new Promise((resolve) => {
      const isActive = () => navigator.serviceWorker.controller === worker;
      const finish = (value) => {
        window.clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('controllerchange', onChange);
        worker.removeEventListener('statechange', onStateChange);
        resolve(value);
      };
      const onChange = () => {
        if (isActive()) finish(true);
      };
      const onStateChange = () => {
        if (worker.state === 'redundant') finish(false);
      };
      const timer = window.setTimeout(() => finish(isActive()), ACTIVATION_TIMEOUT_MS);
      navigator.serviceWorker.addEventListener('controllerchange', onChange);
      worker.addEventListener('statechange', onStateChange);
      if (isActive()) finish(true);
    });
  }

  function rememberExpectedBuild(build) {
    try {
      window.sessionStorage.setItem(EXPECTED_BUILD_KEY, JSON.stringify({ build }));
    } catch {
      // Without session storage the reloaded tab simply shows the build it loaded.
    }
  }

  function forgetExpectedBuild() {
    try {
      window.sessionStorage.removeItem(EXPECTED_BUILD_KEY);
    } catch {
      // Nothing was remembered.
    }
  }

  function takeExpectedBuild() {
    try {
      const raw = window.sessionStorage.getItem(EXPECTED_BUILD_KEY);
      window.sessionStorage.removeItem(EXPECTED_BUILD_KEY);
      return raw === null ? undefined : JSON.parse(raw).build ?? null;
    } catch {
      return undefined;
    }
  }

  // Confirms, after an update reload, which build actually loaded.
  function reportReloadedBuild(registration) {
    const expected = takeExpectedBuild();
    if (expected === undefined) return;
    if (expected && !sameBuild(expected, currentBuild)) {
      const retryWorker = registration?.waiting ?? navigator.serviceWorker.controller;
      if (retryWorker) {
        offerUpdate(retryWorker, registration?.waiting ? 'waiting' : 'active');
        if (!runningBuild(expected)) {
          update.available = true;
          update.worker = retryWorker;
          update.source = registration?.waiting ? 'waiting' : 'active';
          update.build = expected;
          update.order = ++candidateOrder;
          failUpdate(
            `The update to ${describe(expected)} did not finish loading, so this tab is running `
              + `${describe(currentBuild)}. Select Retry update to try again.`,
          );
        }
      }
      return;
    }
    updatedCopy.textContent = `This tab is now running ${describe(currentBuild)}.`;
    if (currentBuild?.releaseUrl) {
      updatedWhatsNew.href = currentBuild.releaseUrl;
      updatedWhatsNew.textContent = `What's new in ${currentBuild.version}`;
      updatedWhatsNew.hidden = false;
    } else {
      updatedWhatsNew.hidden = true;
      updatedWhatsNew.removeAttribute('href');
      updatedWhatsNew.textContent = '';
    }
    updatedNotice.hidden = false;
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const wasControlled = controlled;
    const controller = navigator.serviceWorker.controller;
    controlled = Boolean(controller);
    // This tab's own activation is handled by applyUpdate. The first install
    // taking control is not an update, and no tab is ever reloaded here.
    if (activating || !wasControlled || !controller) return;
    offerUpdate(controller, 'active');
  });

  // Asks an active, waiting, or installing worker which build it serves. Resolves
  // null when the worker predates build metadata or does not answer in time.
  function describeWorker(worker, timeoutMilliseconds = 3000) {
    if (!worker || typeof worker.postMessage !== 'function') return Promise.resolve(null);
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => {
        channel.port1.close();
        resolve(null);
      }, timeoutMilliseconds);
      channel.port1.onmessage = (event) => {
        clearTimeout(timer);
        channel.port1.close();
        const reported = event.data?.type === 'ledgerboard:build-info' ? event.data.build : null;
        const valid = reported
          && BuildInfo?.validateBuildInfo(reported).length === 0;
        resolve(valid ? BuildInfo.assertBuildInfo(reported) : null);
      };
      worker.postMessage({ type: 'ledgerboard:build-info' }, [channel.port2]);
    });
  }

  window.LedgerBoardPwa = Object.freeze({
    describeWorker,
    waitingWorker: () => (update.source === 'waiting' ? update.worker : null),
  });

  const manifestLink = document.querySelector('link[rel="manifest"]');
  navigator.serviceWorker.register(new URL('sw.js', manifestLink?.href || window.location.href)).then((registration) => {
    reportReloadedBuild(registration);
    if (registration.waiting && !update.failed) offerUpdate(registration.waiting, 'waiting');
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        const controller = navigator.serviceWorker.controller;
        if (worker.state === 'installed' && (registration.waiting === worker
          || (initialController && initialController !== worker)
          || (registration.active && registration.active !== worker)
          || (controller && controller !== worker))) {
          offerUpdate(worker, 'waiting');
        }
      });
    });
  }).catch(() => {
    offlineNotice.hidden = true;
  });

  render();

  function createNotice(message) {
    const notice = document.createElement('section');
    notice.className = 'ledgerboard-pwa-notice';
    const copy = document.createElement('p');
    copy.textContent = message ?? '';
    notice.append(copy);
    return notice;
  }

  function createWhatsNewLink(id) {
    const link = document.createElement('a');
    link.id = id;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.hidden = true;
    return link;
  }

  function createUpdateControls({ root, idPrefix, headingTag, primaryId, laterId }) {
    if (headingTag) {
      root.replaceChildren();
      const heading = document.createElement(headingTag);
      heading.id = `${idPrefix}Title`;
      heading.textContent = 'Update available';
      root.setAttribute('aria-labelledby', heading.id);
      root.append(heading);
    }
    const copy = document.createElement('p');
    copy.id = `${idPrefix}Copy`;
    const whatsNew = createWhatsNewLink(`${idPrefix}WhatsNew`);
    const status = document.createElement('p');
    status.id = `${idPrefix}Status`;
    status.className = 'ledgerboard-update-status';
    status.setAttribute('role', 'status');
    status.hidden = true;
    const actions = document.createElement('div');
    actions.className = headingTag ? 'ledgerboard-pwa-actions' : 'about-update-actions';
    let later = null;
    if (laterId) {
      later = document.createElement('button');
      later.id = laterId;
      later.type = 'button';
      later.className = 'is-secondary';
      later.textContent = 'Later';
      actions.append(later);
    }
    const primary = document.createElement('button');
    primary.id = primaryId;
    primary.type = 'button';
    if (!headingTag) primary.className = 'primary-button';
    primary.textContent = 'Reload to update';
    actions.append(primary);
    root.append(copy, whatsNew, status, actions);
    return { root, copy, whatsNew, status, primary, later };
  }
}());
