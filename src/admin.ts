import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Config } from './config.js';
import { RemoteAddonProvider } from './providers/remote-addon.js';
import { validateExternalUrl } from './audio/audio-validation.js';

export function generateAdminToken(config: Config): string {
  return createHmac('sha256', config.idSecret)
    .update(`admin_auth_session:${config.adminPassword}`)
    .digest('hex');
}

export function verifyAdminToken(token: string | undefined, config: Config): boolean {
  if (!token) return false;
  const expected = generateAdminToken(config);
  try {
    return timingSafeEqual(Buffer.from(token, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

export function verifyAdminPassword(candidate: string | undefined, config: Config): boolean {
  if (!candidate) return false;
  try {
    const candidateBuf = Buffer.from(candidate);
    const expectedBuf = Buffer.from(config.adminPassword);
    if (candidateBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(candidateBuf, expectedBuf);
  } catch {
    return false;
  }
}

export interface BenchmarkResult {
  ok: boolean;
  id?: string;
  name?: string;
  baseUrl?: string;
  latencyMs?: number;
  trackCount?: number;
  sampleTitle?: string;
  error?: string;
}

export async function benchmarkAndVerifyAddon(rawUrl: string, config: Config): Promise<BenchmarkResult> {
  let target = rawUrl.trim();
  if (!target) return { ok: false, error: 'Addon URL is required' };
  if (!/^https?:\/\//i.test(target)) target = `https://${target}`;

  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    return { ok: false, error: 'Invalid URL format' };
  }
  const ssrfCheck = validateExternalUrl(parsed.toString(), { allowHttp: true, allowPrivate: false });
  if (!ssrfCheck.valid) {
    return { ok: false, error: `Blocked addon URL: ${ssrfCheck.reason}` };
  }

  const basePath = parsed.pathname.replace(/\/manifest\.json$/i, '').replace(/\/+$/, '');
  const baseUrl = `${parsed.origin}${basePath}`;
  const manifestUrl = `${baseUrl}/manifest.json`;
  const startTime = Date.now();

  let manifestName = 'External Lossless Addon';
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(manifestUrl, {
      headers: { accept: 'application/json', 'user-agent': 'AuraBeat-AddonTester/1.0' },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return { ok: false, error: `Manifest returned HTTP ${res.status} ${res.statusText}` };
    const manifest: any = await res.json();
    if (!manifest || typeof manifest !== 'object') {
      return { ok: false, error: 'Manifest did not return a valid JSON object' };
    }
    if (manifest.name) manifestName = String(manifest.name);
  } catch (err: any) {
    return { ok: false, error: `Could not reach manifest.json: ${err?.message || err}` };
  }

  const probe = new RemoteAddonProvider(config, baseUrl);
  let tracks: any[] = [];
  try {
    tracks = await probe.search('Hotel California', 'LOSSLESS', 'auto');
    if (!tracks || tracks.length === 0) {
      tracks = await probe.search('Daft Punk', 'LOSSLESS', 'auto');
    }
  } catch (err: any) {
    return { ok: false, error: `Search probe failed: ${err?.message || err}` };
  }

  if (!tracks || tracks.length === 0) {
    return { ok: false, error: 'Benchmark search query returned 0 tracks from addon' };
  }

  const sampleTrack = tracks[0];
  const latencyMs = Date.now() - startTime;

  try {
    const stream = await probe.getStream(sampleTrack.upstreamId, 'LOSSLESS', 'auto');
    if (!stream || !stream.url || !/^https:\/\//i.test(stream.url)) {
      return { ok: false, error: 'Stream probe returned an invalid or non-HTTPS media URL' };
    }
  } catch (err: any) {
    return { ok: false, error: `Stream probe failed: ${err?.message || err}` };
  }

  const hostSlug = parsed.hostname.replace(/[^a-z0-9]/gi, '_').toLowerCase();
  const pathSlug = basePath ? basePath.replace(/[^a-z0-9]/gi, '_').toLowerCase() : '';
  const id = `ext_${hostSlug}${pathSlug ? '_' + pathSlug : ''}`.slice(0, 36);

  return {
    ok: true,
    id,
    name: manifestName,
    baseUrl,
    latencyMs,
    trackCount: tracks.length,
    sampleTitle: `${sampleTrack.title}${sampleTrack.artist ? ' - ' + sampleTrack.artist : ''}`,
  };
}

export function renderAdminHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AuraBeat Addon · Super Admin Console</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
<style>
:root{--bg:#09090b;--surface:#111114;--card:rgba(20,20,24,0.88);--border:rgba(255,255,255,0.08);--border-hi:rgba(255,255,255,0.16);--ink:#fafafa;--ink2:#a1a1aa;--muted:#71717a;--ok:#34d399;--warn:#fbbf24;--err:#fb7185;--accent:#38bdf8;--mono:JetBrains Mono,monospace}
*{box-sizing:border-box;margin:0;padding:0}
body{background:radial-gradient(75% 40% at 50% -10%,rgba(255,255,255,0.05),transparent 70%),var(--bg);color:var(--ink);font-family:Inter,-apple-system,sans-serif;min-height:100vh}
.login-wrap{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px}
.login-card{width:100%;max-width:410px;background:var(--card);border:1px solid var(--border-hi);border-radius:18px;padding:32px;box-shadow:0 24px 60px rgba(0,0,0,0.75)}
.app-shell{display:none;min-height:100vh}
.sidebar{position:fixed;inset:0 auto 0 0;width:248px;background:var(--surface);border-right:1px solid var(--border);display:flex;flex-direction:column;padding:18px 12px;z-index:40;overflow-y:auto}
.main{margin-left:248px;padding:24px 28px 60px;min-height:100vh}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:22px;flex-wrap:wrap}
.nav-item{display:flex;align-items:center;gap:10px;width:100%;padding:9px 12px;border-radius:10px;border:none;background:transparent;color:var(--ink2);font-size:13px;font-weight:600;cursor:pointer;text-align:left;transition:background .15s,color .15s}
.nav-item:hover{background:rgba(255,255,255,0.05);color:var(--ink)}
.nav-item.active{background:rgba(255,255,255,0.11);color:var(--ink)}
.grid-4{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin-bottom:18px}
.grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin-bottom:18px}
.panel{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px;box-shadow:0 1px 0 rgba(255,255,255,0.06) inset}
.metric-lbl{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:700}
.metric-val{font-size:26px;font-weight:800;margin-top:6px;letter-spacing:-.02em}
.metric-sub{font-size:12px;color:var(--ink2);margin-top:4px}
.btn{padding:8px 14px;border-radius:9px;border:1px solid var(--border-hi);background:rgba(255,255,255,0.06);color:var(--ink);font-size:12px;font-weight:600;cursor:pointer;font-family:inherit}
.btn:hover{background:rgba(255,255,255,0.12)}
.btn-primary{background:linear-gradient(180deg,#fff,#e4e4e8);color:#09090b;border-color:rgba(255,255,255,0.75)}
.btn-danger{background:rgba(251,113,133,0.14);border-color:rgba(251,113,133,0.35);color:var(--err)}
.inp{width:100%;padding:9px 12px;border-radius:9px;border:1px solid var(--border-hi);background:#0c0c0f;color:var(--ink);font-size:13px;font-family:inherit;outline:none}
.inp:focus{border-color:rgba(255,255,255,0.45)}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.tbl-wrap{overflow-x:auto;margin-top:12px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:10px 12px;border-bottom:1px solid var(--border);text-align:left;vertical-align:middle}
th{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);font-weight:700}
.pill{display:inline-flex;align-items:center;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700}
.pill-ok{background:rgba(52,211,153,0.14);color:var(--ok)}
.pill-warn{background:rgba(251,191,36,0.14);color:var(--warn)}
.pill-err{background:rgba(251,113,133,0.14);color:var(--err)}
.pill-muted{background:rgba(255,255,255,0.08);color:var(--ink2)}
.bar-row{display:flex;align-items:end;gap:8px;height:96px;padding-top:12px}
.bar-col{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px}
.bar-fill{width:100%;max-width:34px;background:linear-gradient(180deg,#38bdf8,#0284c7);border-radius:6px 6px 2px 2px;min-height:4px}
.section{display:none}.section.active{display:block}
.mobile-btn{display:none}
@media(max-width:860px){.sidebar{transform:translateX(-100%);transition:transform .2s}.sidebar.open{transform:translateX(0)}.main{margin-left:0;padding:18px 14px 50px}.mobile-btn{display:inline-flex}}
</style>
</head>
<body>
<div class="login-wrap" id="login-view">
  <div class="login-card">
    <div style="font-size:12px;font-weight:700;color:var(--ok);letter-spacing:.08em;text-transform:uppercase;margin-bottom:6px;">Master Admin Access</div>
    <h1 style="font-size:22px;font-weight:800;margin-bottom:6px;">AuraBeat Super Admin</h1>
    <p style="font-size:13px;color:var(--ink2);margin-bottom:20px;">Sign in with your administrator credentials.</p>
    <div id="login-err" style="display:none;margin-bottom:12px;padding:10px;border-radius:9px;background:rgba(251,113,133,0.14);color:var(--err);font-size:12px;"></div>
    <form onsubmit="return doAdminLogin(event)">
      <div style="margin-bottom:12px;">
        <label style="display:block;font-size:12px;color:var(--ink2);margin-bottom:5px;">Username</label>
        <input class="inp" id="adm-user" type="text" required autocomplete="username" placeholder="superadmin">
      </div>
      <div style="margin-bottom:18px;">
        <label style="display:block;font-size:12px;color:var(--ink2);margin-bottom:5px;">Password</label>
        <input class="inp" id="adm-pass" type="password" required autocomplete="current-password" placeholder="Enter admin password">
      </div>
      <button type="submit" class="btn btn-primary" style="width:100%;padding:11px;">Sign In to Console</button>
    </form>
  </div>
</div>

<div class="app-shell" id="app-shell">
  <aside class="sidebar" id="sidebar">
    <div style="padding:6px 10px 16px;border-bottom:1px solid var(--border);margin-bottom:12px;">
      <div style="font-size:15px;font-weight:800;">AuraBeat Console</div>
      <div id="adm-badge" style="font-size:11px;color:var(--ok);margin-top:3px;">SUPER_ADMIN</div>
    </div>
    <button class="nav-item active" data-sec="overview" onclick="nav('overview')">Dashboard</button>
    <button class="nav-item" data-sec="users" onclick="nav('users')">User Management</button>
    <button class="nav-item" data-sec="analytics" onclick="nav('analytics')">Music Analytics</button>
    <button class="nav-item" data-sec="server" onclick="nav('server')">Server Management</button>
    <button class="nav-item" data-sec="music" onclick="nav('music')">Music Catalog</button>
    <button class="nav-item" data-sec="providers" onclick="nav('providers')">Providers</button>
    <button class="nav-item" data-sec="subscriptions" onclick="nav('subscriptions')">Subscriptions</button>
    <button class="nav-item" data-sec="feedback" onclick="nav('feedback')">Feedback Center</button>
    <button class="nav-item" data-sec="config" onclick="nav('config')">App Config</button>
    <button class="nav-item" data-sec="backups" onclick="nav('backups')">Backup Scheduler</button>
    <button class="nav-item" data-sec="admins" onclick="nav('admins')">Admins &amp; Audit</button>
    <div style="margin-top:auto;padding-top:14px;border-top:1px solid var(--border);display:flex;flex-direction:column;gap:6px;">
      <button class="btn" onclick="doLogout(false)">Sign Out</button>
      <button class="btn btn-danger" onclick="doLogout(true)">Logout All Devices</button>
    </div>
  </aside>

  <main class="main">
    <div class="topbar">
      <div class="row">
        <button class="btn mobile-btn" onclick="document.getElementById('sidebar').classList.toggle('open')">Menu</button>
        <h2 id="page-title" style="font-size:20px;font-weight:800;">Dashboard</h2>
      </div>
      <div class="row">
        <span class="pill pill-ok" id="sys-pill">Operational</span>
        <button class="btn" onclick="refreshCurrent()">Refresh</button>
      </div>
    </div>

    <section class="section active" id="sec-overview">
      <div class="grid-4" id="ov-kpis"></div>
      <div class="grid-2">
        <div class="panel">
          <div style="font-weight:700;margin-bottom:8px;">7-Day User Growth</div>
          <div class="bar-row" id="ov-growth"></div>
        </div>
        <div class="panel">
          <div style="font-weight:700;margin-bottom:8px;">Most Played Songs</div>
          <div id="ov-top-tracks" style="font-size:13px;color:var(--ink2);"></div>
        </div>
      </div>
      <div class="grid-2">
        <div class="panel">
          <div style="font-weight:700;margin-bottom:8px;">Recent Registrations</div>
          <div id="ov-regs" style="font-size:13px;color:var(--ink2);"></div>
        </div>
        <div class="panel">
          <div style="font-weight:700;margin-bottom:8px;">Recent Admin Activity &amp; Errors</div>
          <div id="ov-audit" style="font-size:12px;color:var(--ink2);"></div>
        </div>
      </div>
    </section>

    <section class="section" id="sec-users">
      <div class="panel">
        <div class="row" style="justify-content:space-between;">
          <div class="row">
            <input class="inp" id="u-search" placeholder="Search name or email..." style="width:220px;">
            <select class="inp" id="u-status" style="width:140px;">
              <option value="all">All Status</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="pending_verification">Pending</option>
            </select>
            <input class="inp" id="u-date" type="date" style="width:150px;">
            <button class="btn btn-primary" onclick="loadUsers(0)">Filter</button>
          </div>
          <div id="u-total" style="font-size:12px;color:var(--ink2);"></div>
        </div>
        <div class="tbl-wrap"><table><thead><tr><th>User</th><th>Status</th><th>Role</th><th>Sessions</th><th>Streams</th><th>Actions</th></tr></thead><tbody id="u-tbody"></tbody></table></div>
      </div>
    </section>

    <section class="section" id="sec-analytics">
      <div class="panel" style="margin-bottom:16px;">
        <div class="row" style="justify-content:space-between;">
          <div class="row">
            <select class="inp" id="an-tier" style="width:170px;" onchange="loadAnalytics()">
              <option value="all">All Tiers</option>
              <option value="dolby_atmos">Dolby Atmos</option>
              <option value="hires_24bit">24-bit Hi-Res</option>
              <option value="lossless_16bit">CD Lossless</option>
              <option value="high_320">High 320 kbps</option>
            </select>
            <input class="inp" id="an-q" placeholder="Filter song/artist..." style="width:200px;">
            <button class="btn" onclick="loadAnalytics()">Apply</button>
          </div>
          <a class="btn btn-primary" href="/api/admin/analytics/export.csv" target="_blank" style="text-decoration:none;">Export CSV</a>
        </div>
      </div>
      <div class="grid-4" id="an-kpis"></div>
      <div class="grid-2">
        <div class="panel"><div style="font-weight:700;margin-bottom:10px;">Top Songs</div><div id="an-songs"></div></div>
        <div class="panel"><div style="font-weight:700;margin-bottom:10px;">Top Artists &amp; Albums</div><div id="an-artists"></div></div>
      </div>
    </section>

    <section class="section" id="sec-server">
      <div class="grid-4" id="srv-kpis"></div>
      <div class="panel">
        <div class="row" style="justify-content:space-between;margin-bottom:12px;">
          <div style="font-weight:700;">Server Diagnostics &amp; Error Logs</div>
          <button class="btn btn-primary" onclick="runHealthCheck()">Run Health Check</button>
        </div>
        <div id="srv-diag" style="font-size:13px;color:var(--ink2);"></div>
      </div>
    </section>

    <section class="section" id="sec-music">
      <div class="panel">
        <div class="row" style="justify-content:space-between;">
          <div class="row">
            <input class="inp" id="m-search" placeholder="Search title, artist, album..." style="width:230px;">
            <select class="inp" id="m-filter" style="width:170px;">
              <option value="all">All Tracks</option>
              <option value="missing_metadata">Missing Metadata</option>
              <option value="duplicates">Duplicates</option>
              <option value="invalid">Invalid</option>
            </select>
            <button class="btn btn-primary" onclick="loadMusic()">Search</button>
          </div>
          <div id="m-stats" style="font-size:12px;color:var(--ink2);"></div>
        </div>
        <div class="tbl-wrap"><table><thead><tr><th>Title</th><th>Artist</th><th>Album</th><th>Provider</th><th>Issues</th><th>Actions</th></tr></thead><tbody id="m-tbody"></tbody></table></div>
      </div>
    </section>

    <section class="section" id="sec-providers">
      <div class="panel" style="margin-bottom:16px;">
        <div class="row">
          <input class="inp" id="p-import-url" placeholder="https://remote-addon.example/manifest.json" style="flex:1;min-width:220px;">
          <button class="btn btn-primary" onclick="importProvider()">Test &amp; Import Addon</button>
        </div>
      </div>
      <div class="panel">
        <div class="tbl-wrap"><table><thead><tr><th>Provider</th><th>Type</th><th>Status</th><th>Priority</th><th>Latency</th><th>Actions</th></tr></thead><tbody id="p-tbody"></tbody></table></div>
      </div>
    </section>

    <section class="section" id="sec-subscriptions">
      <div id="sub-banner" class="panel" style="margin-bottom:16px;border-color:rgba(251,191,36,0.35);"></div>
      <div class="grid-4" id="sub-kpis"></div>
    </section>

    <section class="section" id="sec-feedback">
      <div class="panel">
        <div class="row" style="margin-bottom:12px;">
          <input class="inp" id="fb-search" placeholder="Search tickets..." style="width:220px;">
          <select class="inp" id="fb-status" style="width:160px;">
            <option value="all">All Statuses</option>
            <option value="New">New</option>
            <option value="Under Review">Under Review</option>
            <option value="In Progress">In Progress</option>
            <option value="Resolved">Resolved</option>
            <option value="Closed">Closed</option>
          </select>
          <button class="btn btn-primary" onclick="loadFeedback()">Filter</button>
        </div>
        <div class="tbl-wrap"><table><thead><tr><th>Subject</th><th>User</th><th>Category</th><th>Status</th><th>Assigned</th><th>Actions</th></tr></thead><tbody id="fb-tbody"></tbody></table></div>
      </div>
    </section>

    <section class="section" id="sec-config">
      <div class="grid-2">
        <div class="panel">
          <div style="font-weight:700;margin-bottom:12px;">Remote App Configuration</div>
          <div style="display:flex;flex-direction:column;gap:10px;">
            <label style="font-size:12px;color:var(--ink2);">Featured Title<input class="inp" id="cfg-title"></label>
            <label style="font-size:12px;color:var(--ink2);">Announcement Text<input class="inp" id="cfg-ann"></label>
            <label style="font-size:12px;color:var(--ink2);">Min App Version<input class="inp" id="cfg-minver"></label>
            <div class="row">
              <label style="font-size:12px;color:var(--ink2);"><input type="checkbox" id="cfg-maint"> Maintenance Mode</label>
              <label style="font-size:12px;color:var(--ink2);"><input type="checkbox" id="cfg-ann-vis"> Show Announcement</label>
              <label style="font-size:12px;color:var(--ink2);"><input type="checkbox" id="cfg-search"> Search Enabled</label>
            </div>
            <label style="font-size:12px;color:var(--ink2);">Publish Comment<input class="inp" id="cfg-comment" placeholder="Reason for change"></label>
            <button class="btn btn-primary" onclick="publishConfig()">Publish New Version</button>
          </div>
        </div>
        <div class="panel">
          <div style="font-weight:700;margin-bottom:10px;">Version History &amp; Rollback</div>
          <div id="cfg-versions"></div>
        </div>
      </div>
    </section>

    <section class="section" id="sec-backups">
      <div class="panel" style="margin-bottom:16px;">
        <div class="row" style="justify-content:space-between;">
          <div class="row">
            <select class="inp" id="bkp-freq" style="width:130px;"><option value="daily">Daily</option><option value="weekly">Weekly</option></select>
            <input class="inp" id="bkp-ret" type="number" min="1" max="30" value="7" style="width:90px;">
            <button class="btn" onclick="saveBackupSchedule()">Save Schedule</button>
          </div>
          <button class="btn btn-primary" onclick="createBackup()">Create Encrypted Backup</button>
        </div>
      </div>
      <div class="panel">
        <div class="tbl-wrap"><table><thead><tr><th>ID</th><th>Type</th><th>Status</th><th>Size</th><th>Checksum</th><th>Actions</th></tr></thead><tbody id="bkp-tbody"></tbody></table></div>
      </div>
    </section>

    <section class="section" id="sec-admins">
      <div class="grid-2">
        <div class="panel">
          <div style="font-weight:700;margin-bottom:10px;">Create Administrator (SUPER_ADMIN)</div>
          <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
            <input class="inp" id="na-user" placeholder="Username">
            <input class="inp" id="na-email" placeholder="admin@aurabeat.app">
            <input class="inp" id="na-pass" type="password" placeholder="Strong password">
            <select class="inp" id="na-role"><option value="SUPPORT">SUPPORT</option><option value="EDITOR">EDITOR</option><option value="ADMIN">ADMIN</option><option value="SUPER_ADMIN">SUPER_ADMIN</option></select>
            <button class="btn btn-primary" onclick="createAdminUser()">Create Admin</button>
          </div>
          <div id="adm-list" style="font-size:13px;"></div>
        </div>
        <div class="panel">
          <div style="font-weight:700;margin-bottom:10px;">Audit Logs</div>
          <div id="aud-list" style="font-size:12px;color:var(--ink2);max-height:420px;overflow-y:auto;"></div>
        </div>
      </div>
    </section>
  </main>
</div>

<script>
var currentSection = 'overview';
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c];});}
async function api(url,opts){
  var r=await fetch(url,Object.assign({credentials:'same-origin',headers:{'content-type':'application/json'}},opts||{}));
  var d=await r.json().catch(function(){return {};});
  if(r.status===401){document.getElementById('app-shell').style.display='none';document.getElementById('login-view').style.display='flex';throw new Error(d.error||'Unauthorized');}
  if(!r.ok)throw new Error(d.error||('HTTP '+r.status));
  return d;
}
window.doAdminLogin=async function(e){
  e.preventDefault();
  var errEl=document.getElementById('login-err');errEl.style.display='none';
  try{
    var d=await api('/api/admin/login',{method:'POST',body:JSON.stringify({username:document.getElementById('adm-user').value,password:document.getElementById('adm-pass').value})});
    showConsole(d.admin);
  }catch(ex){errEl.innerText=ex.message;errEl.style.display='block';}
  return false;
};
window.doLogout=async function(all){
  await api(all?'/api/admin/logout-all':'/api/admin/logout',{method:'POST',body:'{}'}).catch(function(){});
  location.reload();
};
function showConsole(admin){
  document.getElementById('login-view').style.display='none';
  document.getElementById('app-shell').style.display='block';
  document.getElementById('adm-badge').innerText=(admin.username||'admin')+' · '+(admin.role||'ADMIN');
  nav(currentSection);
}
window.nav=function(sec){
  currentSection=sec;
  document.querySelectorAll('.section').forEach(function(s){s.classList.remove('active');});
  document.querySelectorAll('.nav-item').forEach(function(n){n.classList.toggle('active',n.getAttribute('data-sec')===sec);});
  var el=document.getElementById('sec-'+sec);if(el)el.classList.add('active');
  var titles={overview:'Dashboard',users:'User Management',analytics:'Music Analytics',server:'Server Management',music:'Music Catalog',providers:'Provider Management',subscriptions:'Revenue & Subscriptions',feedback:'Feedback Center',config:'App Configuration',backups:'Backup Scheduler',admins:'Admins & Audit Logs'};
  document.getElementById('page-title').innerText=titles[sec]||sec;
  document.getElementById('sidebar').classList.remove('open');
  refreshCurrent();
};
window.refreshCurrent=function(){
  if(currentSection==='overview')loadOverview();
  else if(currentSection==='users')loadUsers(0);
  else if(currentSection==='analytics')loadAnalytics();
  else if(currentSection==='server')loadServer();
  else if(currentSection==='music')loadMusic();
  else if(currentSection==='providers')loadProviders();
  else if(currentSection==='subscriptions')loadSubscriptions();
  else if(currentSection==='feedback')loadFeedback();
  else if(currentSection==='config')loadConfig();
  else if(currentSection==='backups')loadBackups();
  else if(currentSection==='admins')loadAdmins();
};
function kpi(lbl,val,sub){return '<div class="panel"><div class="metric-lbl">'+esc(lbl)+'</div><div class="metric-val">'+esc(val)+'</div><div class="metric-sub">'+esc(sub)+'</div></div>';}
async function loadOverview(){
  var d=await api('/api/admin/overview');
  document.getElementById('ov-kpis').innerHTML=
    kpi('Total Users',d.users.totalUsers,'Active: '+d.users.activeUsers+' · Today: '+d.users.newUsersToday)+
    kpi('Songs Played',d.plays.totalPlays,'Hours: '+d.plays.estimatedListeningHours+'h · Streams: '+d.plays.totalStreamsServed)+
    kpi('Catalog & Addons',d.catalog.totalSongs,'Albums: '+d.catalog.totalAlbums+' · Artists: '+d.catalog.totalArtists)+
    kpi('Providers & DB',d.activeProviders+'/'+d.providersCount,'DB: '+d.system.databaseStatus+' · RAM: '+d.system.memoryUsedMb+' MB');
  var maxG=Math.max.apply(null,d.users.dailyGrowth.map(function(x){return x.count;}).concat([1]));
  document.getElementById('ov-growth').innerHTML=d.users.dailyGrowth.map(function(g){
    var h=Math.max(4,Math.round((g.count/maxG)*72));
    return '<div class="bar-col"><div class="bar-fill" style="height:'+h+'px"></div><div style="font-size:10px;color:var(--muted);">'+esc(g.date.slice(5))+'</div></div>';
  }).join('');
  document.getElementById('ov-top-tracks').innerHTML=d.plays.topTracks.length?d.plays.topTracks.map(function(t,i){return '<div style="padding:6px 0;border-bottom:1px solid var(--border);">#'+(i+1)+' '+esc(t.title)+' — '+esc(t.artist)+' ('+t.plays+' plays)</div>';}).join(''):'No plays recorded yet.';
  document.getElementById('ov-regs').innerHTML=d.users.recentRegistrations.length?d.users.recentRegistrations.map(function(u){return '<div style="padding:6px 0;border-bottom:1px solid var(--border);">'+esc(u.fullName)+' ('+esc(u.email)+')</div>';}).join(''):'No registered users yet.';
  document.getElementById('ov-audit').innerHTML=(d.recentAuditLogs||[]).map(function(l){return '<div style="padding:5px 0;border-bottom:1px solid var(--border);"><b>'+esc(l.action)+'</b> by '+esc(l.adminUsername)+' · '+esc(l.createdAt.slice(0,19))+'</div>';}).join('')||'No admin activity yet.';
}
async function loadUsers(offset){
  var q=encodeURIComponent(document.getElementById('u-search').value);
  var st=encodeURIComponent(document.getElementById('u-status').value);
  var df=encodeURIComponent(document.getElementById('u-date').value);
  var d=await api('/api/admin/users?search='+q+'&status='+st+'&dateFrom='+df+'&limit=25&offset='+(offset||0));
  document.getElementById('u-total').innerText='Total: '+d.total;
  document.getElementById('u-tbody').innerHTML=d.users.map(function(u){
    var nextSt=u.accountStatus==='suspended'?'reactivate':'suspend';
    return '<tr><td><b>'+esc(u.fullName)+'</b><div style="font-size:11px;color:var(--muted);">'+esc(u.email)+'</div></td><td><span class="pill '+(u.accountStatus==='active'?'pill-ok':'pill-err')+'">'+esc(u.accountStatus)+'</span></td><td>'+esc(u.role)+'</td><td>'+u.activeSessions+'</td><td>'+u.streamsToday+'</td><td class="row"><button class="btn" onclick="userAction(\\''+esc(u.id)+'\\',\\''+nextSt+'\\')">'+nextSt+'</button><button class="btn btn-danger" onclick="revokeUserSess(\\''+esc(u.id)+'\\')">Revoke Sessions</button></td></tr>';
  }).join('')||'<tr><td colspan="6">No users found</td></tr>';
}
window.userAction=async function(id,action){if(!confirm('Confirm '+action+'?'))return;await api('/api/admin/users/'+encodeURIComponent(id)+'/status',{method:'POST',body:JSON.stringify({action:action})});loadUsers(0);};
window.revokeUserSess=async function(id){if(!confirm('Revoke all sessions?'))return;await api('/api/admin/users/'+encodeURIComponent(id)+'/revoke-sessions',{method:'POST',body:'{}'});loadUsers(0);};
async function loadAnalytics(){
  var tier=encodeURIComponent(document.getElementById('an-tier').value);
  var q=encodeURIComponent(document.getElementById('an-q').value);
  var d=await api('/api/admin/analytics?tier='+tier+'&q='+q);
  document.getElementById('an-kpis').innerHTML=
    kpi('Total Plays',d.totalPlays,'Unique: '+d.uniqueTracks)+
    kpi('24-bit Hi-Res',d.qualityMix.hires_24bit,'Atmos: '+d.qualityMix.dolby_atmos)+
    kpi('CD Lossless',d.qualityMix.lossless_16bit,'High 320: '+d.qualityMix.high_320)+
    kpi('Playback Health',d.playbackStats.totalStreamsServed,'Failed: '+d.playbackStats.failedErrors);
  document.getElementById('an-songs').innerHTML=d.topTracks.map(function(t,i){return '<div style="padding:6px 0;border-bottom:1px solid var(--border);">#'+(i+1)+' '+esc(t.title)+' ('+t.plays+')</div>';}).join('')||'No data';
  document.getElementById('an-artists').innerHTML=d.topArtists.map(function(a){return '<div style="padding:6px 0;border-bottom:1px solid var(--border);">'+esc(a.name)+' ('+a.plays+' plays)</div>';}).join('')||'No data';
}
async function loadServer(){
  var d=await api('/api/admin/server');
  document.getElementById('srv-kpis').innerHTML=
    kpi('Status',d.status,'Uptime: '+d.uptimeSeconds+'s')+
    kpi('CPU Load',d.cpu.loadAvg1m,d.cpu.cores+' cores')+
    kpi('RAM Used',d.memory.rssMb+' MB','Heap: '+d.memory.heapUsedMb+' MB')+
    kpi('Database',d.database.status,d.runtime.nodeVersion);
  document.getElementById('srv-diag').innerHTML=(d.errors||[]).map(function(e){return '<div style="padding:5px 0;border-bottom:1px solid var(--border);">['+e.statusCode+'] '+esc(e.route)+' — '+esc(e.message)+'</div>';}).join('')||'No server errors recorded.';
}
window.runHealthCheck=async function(){var d=await api('/api/admin/server/health-check',{method:'POST',body:'{}'});alert('Health check OK in '+d.latencyMs+'ms ('+d.activeProviders+' active providers)');loadServer();};
async function loadMusic(){
  var s=encodeURIComponent(document.getElementById('m-search').value);
  var f=encodeURIComponent(document.getElementById('m-filter').value);
  var d=await api('/api/admin/music?search='+s+'&filter='+f);
  document.getElementById('m-stats').innerText='Total: '+d.stats.total+' · Missing: '+d.stats.missingMetadata+' · Duplicates: '+d.stats.duplicates;
  document.getElementById('m-tbody').innerHTML=d.tracks.map(function(t){
    return '<tr><td>'+esc(t.title)+'</td><td>'+esc(t.artist)+'</td><td>'+esc(t.album)+'</td><td>'+esc(t.provider)+'</td><td>'+esc(t.issues.join(', ')||'OK')+'</td><td class="row"><button class="btn" onclick="editTrack(\\''+esc(t.id)+'\\',\\''+esc(t.title)+'\\')">Edit</button><button class="btn btn-danger" onclick="delTrack(\\''+esc(t.id)+'\\')">Delete</button></td></tr>';
  }).join('')||'<tr><td colspan="6">Catalog empty</td></tr>';
}
window.editTrack=async function(id,cur){var title=prompt('New title:',cur);if(!title)return;await api('/api/admin/music/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({title:title})});loadMusic();};
window.delTrack=async function(id){if(!confirm('Delete track record?'))return;await api('/api/admin/music/'+encodeURIComponent(id),{method:'DELETE'});loadMusic();};
async function loadProviders(){
  var d=await api('/api/admin/providers');
  document.getElementById('p-tbody').innerHTML=d.providers.map(function(p){
    return '<tr><td><b>'+esc(p.name)+'</b><div style="font-size:11px;color:var(--muted);">'+esc(p.id)+'</div></td><td>'+esc(p.type)+'</td><td><span class="pill '+(p.enabled?'pill-ok':'pill-warn')+'">'+(p.enabled?'Enabled':'Standby')+'</span></td><td>'+p.priority+'</td><td>'+(p.latency?p.latency+'ms':'—')+'</td><td class="row"><button class="btn" onclick="toggleProv(\\''+esc(p.id)+'\\','+(!p.enabled)+')">'+(p.enabled?'Disable':'Enable')+'</button><button class="btn" onclick="testProv(\\''+esc(p.id)+'\\')">Test</button></td></tr>';
  }).join('');
}
window.toggleProv=async function(id,en){await api('/api/admin/providers/toggle',{method:'POST',body:JSON.stringify({id:id,enabled:en})});loadProviders();};
window.testProv=async function(id){var d=await api('/api/admin/providers/'+encodeURIComponent(id)+'/test',{method:'POST',body:'{}'});alert(d.ok?'OK ('+d.latencyMs+'ms, '+d.trackCount+' tracks)':'Failed: '+d.error);loadProviders();};
window.importProvider=async function(){var u=document.getElementById('p-import-url').value;if(!u)return;await api('/api/admin/providers/test-import',{method:'POST',body:JSON.stringify({manifestUrl:u})});document.getElementById('p-import-url').value='';loadProviders();};
async function loadSubscriptions(){
  var d=await api('/api/admin/subscriptions');
  document.getElementById('sub-banner').innerHTML='<b>Payment Gateway Status:</b> '+esc(d.statusMessage);
  document.getElementById('sub-kpis').innerHTML=
    kpi('Total Subscriptions',d.totalSubscriptions,'Active: '+d.activeSubscriptions)+
    kpi('Expired / Cancelled',d.expiredSubscriptions,'Cancelled: '+d.cancelledSubscriptions)+
    kpi('Monthly Revenue','$'+(d.monthlyRevenueCents/100).toFixed(2),'Gateway: '+(d.paymentGatewayConfigured?'Connected':'Not Configured'))+
    kpi('Renewal Rate',d.renewalRatePercent+'%','Failed payments: '+d.paymentFailedCount);
}
async function loadFeedback(){
  var s=encodeURIComponent(document.getElementById('fb-search').value);
  var st=encodeURIComponent(document.getElementById('fb-status').value);
  var d=await api('/api/admin/feedback?search='+s+'&status='+st);
  document.getElementById('fb-tbody').innerHTML=d.tickets.map(function(t){
    return '<tr><td><b>'+esc(t.subject)+'</b><div style="font-size:11px;color:var(--muted);">'+esc(t.message.slice(0,60))+'</div></td><td>'+esc(t.userEmail)+'</td><td>'+esc(t.category)+'</td><td>'+esc(t.status)+'</td><td>'+esc(t.assignedTo||'Unassigned')+'</td><td><button class="btn" onclick="resolveFb(\\''+esc(t.id)+'\\')">Resolve</button></td></tr>';
  }).join('')||'<tr><td colspan="6">No tickets</td></tr>';
}
window.resolveFb=async function(id){var note=prompt('Resolution response:');if(note===null)return;await api('/api/admin/feedback/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({status:'Resolved',responseText:note})});loadFeedback();};
async function loadConfig(){
  var d=await api('/api/admin/config');
  var c=d.active.config;
  document.getElementById('cfg-title').value=c.featuredTitle||'';
  document.getElementById('cfg-ann').value=c.announcementText||'';
  document.getElementById('cfg-minver').value=c.minSupportedAppVersion||'1.9.1';
  document.getElementById('cfg-maint').checked=Boolean(c.maintenanceMode);
  document.getElementById('cfg-ann-vis').checked=Boolean(c.announcementVisible);
  document.getElementById('cfg-search').checked=c.searchEnabled!==false;
  document.getElementById('cfg-versions').innerHTML=d.versions.map(function(v){
    return '<div style="padding:8px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;"><div><b>v'+v.version+'</b> '+(v.isActive?'<span class="pill pill-ok">Active</span>':'')+'<div style="font-size:11px;color:var(--muted);">'+esc(v.comment)+' · '+esc(v.publishedBy)+'</div></div>'+(v.isActive?'':'<button class="btn" onclick="rbConfig('+v.version+')">Rollback</button>')+'</div>';
  }).join('');
}
window.publishConfig=async function(){
  if(!confirm('Publish new remote configuration?'))return;
  await api('/api/admin/config',{method:'POST',body:JSON.stringify({comment:document.getElementById('cfg-comment').value,config:{featuredTitle:document.getElementById('cfg-title').value,announcementText:document.getElementById('cfg-ann').value,minSupportedAppVersion:document.getElementById('cfg-minver').value,maintenanceMode:document.getElementById('cfg-maint').checked,announcementVisible:document.getElementById('cfg-ann-vis').checked,searchEnabled:document.getElementById('cfg-search').checked}})});
  loadConfig();
};
window.rbConfig=async function(v){if(!confirm('Rollback to v'+v+'?'))return;await api('/api/admin/config/rollback/'+v,{method:'POST',body:'{}'});loadConfig();};
async function loadBackups(){
  var d=await api('/api/admin/backups');
  document.getElementById('bkp-freq').value=d.schedule.frequency;
  document.getElementById('bkp-ret').value=d.schedule.retentionCount;
  document.getElementById('bkp-tbody').innerHTML=d.backups.map(function(b){
    return '<tr><td>'+esc(b.id)+'</td><td>'+esc(b.scheduleType)+'</td><td><span class="pill pill-ok">'+esc(b.status)+'</span></td><td>'+b.sizeBytes+' B</td><td style="font-family:var(--mono);font-size:11px;">'+esc(b.checksumSha256.slice(0,14))+'...</td><td class="row"><button class="btn" onclick="verifyBkp(\\''+esc(b.id)+'\\')">Verify</button><button class="btn btn-danger" onclick="restoreBkp(\\''+esc(b.id)+'\\')">Restore</button></td></tr>';
  }).join('')||'<tr><td colspan="6">No backups yet</td></tr>';
}
window.createBackup=async function(){await api('/api/admin/backups',{method:'POST',body:JSON.stringify({scheduleType:'manual'})});loadBackups();};
window.saveBackupSchedule=async function(){await api('/api/admin/backups/schedule',{method:'POST',body:JSON.stringify({frequency:document.getElementById('bkp-freq').value,retentionCount:Number(document.getElementById('bkp-ret').value)})});loadBackups();};
window.verifyBkp=async function(id){var d=await api('/api/admin/backups/'+encodeURIComponent(id)+'/verify',{method:'POST',body:'{}'});alert(d.checksumMatch?'Integrity verified (SHA-256 match)':'Checksum mismatch!');loadBackups();};
window.restoreBkp=async function(id){if(!confirm('Confirm restoring backup '+id+'?'))return;await api('/api/admin/backups/'+encodeURIComponent(id)+'/restore',{method:'POST',body:JSON.stringify({confirm:true})});alert('Backup restored');loadBackups();};
async function loadAdmins(){
  var aud=await api('/api/admin/audit-logs?limit=40');
  document.getElementById('aud-list').innerHTML=aud.logs.map(function(l){return '<div style="padding:6px 0;border-bottom:1px solid var(--border);"><b>'+esc(l.action)+'</b> ('+esc(l.adminUsername)+') · '+esc(l.detail||'')+'</div>';}).join('')||'No logs';
  try{
    var d=await api('/api/admin/admins');
    document.getElementById('adm-list').innerHTML=d.admins.map(function(a){return '<div style="padding:6px 0;border-bottom:1px solid var(--border);">'+esc(a.username)+' · <span class="pill pill-muted">'+esc(a.role)+'</span></div>';}).join('');
  }catch(_e){document.getElementById('adm-list').innerText='SUPER_ADMIN required to view admin list.';}
}
window.createAdminUser=async function(){
  await api('/api/admin/admins',{method:'POST',body:JSON.stringify({username:document.getElementById('na-user').value,email:document.getElementById('na-email').value,password:document.getElementById('na-pass').value,role:document.getElementById('na-role').value})});
  loadAdmins();
};
api('/api/admin/me').then(function(d){showConsole(d.admin);}).catch(function(){});
</script>
</body>
</html>`;
}
