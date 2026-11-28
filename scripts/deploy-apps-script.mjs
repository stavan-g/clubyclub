import { readFile, appendFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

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

function errorHint(status, payload) {
  const reasons = (payload?.error?.details || []).map((detail) => detail.reason);
  if (payload?.error === 'invalid_grant') return 'Google authorization expired or was revoked. Sign in with clasp again and update CLASPRC_JSON.';
  if (status === 401) return 'Google authorization was rejected. Sign in with clasp again and update CLASPRC_JSON.';
  if (status === 403 && reasons.includes('SERVICE_DISABLED')) return 'Enable the named API in the OAuth client Google Cloud project and the Apps Script API user setting.';
  if (status === 403 && reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT')) return 'The Google authorization is missing a required scope. Sign in with clasp again and replace CLASPRC_JSON.';
  if (status === 403) return 'Google denied access. Check the authorized account, API enablement, and project permissions.';
  if (status === 404) return 'The configured script or deployment was not found for this Google account.';
  if (status === 429) return 'Google is rate limiting requests. Wait before running the connection check again.';
  if (status >= 500) return 'Google returned a server error. This does not establish an account or permissions problem.';
  return 'Google rejected the request. Check the operation and status above.';
}

export async function requestGoogleJson(url, options = {}, {
  operation = 'Google API request', fetchImpl = fetch, log = console.log,
  wait = delay, random = Math.random, retryable = (options.method || 'GET') === 'GET',
} = {}) {
  const maxAttempts = retryable ? 5 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(30000) });
    } catch {
      if (attempt === maxAttempts) {
        const error = new Error(`${operation}: network request failed after ${attempt} attempt(s).`);
        error.networkFailure = true;
        throw error;
      }
      const pause = 1000 * 2 ** (attempt - 1) + Math.floor(random() * 250);
      log(`${operation}: network request failed; retrying in ${pause} ms (${attempt}/${maxAttempts}).`);
      await wait(pause);
      continue;
    }
    if (response.ok) return response.json();
    const transient = [408, 429, 500, 502, 503, 504].includes(response.status);
    if (transient && attempt < maxAttempts) {
      const minimum = response.status === 429 ? 30000 : 1000;
      const retryAfter = Number(response.headers?.get?.('retry-after')) || 0;
      const pause = Math.min(60000, Math.max(minimum * 2 ** (attempt - 1), retryAfter * 1000) + Math.floor(random() * 250));
      log(`${operation}: HTTP ${response.status}; retrying in ${pause} ms (${attempt}/${maxAttempts}).`);
      await wait(pause);
      continue;
    }
    let payload;
    try { payload = await response.json(); } catch { /* Some Google errors are HTML. */ }
    // Do not print Google's raw response, credentials, request headers, or account email.
    const canonical = String(payload?.error?.status || '');
    const code = /^[A-Z_]{3,40}$/.test(canonical) ? ` ${canonical}` : '';
    const error = new Error(`${operation} failed (HTTP ${response.status}${code}) after ${attempt} attempt(s). ${errorHint(response.status, payload)}`);
    error.status = response.status;
    throw error;
  }
}

export async function deploy({ config, endpointConfig, source, secret, mode = 'check', fetchImpl = fetch, revision = 'manual', log = console.log, wait = delay, random = Math.random }) {
  if (!['check', 'deploy'].includes(mode)) throw new Error('Choose check or deploy.');
  if (!/^[\w-]+$/.test(config.scriptId || '')) throw new Error('The Script ID is missing or invalid.');
  if (!config.expectedEmail?.trim()) throw new Error('Set the APPS_SCRIPT_OWNER_EMAIL repository secret before connecting.');
  const { deploymentId, endpoint } = deploymentFromConfig(endpointConfig);
  const credential = readCredential(secret, config.authUser);
  const tokenResult = await requestGoogleJson('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credential.client_id,
      client_secret: credential.client_secret,
      refresh_token: credential.refresh_token,
      grant_type: 'refresh_token',
    }),
  }, { operation: 'Refresh Google authorization', fetchImpl, log, wait, random, retryable: true });
  const token = tokenResult.access_token;
  if (!token) throw new Error('Google did not return an access token.');

  async function request(url, method = 'GET', body, operation = 'Google API request') {
    return requestGoogleJson(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, { operation, fetchImpl, log, wait, random });
  }

  const user = await request('https://www.googleapis.com/oauth2/v2/userinfo', 'GET', undefined, 'Verify authorized Google account');
  if (user.email?.toLowerCase() !== config.expectedEmail?.toLowerCase()) {
    throw new Error('Authorize with the Google account configured in APPS_SCRIPT_OWNER_EMAIL. No code was uploaded.');
  }
  const base = `https://script.googleapis.com/v1/projects/${config.scriptId}`;
  const [content, current] = await Promise.all([
    request(`${base}/content`, 'GET', undefined, 'Read Apps Script project files'),
    request(`${base}/deployments/${deploymentId}`, 'GET', undefined, 'Read existing live deployment'),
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

  const unchanged = await request(`${base}/content`, 'GET', undefined, 'Check for concurrent editor changes');
  if (fingerprint(unchanged.files) !== fingerprint(content.files)) {
    throw new Error('The Apps Script editor changed during preparation. Run the deployment again.');
  }
  const previous = await request(`${base}/content?versionNumber=${current.deploymentConfig.versionNumber}`, 'GET', undefined, 'Read previous live version');
  if (fingerprint(previous.files) !== fingerprint(content.files)) {
    const backup = await request(`${base}/versions`, 'POST', { description: 'Backup before GitHub deployment' }, 'Back up unpublished editor changes');
    log(`Saved the previous editor contents as version ${backup.versionNumber}.`);
  }
  await request(`${base}/content`, 'PUT', { files: plan.files }, 'Upload backend code');
  const version = await request(`${base}/versions`, 'POST', { description: `GitHub ${revision.slice(0, 12)}` }, 'Create backend version');
  if (!Number.isInteger(version.versionNumber)) throw new Error('Google did not create a version. The live deployment was not changed.');
  const deploymentConfig = {
    scriptId: config.scriptId,
    manifestFileName: current.deploymentConfig.manifestFileName || 'appsscript',
    description: `Clubyclub GitHub ${revision.slice(0, 12)}`,
    versionNumber: version.versionNumber,
  };
  let uncertainPublish;
  try {
    await request(`${base}/deployments/${deploymentId}`, 'PUT', { deploymentConfig }, 'Update live deployment');
  } catch (error) {
    if (!error.networkFailure && error.status !== 408 && !(error.status >= 500)) throw error;
    uncertainPublish = error;
    log('Google returned an ambiguous publication response. Checking the existing deployment without repeating the write.');
  }
  let verified = false;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const currentVersion = await request(`${base}/deployments/${deploymentId}`, 'GET', undefined, 'Verify live deployment');
    if (Number(currentVersion.deploymentConfig?.versionNumber) === version.versionNumber) {
      verified = true;
      break;
    }
    if (attempt < 4) {
      log('The deployment has not reported the new version yet; waiting before checking again.');
      await wait(1000 * 2 ** attempt);
    }
  }
  if (!verified) {
    throw new Error(`Deployment verification did not observe version ${version.versionNumber}. ${uncertainPublish?.message || 'Check Manage deployments before retrying.'}`);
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
  main().catch(async (error) => {
    console.error(error.message);
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `Apps Script connection/deployment failed:\n\n${error.message}\n`);
    }
    process.exitCode = 1;
  });
}
