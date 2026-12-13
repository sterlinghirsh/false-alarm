// @vitest-environment node
import {afterEach, expect, it, vi} from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it('unregisters a stale worker when its script has no content type', async () => {
  const window = new EventTarget();
  const {promise: reloaded, resolve: reload} = Promise.withResolvers();
  window.location = {hostname: 'localhost', origin: 'http://localhost', href: 'http://localhost/', reload};
  const unregister = vi.fn(async () => true);
  vi.stubGlobal('window', window);
  vi.stubGlobal('navigator', {serviceWorker: {ready: Promise.resolve({unregister})}});
  vi.stubGlobal('fetch', vi.fn(async () => new Response()));
  vi.stubEnv('PROD', true);

  const {default: register} = await import('../registerServiceWorker.js');
  register();
  window.dispatchEvent(new Event('load'));

  await reloaded;
  expect(unregister).toHaveBeenCalledOnce();
});

it('handles an update notification when the installing worker has gone away', async () => {
  const window = new EventTarget();
  window.location = {hostname: 'example.test', origin: 'https://example.test', href: 'https://example.test/'};
  const {promise: updateFound, resolve: setUpdateFound} = Promise.withResolvers();
  const registration = {installing: null, set onupdatefound(callback) { setUpdateFound(callback); }};
  vi.stubGlobal('window', window);
  vi.stubGlobal('navigator', {serviceWorker: {register: async () => registration}});
  vi.stubEnv('PROD', true);

  const {default: register} = await import('../registerServiceWorker.js');
  register();
  window.dispatchEvent(new Event('load'));

  const update = await updateFound;
  expect(() => update()).not.toThrow();
});
