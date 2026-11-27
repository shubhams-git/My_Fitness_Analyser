import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { isIPv4 } from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { authorize, signIn, signOut } from '../cloud/auth.mjs';
import { privateHandler } from '../cloud/handler.mjs';
import { CloudError, CloudLibrary, cloudConfig } from '../cloud/supabase.mjs';
import { TrainingIntelligence } from '../cloud/intelligence.mjs';
import { coach, coachingPayload, RecordedAnalysis, trainingRoutes } from '../cloud/openrouter-analysis.mjs';
import { recordedDecision } from '../analysis/coaching-decision.mjs';
import { coachingContent } from '../prototypes/coaching-content.js';

for (const file of ['.env', '.env.garmin-production']) {
  try {
    process.loadEnvFile(fileURLToPath(new URL('../' + file, import.meta.url)));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const port = Number(process.argv[2] ?? 8787);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Use a port from 1 to 65535.');
const host = process.env.PLAYGROUND_LAN_IP || '127.0.0.1';
const lan = host !== '127.0.0.1';
if (lan && (!isIPv4(host) || !/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host)))
  throw new Error('Use a private LAN IPv4 address.');
const tls = lan ? { key: readFileSync(process.env.PLAYGROUND_TLS_KEY), cert: readFileSync(process.env.PLAYGROUND_TLS_CERT) } : null;
const origin = (lan ? 'https://' : 'http://') + host + ':' + port;
const endpoint = 'https://openrouter.ai/api/v1/chat/completions';
const localConfig = () => ({ ...cloudConfig(), origin, memberAccounts: true });
const keys = new Map();
for (let slot = 1; slot <= 10; slot++) {
  const id = slot === 1 ? 'OPENROUTER_API_KEY' : 'OPENROUTER_API_KEY_' + slot;
  const secret = process.env[id]?.trim();
  if (secret && ![...keys.values()].some(key => key.secret === secret)) {
    keys.set(id, { secret, label: id + ' (â€¢â€¢â€¢â€¢' + (secret.length > 4 ? secret.slice(-4) : '') + ')' });
  }
}
const pool = [...keys.keys()];
let nextSlot = 0;

class RequestError extends Error {}

async function readRequest(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2_000_000) throw new RequestError('Keep the request under 2 MB.');
    chunks.push(chunk);
  }
  return parseJson(Buffer.concat(chunks).toString('utf8'));
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new RequestError('Enter valid JSON.');
  }
}

async function prepare(api, model) {
  const route = trainingRoutes.find(route => route.model === model);
  if (!route) throw new RequestError('Select a website coaching model.');
  const engine = new TrainingIntelligence(api, new CloudLibrary(api), { wholeTraining: true, durable: true, decisionEvidence: true });
  const context = () => engine.context();
  const analysis = new RecordedAnalysis(api, 'training', context);
  const [{ pack }, consent] = await Promise.all([context(), analysis.preference()]);
  if (!pack.content.sessions.length) throw new RequestError('Sync Garmin and load a record with a run before testing coaching.');
  const blocked = pack.content.coachingDecision === 'pain' ? 'The website uses your recorded discomfort check-in for this brief.' :
    consent.enabled !== true ? 'Enable Training sharing in the website AI settings before sending.' : null;
  const { payload } = coachingPayload(pack, route, { uncapped: true });
  const body = JSON.stringify(payload);
  const fingerprint = createHash('sha256').update(JSON.stringify([api.config.owner, pack.hash, body, consent.revision])).digest('hex');
  return { route, pack, analysis, consent, blocked, body, fingerprint };
}

