import assert from 'node:assert/strict';
import test from 'node:test';
import {renderAgentShell,codexShell} from '../src/agent-shell.js';
import {antigravityShell} from '../src/profiles/antigravity.js';

test('Agent profiles share the chat scaffold and can replace branding without inheriting Codex controls', () => {
  const defaultPage = renderAgentShell(codexShell);
  const custom = renderAgentShell({
    id:'example', mountPath:'/example', name:'Example & Co.', title:'<Example>',
    logo:'/example-logo.svg', controller:'/example-client.js',
    slots:{'composer-models':'<select id="custom-model"></select>'},
    settings:{apiPrefix:'/example-api/v1'},
  });
  for (const id of ['sidebar','sidebar-scrim','search','messages','input','send']) {
    assert.ok(defaultPage.includes(`id="${id}"`));
    assert.ok(custom.includes(`id="${id}"`));
  }
  assert.match(defaultPage, /登录 ChatGPT 账号/);
  assert.match(custom, /<title>&lt;Example&gt;<\/title>/);
  assert.match(custom, /href="\/example\/".*src="\/example-logo.svg"/);
  assert.match(custom, /id="custom-model"/);
  assert.doesNotMatch(custom, /Codex|ChatGPT|id="steer"|@@[A-Z]+@@/);
  assert.throws(() => renderAgentShell({...codexShell, logo:'//example.invalid/logo.png'}), /local paths/);
});

test('Antigravity exposes its adapter controls and the host can override its branding and routes', () => {
  const page = renderAgentShell(antigravityShell({
    authStatusPath:'/auth/status', apiPrefix:'/other-api/v1', logo:'/brand.svg',
  }));
  assert.match(page, /data-agent="antigravity"/);
  assert.match(page, /src="\/brand\.svg"/);
  assert.match(page, /id="composer-engine"/);
  assert.match(page, /id="provider-form"/);
  assert.match(page, /&quot;apiPrefix&quot;:&quot;\/other-api\/v1&quot;/);
  assert.doesNotMatch(page, /登录 ChatGPT 账号/);
});
