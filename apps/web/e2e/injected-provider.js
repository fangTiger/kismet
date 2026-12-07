function installWallet({ selectedAddress, chainId }) {
  const listeners = new Map();
  const emit = (event, ...args) => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
  };
  const provider = {
    chainId,
    selectedAddress: null,
    isConnected: () => true,
    on(event, listener) {
      const handlers = listeners.get(event) ?? new Set();
      handlers.add(listener);
      listeners.set(event, handlers);
      return provider;
    },
    removeListener(event, listener) {
      listeners.get(event)?.delete(listener);
      return provider;
    },
    async request({ method, params }) {
      const { result, error } = await window.__kismetWalletRequest(
        method,
        params,
      );
      if (error)
        throw Object.assign(new Error(error.message), { code: error.code });
      if (
        method === 'eth_requestAccounts' ||
        method === 'wallet_requestPermissions'
      ) {
        const alreadyConnected = Boolean(provider.selectedAddress);
        provider.selectedAddress = selectedAddress;
        if (!alreadyConnected)
          queueMicrotask(() => emit('accountsChanged', [selectedAddress]));
      }
      if (
        method === 'wallet_switchEthereumChain' ||
        method === 'wallet_addEthereumChain'
      ) {
        queueMicrotask(() => emit('chainChanged', chainId));
      }
      return result;
    },
  };
  Object.defineProperty(window, 'ethereum', {
    value: provider,
    configurable: true,
  });
  const detail = Object.freeze({
    info: {
      uuid: '78a1adee-d07e-45d5-9d56-5ba9b1b8df35',
      name: 'Kismet E2E',
      icon: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="32" height="32"%3E%3Crect width="32" height="32" fill="%23176349"/%3E%3C/svg%3E',
      rdns: 'test.kismet.wallet',
    },
    provider,
  });
  const announce = () =>
    window.dispatchEvent(
      new CustomEvent('eip6963:announceProvider', { detail }),
    );
  window.addEventListener('eip6963:requestProvider', announce);
  announce();
}
