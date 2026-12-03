import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createReleaseAssets} from './release-assets.js';

export const agentShellVersion = 1;
const directory = fileURLToPath(new URL('../public/codex/', import.meta.url));
const template = fs.readFileSync(new URL('../public/codex/index.html', import.meta.url), 'utf8');
const slotPattern = /<!-- agent:([a-z-]+) -->([\s\S]*?)<!-- \/agent:\1 -->/g;
const defaults = Object.fromEntries([...template.matchAll(slotPattern)].map(([, key, html]) => [key, html]));
const engineControls = ['new-action','thread-actions','composer-actions','composer-models','turn-actions','column-handles','settings'];

export const codexShell = Object.freeze({
  id: 'codex', mountPath: '/codex', name: 'Codex', title: 'Codex · Codex Web', monogram: 'C',
  logo: '/codex/icons/codex-v1-180.png', icon: '/codex/icons/codex-v1-32.png',
  manifest: '/codex/icons/codex-v1.webmanifest', controller: '/codex/app.js',
  slots: Object.freeze(Object.fromEntries(engineControls.map(key => [key, defaults[key]]))),
});

export function readShellSlots(url) {
  return Object.fromEntries([...fs.readFileSync(url, 'utf8').matchAll(slotPattern)].map(([, key, html]) => [key, html]));
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
function localURL(value) {
  if (typeof value !== 'string' || !/^\/(?!\/)[^\\\s<>"']*$/.test(value)) throw Error('Agent shell links must use local paths');
  return value;
}

export function renderAgentShell(profile) {
  const {id, mountPath, name, title = name, monogram = name?.[0], logo, icon = logo, manifest,
    controller, home = '/', slots = {}, settings = {}} = profile;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(id) || !/^\/[a-z][a-z0-9-]*$/.test(mountPath) || !name) throw Error('Invalid Agent shell profile');
  for (const key of Object.keys(slots)) if (!Object.hasOwn(defaults, key)) throw Error('Unknown Agent shell slot: '+key);
  const values = {
    ID:id, NAME:name, TITLE:title, MONOGRAM:monogram, MOUNT:mountPath+'/', HOME:localURL(home),
    LOGO:localURL(logo), ICON:localURL(icon), CONTROLLER:localURL(controller), CONFIG:JSON.stringify(settings),
  };
  const manifestLink = manifest ? `<link rel="manifest" href="${escapeHtml(localURL(manifest))}">` : '';
  return template.replace(slotPattern, (_, key, content) => slots[key] ?? (engineControls.includes(key) ? '' : content))
    .replace(/@@([A-Z]+)@@/g, (_, key) => key==='MANIFEST' ? manifestLink : escapeHtml(values[key]));
}

export function createAgentShellAssets(profile, version) {
  return createReleaseAssets(directory, version, {mountPath:profile.mountPath, index:renderAgentShell(profile)});
}
