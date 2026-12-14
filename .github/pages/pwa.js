(function configureInstallablePagesApp() {
  'use strict';

  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;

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

  const updateNotice = createNotice(
    'A new LedgerBoard app version is ready. Save any pending changes before applying the update.',
  );
  updateNotice.id = 'ledgerboardUpdateNotice';
  updateNotice.hidden = true;
  const updateButton = document.createElement('button');
  updateButton.id = 'ledgerboardUpdateButton';
  updateButton.type = 'button';
  updateButton.textContent = 'Reload after saving';
  updateNotice.append(updateButton);
  notices.append(updateNotice);

  const offlineNotice = createNotice(
    'Offline. The installed LedgerBoard app shell is available; local Markdown files stay on this device.',
  );
  offlineNotice.id = 'ledgerboardOfflineNotice';
  offlineNotice.hidden = navigator.onLine;
  notices.append(offlineNotice);
  const build = window.LedgerBoardBuildInfo?.current ?? null;
  if (build?.channel === 'preview') {
    const previewNotice = createNotice(
      `Preview build ${window.LedgerBoardBuildInfo.shortRevision(build.revision)}. `
        + 'This is not a published LedgerBoard release.',
    );
    previewNotice.id = 'ledgerboardPreviewNotice';
    notices.append(previewNotice);
  }
  document.body.append(notices);

  let deferredInstallPrompt = null;
  let waitingWorker = null;
  const hadControllerAtLoad = Boolean(navigator.serviceWorker.controller);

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
  });
  window.addEventListener('offline', () => {
    offlineNotice.hidden = false;
  });

  function showUpdate(worker) {
    waitingWorker = worker;
    updateNotice.hidden = false;
  }

  const updateCopy = updateNotice.querySelector('p');
  let reloadPending = false;

  function hasUnsavedDrawWork() {
    return window.LedgerBoardDrawHost?.current?.hasUnsavedWork?.() === true;
  }

  updateButton.addEventListener('click', () => {
    if (hasUnsavedDrawWork()) {
      updateCopy.textContent = 'Save or download your decision note first. The update reloads this page, and unsaved note edits would be lost.';
      return;
    }
    if (reloadPending) {
      window.location.reload();
      return;
    }
    waitingWorker?.postMessage('SKIP_WAITING');
  });

  window.addEventListener('ledgerboard-pwa-update-available', (event) => {
    showUpdate(event.detail?.worker ?? waitingWorker);
  });

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadControllerAtLoad) return;
    if (hasUnsavedDrawWork()) {
      reloadPending = true;
      waitingWorker = null;
      updateNotice.hidden = false;
      return;
    }
    window.location.reload();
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
          && window.LedgerBoardBuildInfo?.validateBuildInfo(reported).length === 0;
        resolve(valid ? window.LedgerBoardBuildInfo.assertBuildInfo(reported) : null);
      };
      worker.postMessage({ type: 'ledgerboard:build-info' }, [channel.port2]);
    });
  }

  window.LedgerBoardPwa = Object.freeze({
    describeWorker,
    waitingWorker: () => waitingWorker,
  });

  const manifestLink = document.querySelector('link[rel="manifest"]');
  navigator.serviceWorker.register(new URL('sw.js', manifestLink?.href || window.location.href)).then((registration) => {
    if (registration.waiting) showUpdate(registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          showUpdate(worker);
        }
      });
    });
  }).catch(() => {
    offlineNotice.hidden = true;
  });

  function createNotice(message) {
    const notice = document.createElement('section');
    notice.className = 'ledgerboard-pwa-notice';
    const copy = document.createElement('p');
    copy.textContent = message;
    notice.append(copy);
    return notice;
  }
}());
