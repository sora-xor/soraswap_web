(() => {
  const entry = document.currentScript?.dataset.soraswapEntry;
  const showError = (message) => {
    document.documentElement.dataset.soraswapBoot = 'failed';
    const status = document.querySelector('.ipfs-boot__status');
    if (status) status.textContent = message;
  };
  if (!entry) {
    showError('The SoraSwap interface bundle is missing.');
    return;
  }
  const script = document.createElement('script');
  script.type = 'module';
  script.crossOrigin = 'anonymous';
  script.src = entry;
  script.addEventListener('error', () => showError('Unable to load the SoraSwap interface bundle.'));
  document.head.appendChild(script);
})();
