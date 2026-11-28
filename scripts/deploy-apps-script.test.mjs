import test from 'node:test';
import assert from 'node:assert/strict';
import { deploy, prepareContent, readCredential, requestGoogleJson } from './deploy-apps-script.mjs';

const config = { scriptId: 'test-script', authUser: 'clubyclub', expectedEmail: 'owner@example.com' };
const endpoint = 'https://script.google.com/macros/s/test-deployment/exec';
const endpointConfig = `window.CLUBYCLUB_CONFIG = { waitlistEndpoint: "${endpoint}" };`;
const source = 'function doPost() { return "clubyclub upgraded"; }';
const secret = JSON.stringify({ tokens: { clubyclub: { client_id: 'fake-client', client_secret: 'fake-secret', refresh_token: 'fake-refresh' } } });
const files = [
  { name: 'appsscript', type: 'JSON', source: '{"timeZone":"America/Los_Angeles","runtimeVersion":"V8","oauthScopes":["existing-scope"]}' },
  { name: 'Code', type: 'SERVER_JS', source: 'function doPost() { return "clubyclub original"; }', functionSet: {} },
  { name: 'Helper', type: 'SERVER_JS', source: 'function helper() { return 42; }' },
];

function harness(options = {}) {
  const calls = [];
  let head = structuredClone(options.files || files);
  let version = 7;
  let nextVersion = 8;
  let contentReads = 0;
  let staleReads = options.staleVerificationReads || 0;
  let published = false;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET';
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    let result;
    if (url.endsWith('/token')) result = { access_token: 'fake-access-token' };
    else if (url.endsWith('/userinfo')) result = { email: options.email || config.expectedEmail };
    else if (url.endsWith('/content?versionNumber=7')) result = { files: options.deployedFiles || files };
    else if (url.endsWith('/content') && method === 'GET') {
      contentReads += 1;
      result = { files: options.concurrentChange && contentReads === 2 ? [...head, { name: 'New', type: 'SERVER_JS', source: '' }] : head };
    } else if (url.endsWith('/content') && method === 'PUT') {
      head = body.files;
      result = { files: head };
    } else if (url.endsWith('/versions') && method === 'POST') result = { versionNumber: nextVersion++ };
    else if (url.endsWith('/deployments/test-deployment')) {
      if (method === 'PUT') {
        if (options.failDeployment) return { ok: false, status: 403, json: async () => ({}) };
        version = body.deploymentConfig.versionNumber;
        published = true;
        if (options.ambiguousDeployment) return { ok: false, status: 503, json: async () => ({}) };
      }
      result = {
        deploymentConfig: { versionNumber: method === 'GET' && published && staleReads-- > 0 ? 7 : version, manifestFileName: 'appsscript' },
        entryPoints: [{ entryPointType: 'WEB_APP', webApp: { url: options.endpoint || endpoint } }],
      };
    } else throw new Error(`Unexpected test request: ${method} ${url}`);
    return { ok: true, json: async () => structuredClone(result) };
  };
  return { calls, fetchImpl, run: (mode = 'deploy') => deploy({ config, endpointConfig, source, secret, mode, fetchImpl, log: () => {}, wait: async () => {}, random: () => 0 }) };
}

test('check authenticates the owner and reads the project without writing', async () => {
  const h = harness();
  assert.equal((await h.run('check')).versionNumber, 7);
  assert.deepEqual(h.calls.filter((call) => call.method !== 'GET').map((call) => call.url), ['https://oauth2.googleapis.com/token']);
});

test('deployment replaces only the backend and keeps its name, manifest and helper files', async () => {
  const h = harness();
  const result = await h.run();
  assert.equal(result.previousVersion, 7);
  assert.equal(result.versionNumber, 8);
  const uploaded = h.calls.find((call) => call.method === 'PUT' && call.url.endsWith('/content')).body.files;
  assert.deepEqual(uploaded[0], files[0]);
  assert.deepEqual(uploaded[1], { name: 'Code', type: 'SERVER_JS', source });
  assert.deepEqual(uploaded[2], files[2]);
  assert.equal(h.calls.filter((call) => call.url.endsWith('/versions')).length, 1);
  assert.equal(h.calls.find((call) => call.method === 'PUT' && call.url.includes('/deployments/')).body.deploymentConfig.versionNumber, 8);
});

test('unpublished editor contents are backed up before the upload', async () => {
  const modified = structuredClone(files);
  modified[2].source = 'function helper() { return 43; }';
  const h = harness({ files: modified });
  assert.equal((await h.run()).versionNumber, 9);
  const writes = h.calls.filter((call) => call.method !== 'GET' && !call.url.endsWith('/token'));
  assert.match(writes[0].url, /\/versions$/);
  assert.equal(writes[0].body.description, 'Backup before GitHub deployment');
  assert.match(writes[1].url, /\/content$/);
});

test('a different Google account cannot upload code', async () => {
  const h = harness({ email: 'different@example.com' });
  await assert.rejects(h.run(), /Google account configured in APPS_SCRIPT_OWNER_EMAIL/);
  assert.equal(h.calls.some((call) => call.method === 'PUT'), false);
});

test('a deployment URL from a different project cannot be replaced', async () => {
  const h = harness({ endpoint: 'https://script.google.com/macros/s/other/exec' });
  await assert.rejects(h.run(), /does not match/);
  assert.equal(h.calls.some((call) => call.method === 'PUT'), false);
});

test('concurrent editor changes stop the upload', async () => {
  const h = harness({ concurrentChange: true });
  await assert.rejects(h.run(), /editor changed/);
  assert.equal(h.calls.some((call) => call.method === 'PUT'), false);
});

