// Settings → Google Health: connect, status, sync now, and the setup guide.

import { html, Icon, useState, useEffect, nav, openSheet, toast, confirmDialog, fmtWt, unitLabel } from './h.js';
import { today, fmtMonthDay } from '../lib/dates.js';
import { SCOPE, codeFromPaste } from '../lib/ghealth.js';
import { health, isConnected, isSyncing, onHealth, setClient, prepareAuth, completeAuth, disconnect, syncNow, redirectUri, syncDetails } from '../lib/healthsync.js';
import { APP_VERSION } from '../lib/version.js';

function useHealth() {
  const [, set] = useState(0);
  // Subscribe, then draw once more: a sync that ended between the first draw and this moment would
  // otherwise leave its spinner on the screen for good.
  useEffect(() => { const off = onHealth(() => set((n) => n + 1)); set((n) => n + 1); return off; }, []);
  return health();
}

async function copyText(text, label) {
  try { await navigator.clipboard.writeText(text); toast(`${label} copied`); } catch { toast('Could not copy — select the text and copy it by hand', 3500); }
}

/** One line telling the user what a sync brought in. */
export function syncMessage(r) {
  const n = r.added.length;
  if (!n) return r.seen ? 'Weight is up to date' : 'No weigh-ins found in Google Health for the last 30 days';
  const t = r.added.find((w) => w.date === today());
  if (t && n === 1) return `Weight synced: ${fmtWt(t.lb)} ${unitLabel()}`;
  if (t) return `${n} weigh-ins synced · today ${fmtWt(t.lb)} ${unitLabel()}`;
  return `${n} weigh-in${n === 1 ? '' : 's'} synced from Google Health`;
}

function when(ms) {
  const d = new Date(ms);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return day === today() ? `today at ${time}` : `${fmtMonthDay(day)} at ${time}`;
}

export function HealthSection() {
  const c = useHealth();
  const [id, setId] = useState(c.clientId || '');
  const [secret, setSecret] = useState(c.clientSecret || '');
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const connected = isConnected();

  // Keep a sign-in link ready, so "Copy sign-in link" works straight from the tap.
  useEffect(() => {
    let live = true;
    if (!connected && c.clientId) prepareAuth().then((u) => { if (live) setUrl(u); }).catch(() => {});
    else setUrl('');
    return () => { live = false; };
  }, [connected, c.clientId]);

  const saveClient = () => setClient({ clientId: id, clientSecret: secret });
  const connect = async () => {
    saveClient(); setErr('');
    try { const u = await prepareAuth(); if (u) location.assign(u); } catch { setErr('This browser cannot start a secure sign-in (it needs HTTPS).'); }
  };
  const finish = async () => {
    const v = codeFromPaste(code);
    if (!v) return;
    setBusy(true); setErr('');
    try {
      if (!(await completeAuth({ code: v }))) setErr('That sign-in attempt has expired. Tap Connect and try again.');
      else { setCode(''); toast('Google Health connected'); toast(syncMessage(await syncNow()), 3200); }
    } catch (e) { setErr(e && e.message ? e.message : String(e)); }
    setBusy(false);
  };
  const sync = async () => {
    try { toast(syncMessage(await syncNow()), 3200); } catch (e) { toast(e && e.message ? e.message : 'Sync failed', 4500); }
  };
  const drop = async () => {
    if (!(await confirmDialog({ title: 'Disconnect Google Health?', message: 'Weights already synced stay in the app. New weigh-ins will no longer be pulled in.', ok: 'Disconnect', danger: true }))) return;
    disconnect(); toast('Google Health disconnected');
  };

  if (connected) {
    const latest = c.latest;
    return html`<section class="section"><h2 class="h2">Google Health</h2>
      <div class="note">
        <div class="hs-status"><${Icon} name="check" size=${20} /><b>Connected</b>${isSyncing() && html`<i class="spinner" style="margin-left:auto"></i>`}</div>
        <div class="hint" style="margin-top:6px">${c.lastSync ? `Last checked ${when(c.lastSync)}.` : 'Not checked yet.'}
          ${latest ? ` Latest weigh-in in Google Health: ${fmtMonthDay(latest.date)}, ${fmtWt(latest.lb)} ${unitLabel()}.` : c.lastSync ? ' No weigh-ins found in Google Health for the last 30 days.' : ''}</div>
        ${c.lastError && html`<div class="err">${c.lastError}</div>`}
        <div class="row2" style="margin-top:14px">
          <button class="btn" onClick=${drop}>Disconnect</button>
          <button class="btn primary" disabled=${isSyncing()} onClick=${sync}>Sync now</button>
        </div>
        <button class="btn block-btn" onClick=${() => openSheet(SyncDetails)}>Sync details</button>
        <div class="hint">Checked whenever you open the app or come back to it. A weight typed into Macros is never replaced; when a day has several weigh-ins the first of the day is used.</div>
      </div></section>`;
  }
  return html`<section class="section"><h2 class="h2">Google Health</h2>
    <div class="note">
      <div>Pulls your scale weight from Google Health whenever you open the app, so a weigh-in logged there shows up here the same day.</div>
      ${(err || c.lastError) && html`<div class="err">${err || c.lastError}</div>`}
      <label class="field"><span>Client ID</span><input type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="…apps.googleusercontent.com" value=${id} onInput=${(e) => setId(e.target.value)} onBlur=${saveClient} /></label>
      <label class="field"><span>Client secret</span><input type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="GOCSPX-…" value=${secret} onInput=${(e) => setSecret(e.target.value)} onBlur=${saveClient} /></label>
      <div class="hint">Both come from your own Google Cloud project (a one-time setup). They are kept only on this device and are not written to backup files.</div>
      <button class="btn primary block-btn" disabled=${!id.trim()} onClick=${connect}>Connect Google Health</button>
      <button class="btn block-btn" onClick=${() => openSheet(SetupGuide)}>How to set this up</button>
      <button class="btn block-btn" onClick=${() => openSheet(SyncDetails)}>Sync details</button>
      ${url && html`<details class="hs-more"><summary>Sign-in did not return to the app?</summary>
        <div class="hint">Copy the sign-in link, open it in Safari or Chrome and sign in there. The page you end on shows a code: paste it here.</div>
        <button class="btn block-btn" onClick=${() => copyText(url, 'Sign-in link')}>Copy sign-in link</button>
        <label class="field"><span>Code from the sign-in page</span><input type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value=${code} onInput=${(e) => setCode(e.target.value)} /></label>
        <button class="btn primary block-btn" disabled=${busy || !code.trim()} onClick=${finish}>${busy ? 'Connecting…' : 'Finish connecting'}</button>
      </details>`}
    </div></section>`;
}

