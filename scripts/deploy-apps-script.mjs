import { readFile, appendFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));

export function readCredential(serialized, user) {
  let saved;
  try { saved = JSON.parse(serialized); } catch {
    throw new Error('CLASPRC_JSON must contain the complete JSON file created by clasp login.');
  }
  const credential = saved.tokens?.[user];
  if (!credential?.client_id || !credential.client_secret || !credential.refresh_token) {
    throw new Error(`Run clasp login --user ${user}, then update the CLASPRC_JSON repository secret.`);
  }
  return credential;
}

export function deploymentFromConfig(source) {
  const endpoint = source.match(/waitlistEndpoint\s*:\s*["']([^"']+)["']/)?.[1];
  const match = endpoint?.match(/^https:\/\/script\.google\.com\/macros\/s\/([\w-]+)\/exec$/);
  if (!match) throw new Error('config.js must contain the existing Apps Script /exec URL.');
  return { deploymentId: match[1], endpoint };
}

function editableFiles(files) {
  if (!Array.isArray(files)) throw new Error('Google returned no project files.');
  return files.map(({ name, type, source }) => ({ name, type, source }));
}

export function prepareContent(files, source) {
  new Script(source, { filename: 'google-apps-script.gs' });
  const content = editableFiles(files);
  const manifest = content.find((file) => file.name === 'appsscript' && file.type === 'JSON');
  if (!manifest) throw new Error('The remote project has no appsscript manifest.');
  JSON.parse(manifest.source);
  const candidates = content.filter((file) => file.type === 'SERVER_JS' && /\bfunction\s+doPost\s*\(/.test(file.source));
  if (candidates.length !== 1 || !/clubyclub/i.test(candidates[0].source)) {
    throw new Error('Could not identify exactly one Clubyclub backend file. No code was uploaded.');
  }
  const target = candidates[0];
  return {
    targetName: target.name,
    files: content.map((file) => file === target ? { ...file, source } : file),
  };
}

function fingerprint(files) {
  return JSON.stringify(editableFiles(files).sort((a, b) => a.name.localeCompare(b.name)));
}

export async function deploy({ config, endpointConfig, source, secret, mode = 'check', fetchImpl = fetch, revision = 'manual', log = console.log }) {
  if (!['check', 'deploy'].includes(mode)) throw new Error('Choose check or deploy.');
  if (!/^[\w-]+$/.test(config.scriptId || '')) throw new Error('The Script ID is missing or invalid.');
  if (!config.expectedEmail?.trim()) throw new Error('Set the APPS_SCRIPT_OWNER_EMAIL repository secret before connecting.');
  const { deploymentId, endpoint } = deploymentFromConfig(endpointConfig);
  const credential = readCredential(secret, config.authUser);
  const tokenResponse = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credential.client_id,
      client_secret: credential.client_secret,
      refresh_token: credential.refresh_token,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!tokenResponse.ok) throw new Error('Google authorization failed. Sign in with clasp again and replace CLASPRC_JSON.');
  const token = (await tokenResponse.json()).access_token;
  if (!token) throw new Error('Google did not return an access token.');

  async function request(url, method = 'GET', body) {
    const response = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      throw new Error(`Google API request failed (${response.status}). Check the signed-in account, Apps Script API setting, and project permissions.`);
    }
    return response.json();
  }

  const user = await request('https://www.googleapis.com/oauth2/v2/userinfo');
  if (user.email?.toLowerCase() !== config.expectedEmail?.toLowerCase()) {
    throw new Error('Authorize with the Google account configured in APPS_SCRIPT_OWNER_EMAIL. No code was uploaded.');
  }
  const base = `https://script.googleapis.com/v1/projects/${config.scriptId}`;
  const [content, current] = await Promise.all([
    request(`${base}/content`),
    request(`${base}/deployments/${deploymentId}`),
  ]);
  const webapp = current.entryPoints?.find((entry) => entry.entryPointType === 'WEB_APP');
  if (!webapp || webapp.webApp?.url !== endpoint || !current.deploymentConfig?.versionNumber) {
    throw new Error('The configured URL does not match an existing versioned web app in this project. No code was uploaded.');
  }
  const plan = prepareContent(content.files, source);
  log(`Connected to the expected Google account. Backend file: ${plan.targetName}. Current version: ${current.deploymentConfig.versionNumber}.`);
  if (mode === 'check') {
    log('Connection check passed. No code or deployments changed.');
    return { mode, versionNumber: current.deploymentConfig.versionNumber, endpoint };
  }

  const unchanged = await request(`${base}/content`);
  if (fingerprint(unchanged.files) !== fingerprint(content.files)) {
    throw new Error('The Apps Script editor changed during preparation. Run the deployment again.');
  }
  const previous = await request(`${base}/content?versionNumber=${current.deploymentConfig.versionNumber}`);
  if (fingerprint(previous.files) !== fingerprint(content.files)) {
    const backup = await request(`${base}/versions`, 'POST', { description: 'Backup before GitHub deployment' });
    log(`Saved the previous editor contents as version ${backup.versionNumber}.`);
  }
  await request(`${base}/content`, 'PUT', { files: plan.files });
  const version = await request(`${base}/versions`, 'POST', { description: `GitHub ${revision.slice(0, 12)}` });
  if (!Number.isInteger(version.versionNumber)) throw new Error('Google did not create a version. The live deployment was not changed.');
  const deploymentConfig = {
    scriptId: config.scriptId,
    manifestFileName: current.deploymentConfig.manifestFileName || 'appsscript',
    description: `Clubyclub GitHub ${revision.slice(0, 12)}`,
    versionNumber: version.versionNumber,
  };
  await request(`${base}/deployments/${deploymentId}`, 'PUT', { deploymentConfig });
  const verified = await request(`${base}/deployments/${deploymentId}`);
  if (verified.deploymentConfig?.versionNumber !== version.versionNumber) {
    throw new Error('Deployment verification failed. Check Manage deployments before retrying.');
  }
  log(`Deployed version ${version.versionNumber}. Previous live version: ${current.deploymentConfig.versionNumber}. URL: ${endpoint}`);
  return { mode, versionNumber: version.versionNumber, previousVersion: current.deploymentConfig.versionNumber, endpoint };
}

async function main() {
  const [config, endpointConfig, source] = await Promise.all([
    readFile(path.join(root, 'apps-script.deploy.json'), 'utf8').then(JSON.parse),
    readFile(path.join(root, 'config.js'), 'utf8'),
    readFile(path.join(root, 'google-apps-script.gs'), 'utf8'),
  ]);
  const result = await deploy({
    config: { ...config, expectedEmail: process.env.APPS_SCRIPT_OWNER_EMAIL?.trim() }, endpointConfig, source,
    secret: process.env.CLASPRC_JSON || '',
    mode: process.argv[2] || 'check',
    revision: process.env.GITHUB_SHA || 'manual',
  });
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY,
      `Apps Script ${result.mode === 'deploy' ? 'deployed' : 'connection verified'}: version ${result.versionNumber}.\n\nLive URL: ${result.endpoint}\n`);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