async function complete(api, input) {
  const { keyId, model, fingerprint } = input ?? {};
  const rotate = keyId === 'rotate';
  if (!pool.length || (!rotate && !keys.has(keyId))) throw new RequestError('Select a configured key.');
  const prepared = await prepare(api, model);
  if (prepared.fingerprint !== fingerprint) throw new RequestError('Your evidence or sharing settings changed. Reload the request preview.');
  if (prepared.blocked) throw new RequestError(prepared.blocked);
  const { pack, route, analysis, consent } = prepared;
  const allowed = async () => {
    const latest = await analysis.preference();
    return latest.enabled === true && latest.revision === consent.revision;
  };
  const attempts = [];
  const used = new Set();
  const deadline = performance.now() + 255000;
  let reportHtml = '';
  while (used.size < (rotate ? pool.length : 1)) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1000) break;
    const id = rotate ? pool[nextSlot++ % pool.length] : keyId;
    if (used.has(id)) continue;
    used.add(id);
    const { secret, label } = keys.get(id);
    const trace = { key: label, requests: [] };
    attempts.push(trace);
    const fetcher = async (url, options) => {
      if (url !== endpoint) return fetch(url, options);
      const request = { body: options.body };
      trace.requests.push(request);
      const response = await fetch(url, options);
      // Capture the body once so the site validator and diagnostics see the same response.
      const raw = await response.text();
      trace.raw = request.raw = raw.split(secret).join('[key redacted]');
      request.status = response.status;
      return new Response(raw || null, { status: response.status, headers: response.headers });
    };
    const { attempt, report, keyLimited } = await coach(pack, secret, fetcher, allowed, route,
      Math.min(remaining, 150000), { uncapped: true });
    Object.assign(trace, attempt);
    if (report && await allowed()) {
      reportHtml = coachingContent({
        report, evidence: pack.content, mapping: {}, generatedAt: new Date().toISOString(), model: route.model
      });
    }
    if (!keyLimited) break;
  }
  const fallback = !reportHtml;
  if (fallback) reportHtml = coachingContent({ report: recordedDecision(pack), evidence: pack.content,
    mapping: {}, generatedAt: new Date().toISOString() });
  return { attempts, reportHtml, fallback };
}

