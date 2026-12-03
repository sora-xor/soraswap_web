(() => {
  const currentScript = document.currentScript;
  const entrySrc = currentScript?.dataset.soraswapEntry || '';
  const reloadKey = 'soraswap:stale-ipfs-service-worker-cleared';

  const setStatus = (message) => {
    const status = document.querySelector('.ipfs-boot__status');
    if (status) status.textContent = message;
  };

  const showBootFailure = (message) => {
    document.documentElement.dataset.soraswapBoot = 'failed';
    setStatus(message);
  };

  const loadInterface = () => {
    if (!entrySrc) {
      showBootFailure('SoraSwap interface bundle was not found in this IPFS build.');
      return;
    }

    const script = document.createElement('script');
    script.type = 'module';
    script.crossOrigin = 'anonymous';
    script.src = entrySrc;
    script.addEventListener('error', () => {
      showBootFailure('Unable to load the SoraSwap interface bundle from IPFS.');
    });
    document.head.appendChild(script);
  };

  const wasReloadedForWorker = () => {
    try {
      const alreadyReloaded = sessionStorage.getItem(reloadKey) === '1';
      sessionStorage.setItem(reloadKey, '1');
      return alreadyReloaded;
    } catch {
      return false;
    }
  };

  const resetStaleServiceWorker = async () => {
    document.title = 'SoraSwap';

    if (!('serviceWorker' in navigator)) {
      loadInterface();
      return;
    }

    const hasController = Boolean(navigator.serviceWorker.controller);

    if (!hasController) {
      loadInterface();
      navigator.serviceWorker
        .getRegistrations()
        .then((registrations) =>
          Promise.all(registrations.map((registration) => registration.unregister()))
        )
        .catch(() => undefined);
      return;
    }

    const registrations = await navigator.serviceWorker.getRegistrations();

    if (!registrations.length && !hasController) {
      loadInterface();
      return;
    }

    setStatus('Refreshing the SoraSwap IPFS gateway session.');
    await Promise.all(registrations.map((registration) => registration.unregister()));

    if (!wasReloadedForWorker()) {
      window.location.reload();
      return;
    }

    loadInterface();
  };

  window.addEventListener('error', () => {
    showBootFailure('Unable to start the SoraSwap testnet interface.');
  });
  window.addEventListener('unhandledrejection', () => {
    showBootFailure('Unable to start the SoraSwap testnet interface.');
  });

  void resetStaleServiceWorker().catch(() => {
    showBootFailure('Unable to prepare the SoraSwap IPFS gateway session.');
  });
})();
