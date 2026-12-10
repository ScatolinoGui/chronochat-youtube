/**
 * Cross-browser WebExtension API adapter for Chromium (chrome) and Firefox (browser).
 * Normalizes Promise/callback return values across storage, runtime, tabs, and i18n.
 */

export const extApi = globalThis.browser ?? globalThis.chrome ?? null;

export function getExtensionUrl(resourcePath) {
  if (extApi?.runtime?.getURL) {
    return extApi.runtime.getURL(resourcePath);
  }
  return resourcePath;
}

export function getManifestVersion(fallback = '3.0.0') {
  try {
    return extApi?.runtime?.getManifest?.()?.version || fallback;
  } catch {
    return fallback;
  }
}

export function getUiLanguage() {
  try {
    return extApi?.i18n?.getUILanguage?.() || '';
  } catch {
    return '';
  }
}

export function openOptionsPage() {
  return extApi?.runtime?.openOptionsPage?.();
}

export function hasStorageArea(areaName) {
  return Boolean(extApi?.storage?.[areaName]);
}

function callPromiseOrCallback(fn, ctx, ...args) {
  return new Promise((resolve, reject) => {
    try {
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        const lastErr = extApi?.runtime?.lastError;
        if (lastErr) {
          reject(new Error(lastErr.message || String(lastErr)));
          return;
        }
        resolve(res);
      };

      const maybePromise = fn.call(ctx, ...args, done);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          (val) => {
            if (settled) return;
            settled = true;
            resolve(val);
          },
          (err) => {
            if (settled) return;
            settled = true;
            reject(err);
          }
        );
      }
    } catch (err) {
      reject(err);
    }
  });
}

export function storageGet(areaName, key) {
  const area = extApi?.storage?.[areaName];
  if (!area) return Promise.resolve({});
  // Modern Chrome & Firefox both return a Promise when no callback is passed.
  try {
    const res = area.get(key);
    if (res && typeof res.then === 'function') {
      return res;
    }
  } catch {
    // Fall back to callback style if required.
  }
  return callPromiseOrCallback(area.get, area, key);
}

export function storageSet(areaName, payload) {
  const area = extApi?.storage?.[areaName];
  if (!area) return Promise.resolve();
  try {
    const res = area.set(payload);
    if (res && typeof res.then === 'function') {
      return res;
    }
  } catch {
    // Fall back to callback style if required.
  }
  return callPromiseOrCallback(area.set, area, payload);
}

export function addStorageListener(listener) {
  if (!extApi?.storage?.onChanged) return () => {};
  extApi.storage.onChanged.addListener(listener);
  return () => extApi.storage.onChanged.removeListener(listener);
}

export function addRuntimeMessageListener(listener) {
  if (!extApi?.runtime?.onMessage) return () => {};
  extApi.runtime.onMessage.addListener(listener);
  return () => extApi.runtime.onMessage.removeListener(listener);
}

export function queryTabs(queryInfo) {
  if (!extApi?.tabs?.query) return Promise.resolve([]);
  try {
    const res = extApi.tabs.query(queryInfo);
    if (res && typeof res.then === 'function') return res;
  } catch {
    // Fall back to callback style.
  }
  return callPromiseOrCallback(extApi.tabs.query, extApi.tabs, queryInfo);
}

export function sendTabMessage(tabId, message) {
  if (!extApi?.tabs?.sendMessage) return Promise.resolve(null);
  try {
    const res = extApi.tabs.sendMessage(tabId, message);
    if (res && typeof res.then === 'function') return res;
  } catch {
    // Fall back to callback style.
  }
  return callPromiseOrCallback(extApi.tabs.sendMessage, extApi.tabs, tabId, message);
}

export function createTab(createProperties) {
  if (!extApi?.tabs?.create) return Promise.resolve(null);
  try {
    const res = extApi.tabs.create(createProperties);
    if (res && typeof res.then === 'function') return res;
  } catch {
    // Fall back to callback style.
  }
  return callPromiseOrCallback(extApi.tabs.create, extApi.tabs, createProperties);
}

export async function requestOptionalHostPermissions(origins) {
  if (!extApi?.permissions?.request || !Array.isArray(origins) || origins.length === 0) {
    return true;
  }
  try {
    const res = extApi.permissions.request({ origins });
    if (res && typeof res.then === 'function') {
      return Boolean(await res);
    }
    return Boolean(await callPromiseOrCallback(extApi.permissions.request, extApi.permissions, { origins }));
  } catch {
    return false;
  }
}