const nonce = randomBytes(18).toString('base64');
const tokens = readFileSync(new URL('../design/tokens.css', import.meta.url), 'utf8');
const page = `<!doctype html>
<html lang="en" data-theme="field-notes">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Training analysis playground</title>
<link rel="stylesheet" href="/tokens.css">
<style nonce="${nonce}">
  * { box-sizing: border-box }
  body { margin: 0; background: var(--color-canvas); color: var(--color-text); font: 16px/1.5 var(--font-body) }
  header, main { width: min(1540px, 100%); margin: auto; padding-inline: clamp(16px, 4vw, 60px) }
  header { padding-block: 36px 22px }
  h1, h2, h3, p { margin: 0 }
  h1 { font: 700 clamp(30px, 4vw, 48px)/1.1 var(--font-display); letter-spacing: -.035em }
  h2 { font-size: 21px }
  h3 { font-size: 15px }
  .muted, small { color: var(--color-muted) }
  header p { margin-top: 8px }
  main { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; padding-bottom: 32px }
  section { background: var(--color-surface); border: 1px solid var(--color-divider); border-radius: var(--radius-panel); padding: clamp(16px, 2vw, 26px); min-width: 0 }
  form, #controls { display: grid; gap: 12px }
  [hidden] { display: none !important }
  .actions { display: flex; gap: 8px; flex-wrap: wrap }
  button.secondary { color: var(--color-text); background: var(--color-raised) }
  .prompt { font: inherit; max-height: none }
  #brief { display: grid; gap: 12px; margin: 18px 0 }
  #brief h3 { font-size: 24px; margin-bottom: 6px }
  #brief h4 { margin: 0 0 4px }
  #brief svg { display: none }
  .ai-next { background: var(--color-raised); padding: 12px; border-radius: 8px }
  .ai-finding-tag { display: inline-block; margin-inline-start: .4rem; padding: .1rem .45rem; border: 1px solid var(--color-border); border-radius: 1rem; font-size: .75rem; font-weight: 400; }
  .ai-finding-tag[data-tag="good"] { color: var(--color-positive); }
  .ai-finding-tag[data-tag="watch"] { color: var(--color-warning); }
  .ai-proof div { display: flex; gap: 12px; justify-content: space-between }
  .ai-credit { color: var(--color-muted); font-size: 13px }
  label { display: grid; gap: 4px; font-size: 14px }
  input, select, textarea, button { min-width: 0; min-height: var(--target-min); border: 1px solid var(--color-border); border-radius: var(--radius-control); padding: 8px 12px; font: inherit; color: inherit; background: var(--color-canvas) }
  textarea, pre, code { font: 13px/1.55 Consolas, monospace }
  textarea { width: 100%; min-height: 295px; resize: vertical; tab-size: 2 }
  :focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px }
  button { justify-self: start; color: var(--color-onAccent); background: var(--color-accent); border-color: transparent; font-weight: 700; cursor: pointer }
  button:disabled { opacity: .6; cursor: default }
  #status { margin-block: 4px 16px }
  #usage { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 16px }
  #usage div { min-width: 0; overflow-wrap: anywhere; padding: 8px 10px; background: var(--color-raised); border-radius: 8px }
  strong { display: block; font-size: 24px }
  pre { margin: 6px 0 14px; padding: 12px; background: var(--color-canvas); border-radius: 8px; max-height: 440px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere }
  summary { cursor: pointer; overflow-wrap: anywhere; padding-block: 6px }
  .error { color: var(--color-danger) }
  @media (max-width: 790px) { main { grid-template-columns: 1fr } }
</style>
<header>
  <h1>Training analysis playground</h1>
  <p class="muted">Inspect the websiteâ€™s coaching request using your synced training record.</p>
</header>
<main>
  <section aria-labelledby="request-title">
    <h2 id="request-title">Request</h2>
    <form id="login">
      <p class="muted">Sign in with your training website account.</p>
      <label>Email<input name="email" type="email" autocomplete="username" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button type="submit">Sign in</button>
    </form>
    <p id="source" class="muted" role="status"></p>
    <div id="controls" hidden>
      <div class="actions">
        <button id="sync" type="button" class="secondary">Sync Garmin</button>
        <button id="preview" type="button" class="secondary">Reload request preview</button>
        <button id="logout" type="button" class="secondary">Sign out</button>
      </div>
      <p id="sync-status" class="muted" role="status" hidden></p>
      <label>API key<select id="key"></select></label>
      <label>Website coaching model<select id="model"></select></label>
      <div id="request-data" hidden>
        <h3>Full system prompt</h3>
        <pre id="prompt" class="prompt"></pre>
        <details open><summary>Training evidence sent to the model</summary><pre id="evidence"></pre></details>
        <details><summary>Full OpenRouter request</summary><code>POST ${endpoint}</code><pre id="payload"></pre></details>
      </div>
      <button id="send" type="button" aria-describedby="send-status" disabled>Send coaching request</button>
      <p id="send-status" class="muted" role="status"></p>
      <small>Sends the evidence above to OpenRouter using the selected free route. The playground leaves the output token limit unset.</small>
    </div>
  </section>
  <section aria-labelledby="response-title">
    <h2 id="response-title">Response</h2>
    <p id="status" class="muted" role="status">Send a coaching request to see the result.</p>
    <div id="result"></div>
  </section>
</main>
<script nonce="${nonce}">
const byId = id => document.getElementById(id);
const login = byId('login');
const controls = byId('controls');
const source = byId('source');
const key = byId('key');
const model = byId('model');
const send = byId('send');
const status = byId('status');
const result = byId('result');
const requestData = byId('request-data');
const sendStatus = byId('send-status');
const syncStatus = byId('sync-status');
const sync = byId('sync');
const reload = byId('preview');
let previewVersion = 0;
let syncStarted = null;
let sending = false;
let preview;

function updateSend() {
  const reason = sending ? 'Waiting for OpenRouterâ€¦'
    : syncStarted !== null ? 'Send will be available once Garmin sync finishes and the preview is ready.'
    : !preview ? 'Preparing the request preview. No data is being sent to OpenRouter.'
    : preview.error ? preview.error
    : preview.blocked ? preview.blocked
    : !key.value ? 'Configure an OpenRouter key in .env and restart the playground.'
    : '';
  send.disabled = Boolean(reason);
  send.textContent = sending ? 'Sendingâ€¦' : 'Send coaching request';
  sendStatus.textContent = reason || 'Ready to send the request shown above.';
  sendStatus.className = preview?.error || preview?.blocked ? 'error' : 'muted';
}

function add(parent, tag, text, id) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (id) element.id = id;
  parent.append(element);
  return element;
}

async function api(path, body) {
  const response = await fetch('/api/' + path, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-OpenRouter-Tester': '1' },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== 'login') setSignedIn(false);
    throw new Error(data.error);
  }
  return data;
}

function clearPreview() {
  previewVersion++;
  preview = undefined;
  requestData.hidden = true;
  for (const id of ['prompt', 'evidence', 'payload']) byId(id).textContent = '';
  updateSend();
}

function setSignedIn(signedIn) {
  login.hidden = signedIn;
  controls.hidden = !signedIn;
  if (!signedIn) {
    clearPreview();
    syncStatus.hidden = true;
    syncStatus.textContent = '';
    result.replaceChildren();
    status.textContent = 'Sign in to load your coaching evidence.';
  }
}

async function action(button, work) {
  button.disabled = true;
  try {
    await work();
  } catch (error) {
    source.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function loadPreview() {
  clearPreview();
  if (controls.hidden || syncStarted !== null) return;
  const version = previewVersion;
  try {
    const loaded = await api('preview', { model: model.value });
    if (version !== previewVersion) return;
    const payload = JSON.parse(loaded.body);
    byId('prompt').textContent = payload.messages[0].content;
    byId('evidence').textContent = JSON.stringify(JSON.parse(payload.messages[1].content), null, 2);
    byId('payload').textContent = JSON.stringify(payload, null, 2);
    requestData.hidden = false;
    preview = loaded;
  } catch (error) {
    if (version !== previewVersion) return;
    preview = { error: 'Cannot prepare the request. ' + error.message + ' Use Reload request preview to retry.' };
  }
  updateSend();
}

async function openPlayground() {
  source.textContent = '';
  setSignedIn(true);
  status.textContent = 'Send a coaching request to see the result.';
  await loadPreview();
}

login.addEventListener('submit', event => {
  event.preventDefault();
  action(event.submitter, async () => {
    source.textContent = 'Signing inâ€¦';
    try {
      await api('login', Object.fromEntries(new FormData(login)));
      await openPlayground();
    } finally {
      login.reset();
    }
  });
});

byId('logout').onclick = event => action(event.currentTarget, async () => {
  await api('logout', {});
  setSignedIn(false);
  source.textContent = 'Signed out.';
});

sync.onclick = () => action(sync, async () => {
  syncStarted = Date.now();
  reload.disabled = true;
  byId('logout').disabled = true;
  clearPreview();
  syncStatus.hidden = false;
  syncStatus.className = 'muted';
  const showProgress = () => {
    const seconds = Math.floor((Date.now() - syncStarted) / 1000);
    syncStatus.textContent = 'Syncing Garminâ€¦ ' + seconds + ' s elapsed. You can still select a model and key.';
  };
  showProgress();
  const clock = setInterval(showProgress, 1000);
  try {
    await api('sync', {});
    syncStatus.textContent = 'Garmin sync finished.';
  } catch (error) {
    syncStatus.className = 'error';
    syncStatus.textContent = 'Garmin sync did not finish. ' + error.message + ' Loading your saved training record.';
  } finally {
    clearInterval(clock);
    syncStarted = null;
    reload.disabled = false;
    byId('logout').disabled = false;
  }
  await loadPreview();
});

reload.onclick = loadPreview;
model.onchange = loadPreview;
key.onchange = updateSend;

function showResult(report) {
  const last = report.attempts.at(-1);
  if (!last) return;
  let data;
  try { data = JSON.parse(last.raw); } catch { /* A route can fail before sending. */ }
  const route = [data?.model ?? last.model, data?.provider ?? last.provider, last.httpStatus && 'HTTP ' + last.httpStatus,
    last.elapsedMs != null && last.elapsedMs + ' ms'].filter(Boolean).join(' · ');
  status.className = last.error ? 'error' : 'muted';
  status.textContent = route;
  if (last.error) add(result, 'p', last.error).className = 'error';
  const usage = add(result, 'div', '', 'usage');
  const total = Number.isFinite(last.inputTokens) && Number.isFinite(last.outputTokens) ?
    last.inputTokens + last.outputTokens : data?.usage?.total_tokens;
  for (const [label, value] of [
    ['Input tokens', last.inputTokens], ['Output tokens', last.outputTokens], ['Total tokens', total],
    ['Reasoning tokens', last.reasoningTokens], ['Cost (USD)', data?.usage?.cost], ['Finish reason', data?.choices?.[0]?.finish_reason]
  ]) {
    const metric = add(usage, 'div', label);
    add(metric, 'strong', value ?? 'â€”');
  }
  if (report.reportHtml) {
    const brief = add(result, 'div', '', 'brief');
    if (report.fallback) add(brief, 'p', 'Recorded coaching brief');
    const content = add(brief, 'div', '');
    content.innerHTML = report.reportHtml;
  } else if (typeof data?.choices?.[0]?.message?.content === 'string') {
    const details = add(result, 'details', '');
    add(details, 'summary', 'Unvalidated model output');
    add(details, 'pre', pretty(data.choices[0].message.content));
  }
  add(result, 'h3', 'Request attempts');
  for (const attempt of report.attempts) {
    const details = add(result, 'details', '');
    const summary = [attempt.key, attempt.httpStatus ? 'HTTP ' + attempt.httpStatus : 'No completion response',
      attempt.elapsedMs != null && attempt.elapsedMs + ' ms'].filter(Boolean).join(' · ');
    add(details, 'summary', summary);
    if (attempt.error) add(details, 'p', attempt.error);
    for (const [index, request] of attempt.requests.entries()) {
      const sent = add(details, 'details', '');
      add(sent, 'summary', (index ? 'Validation retry' : 'Model request') + (request.status ? ' · HTTP ' + request.status : ''));
      add(sent, 'h3', 'Exact JSON sent');
      add(sent, 'pre', request.body);
      if (request.raw) {
        add(sent, 'h3', 'Raw response');
        add(sent, 'pre', pretty(request.raw));
      }
    }
  }
}

function pretty(raw) {
  try { return JSON.stringify(JSON.parse(raw), null, 2); } catch { return raw; }
}

send.onclick = async () => {
  sending = true;
  updateSend();
  for (const id of ['sync', 'preview', 'model', 'key', 'logout']) byId(id).disabled = true;
  status.className = 'muted';
  status.textContent = 'Waiting for the coaching responseâ€¦';
  result.replaceChildren();
  try {
    showResult(await api('send', { keyId: key.value, model: model.value, fingerprint: preview.fingerprint }));
  } catch (error) {
    status.className = 'error';
    status.textContent = error.message;
    if (!controls.hidden) await loadPreview();
  } finally {
    sending = false;
    for (const id of ['sync', 'preview', 'model', 'key', 'logout']) byId(id).disabled = false;
    updateSend();
  }
};

login.inert = true;
api('options').then(({ keys, routes }) => {
  for (const { id, label } of keys) key.add(new Option(label, id));
  key.add(keys.length ? new Option('Rotate keys (local)', 'rotate') : new Option('No keys configured', ''));
  for (const route of routes) model.add(new Option(route, route));
}).then(() => api('session')).then(openPlayground).catch(error => { source.textContent = error.message; }).finally(() => { login.inert = false; });
</script>
</html>`;

