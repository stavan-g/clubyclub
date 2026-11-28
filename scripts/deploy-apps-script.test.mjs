import test from 'node:test';
import assert from 'node:assert/strict';
import { deploy, prepareContent, readCredential } from './deploy-apps-script.mjs';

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
      }
      result = {
        deploymentConfig: { versionNumber: version, manifestFileName: 'appsscript' },
        entryPoints: [{ entryPointType: 'WEB_APP', webApp: { url: options.endpoint || endpoint } }],
      };
    } else throw new Error(`Unexpected test request: ${method} ${url}`);
    return { ok: true, json: async () => structuredClone(result) };
  };
  return { calls, fetchImpl, run: (mode = 'deploy') => deploy({ config, endpointConfig, source, secret, mode, fetchImpl, log: () => {} }) };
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
  await assert.rejects(h.run(), /Google API request failed \(403\)/);
});