test('ambiguous backend files are rejected', () => {
  assert.throws(() => prepareContent([...files, { ...files[1], name: 'AnotherBackend' }], source), /exactly one/);
});

test('credentials must include a refresh token for the named account', () => {
  assert.throws(() => readCredential('{}', 'clubyclub'), /clasp login/);
  assert.throws(() => readCredential('not-json', 'clubyclub'), /complete JSON/);
});

test('deployment API failures cannot be reported as success', async () => {
  const h = harness({ failDeployment: true });
  await assert.rejects(h.run(), /Update live deployment failed \(HTTP 403\)/);
});

test('temporary read failures retry with increasing delays and then succeed', async () => {
  const pauses = [];
  let attempts = 0;
  const result = await requestGoogleJson('https://script.googleapis.com/test', {}, {
    operation: 'Read project files',
    fetchImpl: async () => ++attempts < 3 ? { ok: false, status: 503 } : { ok: true, json: async () => ({ ready: true }) },
    wait: async (ms) => pauses.push(ms), random: () => 0, log: () => {},
  });
  assert.deepEqual(result, { ready: true });
  assert.deepEqual(pauses, [1000, 2000]);
  assert.equal(attempts, 3);
});

test('persistent server failures stop after five attempts without revealing raw responses', async () => {
  const logs = [];
  let attempts = 0;
  await assert.rejects(requestGoogleJson('https://script.googleapis.com/test', {}, {
    operation: 'Read project files',
    fetchImpl: async () => { attempts++; return { ok: false, status: 503, json: async () => ({ error: { status: 'UNAVAILABLE', message: 'private-detail-fake-token' } }) }; },
    wait: async () => {}, random: () => 0, log: (value) => logs.push(value),
  }), (error) => {
    assert.match(error.message, /Read project files failed \(HTTP 503 UNAVAILABLE\) after 5/);
    assert.equal(error.message.includes('private-detail-fake-token'), false);
    return true;
  });
  assert.equal(attempts, 5);
  assert.equal(logs.join('').includes('private-detail-fake-token'), false);
});

test('permission errors are not retried', async () => {
  let attempts = 0;
  await assert.rejects(requestGoogleJson('https://script.googleapis.com/test', {}, {
    fetchImpl: async () => { attempts++; return { ok: false, status: 403, json: async () => ({ error: { details: [{ reason: 'SERVICE_DISABLED' }] } }) }; },
    wait: async () => assert.fail('A permissions failure must not retry'),
  }), /Enable the named API/);
  assert.equal(attempts, 1);
});

test('rate limiting waits at least thirty seconds before retrying', async () => {
  const pauses = [];
  let attempts = 0;
  await requestGoogleJson('https://script.googleapis.com/test', {}, {
    fetchImpl: async () => ++attempts === 1 ? { ok: false, status: 429 } : { ok: true, json: async () => ({}) },
    wait: async (ms) => pauses.push(ms), random: () => 0, log: () => {},
  });
  assert.deepEqual(pauses, [30000]);
});

test('write requests are not replayed after an ambiguous server failure', async () => {
  for (const method of ['POST', 'PUT']) {
    let attempts = 0;
    await assert.rejects(requestGoogleJson('https://script.googleapis.com/test', { method }, {
      operation: 'Write backend version',
      fetchImpl: async () => { attempts++; return { ok: false, status: 503, json: async () => ({}) }; },
      wait: async () => assert.fail('A write must not be replayed'),
    }), /after 1 attempt/);
    assert.equal(attempts, 1);
  }
});

test('network errors retry reads but not writes', async () => {
  let attempts = 0;
  await requestGoogleJson('https://script.googleapis.com/test', {}, {
    fetchImpl: async () => { if (++attempts === 1) throw new Error('private transport detail'); return { ok: true, json: async () => ({}) }; },
    wait: async () => {}, random: () => 0, log: () => {},
  });
  assert.equal(attempts, 2);
  await assert.rejects(requestGoogleJson('https://script.googleapis.com/test', { method: 'POST' }, {
    fetchImpl: async () => { throw new Error('private transport detail'); },
  }), /network request failed after 1/);
});

test('connection check recovers from a temporary identity-service failure without any project writes', async () => {
  const h = harness();
  let failed = false;
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/userinfo') && !failed) { failed = true; return { ok: false, status: 503 }; }
    return h.fetchImpl(url, options);
  };
  const result = await deploy({ config, endpointConfig, source, secret, mode: 'check', fetchImpl, wait: async () => {}, random: () => 0, log: () => {} });
  assert.equal(result.mode, 'check');
  assert.equal(h.calls.some((call) => call.method === 'PUT' || call.url.endsWith('/versions')), false);
});

test('publication verification tolerates delayed version visibility', async () => {
  const h = harness({ staleVerificationReads: 2 });
  assert.equal((await h.run()).versionNumber, 8);
  assert.equal(h.calls.filter((call) => call.method === 'PUT' && call.url.includes('/deployments/')).length, 1);
});

test('a server error after publication is reconciled without replaying the deployment write', async () => {
  const h = harness({ ambiguousDeployment: true });
  assert.equal((await h.run()).versionNumber, 8);
  assert.equal(h.calls.filter((call) => call.method === 'PUT' && call.url.includes('/deployments/')).length, 1);
});

test('a deployment that never reports the new version cannot pass verification', async () => {
  const h = harness({ staleVerificationReads: 10 });
  await assert.rejects(h.run(), /did not observe version 8/);
});