function reply(response, status, data, type = 'application/json') {
  response.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'`
  });
  response.end(type === 'application/json' ? JSON.stringify(data) : data);
}

const lastRunFile = '.last-openrouter-run.json';

async function saveLastRun(data) {
  const temporary = lastRunFile + '.' + randomBytes(8).toString('hex') + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify({ recordedAt: new Date().toISOString(), ...data }, null, 2),
      { mode: 0o600, flag: 'wx' });
    await rename(temporary, lastRunFile);
  } catch (error) {
    console.error('[openrouter-tester] Could not save run diagnostics', error);
    await unlink(temporary).catch(() => {});
  }
}

async function handleRequest(request, response) {
  if (request.headers.host !== host + ':' + port) return reply(response, 403, { error: 'Use ' + origin });
  try {
    if (request.method === 'GET') {
      if (request.url === '/') return reply(response, 200, page, 'text/html');
      if (request.url === '/tokens.css') return reply(response, 200, tokens, 'text/css');
      if (request.url === '/api/options') return reply(response, 200, {
        keys: pool.map(id => ({ id, label: keys.get(id).label })),
        routes: trainingRoutes.map(route => route.model)
      });
      if (request.url === '/api/session') {
        await authorize(request, response, localConfig());
        return reply(response, 200, { signedIn: true });
      }
    }
    if (request.method === 'POST' && request.url.startsWith('/api/')) {
      if (request.headers.origin !== origin || request.headers['x-openrouter-tester'] !== '1') {
        return reply(response, 403, { error: 'Send requests from the local tester page.' });
      }
      if (request.url === '/api/sync') {
        return await privateHandler(request, response, 'sync', {
          configReader: localConfig, env: { ...process.env, FITNESS_CLOUD_ENABLED: '1' }
        });
      }
      const input = await readRequest(request);
      const config = localConfig();
      if (request.url === '/api/login') {
        await signIn(request, response, config, input);
        return reply(response, 200, { signedIn: true });
      }
      if (request.url === '/api/logout') {
        await signOut(request, response, config);
        return reply(response, 200, { signedIn: false });
      }
      const api = await authorize(request, response, config, { retryReads: true });
      if (request.url === '/api/preview') {
        const { body, blocked, fingerprint } = await prepare(api, input?.model);
        return reply(response, 200, { body, blocked, fingerprint });
      }
      if (request.url === '/api/send') {
        const result = await complete(api, input);
        await saveLastRun({ status: 200, attempts: result.attempts, fallback: result.fallback });
        return reply(response, 200, result);
      }
    }
    return reply(response, 404, { error: 'Page not found.' });
  } catch (error) {
    console.error('[openrouter-tester]', error);
    const status = error instanceof CloudError ? error.status : error instanceof RequestError ? 400 : 502;
    if (request.method === 'POST' && request.url === '/api/send') {
      const redact = value => [...keys.values()].reduce((text, key) => text.split(key.secret).join('[key redacted]'), String(value ?? ''));
      await saveLastRun({ status, error: { name: error?.name, message: redact(error?.message ?? error), stack: redact(error?.stack) } });
    }
    return reply(response, status, { error: status === 502 && !(error instanceof CloudError) ?
      'Could not complete the tester request.' : error.message });
  }
}

(tls ? createSecureServer(tls, handleRequest) : createServer(handleRequest))
  .listen(port, host, () => console.log('OpenRouter tester: ' + origin));
