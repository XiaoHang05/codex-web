import {readShellSlots} from '../agent-shell.js';

const slots = readShellSlots(new URL('./antigravity.html', import.meta.url));

export function antigravityShell({mountPath = '/agy', apiPrefix = '/agy-api/v1',
  authStatusPath, managementPath, uploadsPicker = false, ...branding} = {}) {
  if (!authStatusPath) throw Error('Antigravity shell requires a session status path');
  return {
    id: 'antigravity', mountPath, name: 'Antigravity', title: 'Antigravity 网页版', monogram: 'A',
    logo: '/codex/adapters/antigravity/logo.svg',
    controller: '/codex/adapters/antigravity/app.js', slots,
    ...branding,
    settings: {apiPrefix, authStatusPath, managementPath, uploadsPicker},
  };
}