/** What the app knows about the connection and its last sync — for troubleshooting. Contains no credentials. */
function SyncDetails({ close }) {
  useHealth();
  const text = syncDetails(APP_VERSION);
  return html`<div>
    <div class="sheet-head"><h2>Sync details</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <p class="hint">Where the weight sync stands right now. No passwords, keys or weight values are in here, so it is safe to copy or screenshot.</p>
    <pre class="hs-diag">${text}</pre>
    <button class="btn primary block-btn" onClick=${() => copyText(text, 'Sync details')}>Copy</button>
  </div>`;
}

function CopyLine({ label, value }) {
  return html`<div class="hs-copy"><span><small>${label}</small><code>${value}</code></span>
    <button class="iconbtn" aria-label=${`Copy ${label}`} onClick=${() => copyText(value, label)}><${Icon} name="content_copy" size=${18} /></button></div>`;
}

function SetupGuide({ close }) {
  return html`<div>
    <div class="sheet-head"><h2>Connect Google Health</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <p class="hint" style="font-size:13.5px;color:#ddd">Google only gives health data to an app registered in a Google Cloud project, so you register this one under your own account. It is free, takes about ten minutes and is easiest on a computer. Menu names in the console change now and then.</p>
    <ol class="hs-steps">
      <li>Open <b>console.cloud.google.com</b> and choose a project (one you already made for another app is fine) or create one.</li>
      <li><b>APIs & Services → Library</b>: find <b>Google Health API</b> and press <b>Enable</b>.</li>
      <li><b>Google Auth Platform → Audience</b>: user type <b>External</b>. Then press <b>Publish app</b>. While the app is left in “Testing”, Google ends the sign-in every 7 days.</li>
      <li><b>Data Access → Add or remove scopes</b>: add this scope and save.
        <${CopyLine} label="Scope" value=${SCOPE} /></li>
      <li><b>Clients → Create client</b>, type <b>Web application</b>, with:
        <${CopyLine} label="Authorized JavaScript origin" value=${location.origin} />
        <${CopyLine} label="Authorized redirect URI" value=${redirectUri()} /></li>
      <li>Paste the client’s <b>Client ID</b> and <b>Client secret</b> into Settings here and tap <b>Connect Google Health</b>.</li>
      <li>Google warns that it “hasn’t verified this app” — that is expected for a personal project. Choose <b>Advanced → Go to …</b>, and leave the health-measurements permission ticked.</li>
    </ol>
    <p class="hint">Do this in the copy of Macros you actually use (the home-screen app keeps its own settings, separate from Safari). Weigh-ins have to be in Google Health — logged in its app, or sent there by a connected scale or app.</p>
  </div>`;
}

/** Shown when Google sends the user back to a browser that did not start the sign-in (for example Safari instead of the home-screen app). */
function AuthCode({ close, code }) {
  return html`<div>
    <div class="sheet-head"><h2>Finish in the app</h2><button class="iconbtn" onClick=${close} aria-label="Close"><${Icon} name="close" size=${20} /></button></div>
    <p class="hint" style="font-size:13.5px;color:#ddd">Google sign-in worked, but it was started somewhere else — most likely the Macros app on your home screen. Copy this code, go back there, and paste it under Settings → Google Health → “Sign-in did not return to the app?”.</p>
    <div class="hs-copy"><span><small>Code</small><code>${code}</code></span></div>
    <button class="btn primary block-btn" onClick=${() => copyText(code, 'Code')}>Copy code</button>
    <p class="hint">The code works once and only for a few minutes.</p>
  </div>`;
}

/** Called at start-up when the address carries Google's answer to a sign-in. */
export async function handleAuthReturn(ret) {
  if (ret.error) {
    nav('/settings', { replace: true });
    toast(ret.error === 'access_denied' ? 'Google sign-in was cancelled' : `Google sign-in failed: ${ret.error}`, 4500);
    return;
  }
  try {
    if (!(await completeAuth(ret))) { openSheet(AuthCode, { code: ret.code }); return; }
    nav('/settings', { replace: true });
    toast('Google Health connected');
    toast(syncMessage(await syncNow()), 3200);
  } catch (e) {
    nav('/settings', { replace: true });
    toast(e && e.message ? e.message : 'Google sign-in failed', 5000);
  }
}
