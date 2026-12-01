// WedFlow Tracker - standalone analytics dashboard (localhost only)
// Reads login/activity from the main project's Postgres DB and accepts
// browser events via POST /api/track (stored in events.jsonl).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const PORT = process.env.PORT || 5050;
const EVENTS_FILE = path.join(__dirname, 'events.jsonl');
const BACKEND_ENV = 'D:/marriage/wedflow-codeflare/backend/.env';

// DATABASE_URL comes from env (Render) or falls back to the backend .env locally
function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const env = fs.readFileSync(BACKEND_ENV, 'utf8');
    const m = env.match(/^DATABASE_URL=(.+)$/m);
    return m ? m[1].trim() : null;
  } catch { return null; }
}

const pool = new Pool({ connectionString: loadDatabaseUrl() });

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', c => data += c);
    req.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
  });
}

function readEvents() {
  try {
    return fs.readFileSync(EVENTS_FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

// --- GeoIP lookup (json.geoiplookup.io) with in-memory cache ---
const geoCache = new Map();
function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  return (xff ? xff.split(',')[0].trim() : req.socket.remoteAddress || '').replace('::ffff:', '');
}
function isPrivateIp(ip) {
  return !ip || ip === '127.0.0.1' || ip === '::1' || ip.startsWith('10.') || ip.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}
async function geo(ip) {
  if (isPrivateIp(ip)) return null;
  if (geoCache.has(ip)) return geoCache.get(ip);
  let g = null;
  try {
    const r = await fetch(`https://json.geoiplookup.io/${ip}`, { signal: AbortSignal.timeout(5000) });
    if (r.ok) {
      const d = await r.json();
      const parts = [d.city, d.region_name, d.country_name || d.country_code].filter(Boolean);
      if (parts.length) g = parts.join(', ');
    }
  } catch {}
  geoCache.set(ip, g);
  return g;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

  // Browser tracker snippet
  if (url.pathname === '/tracker.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript' });
    return res.end(`(function(){var E=new URL((document.currentScript&&document.currentScript.src)||'https://wedflow-tracker.onrender.com/tracker.js').origin+'/api/track';function s(e){try{navigator.sendBeacon?navigator.sendBeacon(E,JSON.stringify(e)):fetch(E,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(e)});}catch(_){}}s({type:'pageview',path:location.pathname+location.search,ts:Date.now()});document.addEventListener('click',function(ev){var t=ev.target;var el=t&&t.closest?t.closest('button,a,[role=button],input[type=submit]'):null;if(!el)return;var txt=(el.innerText||el.value||el.getAttribute('aria-label')||'').trim().slice(0,120);s({type:'click',path:location.pathname,element:el.tagName.toLowerCase(),text:txt,ts:Date.now()});},true);})();`);
  }

  // Receive browser events
  if (url.pathname === '/api/track' && req.method === 'POST') {
    const body = await readBody(req);
    if (body) {
      const ip = clientIp(req);
      const location = await geo(ip);
      fs.appendFileSync(EVENTS_FILE, JSON.stringify({ ...body, ip, location, receivedAt: new Date().toISOString() }) + '\n');
    }
    return json(200, { ok: true });
  }

  // Backend activity log (logins, uploads, etc.) from Postgres
  if (url.pathname === '/api/activity') {
    try {
      const r = await pool.query(
        `SELECT a.id, a.action, a.description, a.ip_address, a.user_agent, a.created_at,
                u.email, u.first_name, u.last_name
         FROM user_activity_log a
         LEFT JOIN users u ON u.id = a.user_id
         ORDER BY a.created_at DESC LIMIT 500`
      );
      const ips = [...new Set(r.rows.map(x => (x.ip_address || '').replace('::ffff:', '')).filter(Boolean))];
      await Promise.all(ips.map(ip => geo(ip)));
      const rows = r.rows.map(x => ({ ...x, location: geoCache.get((x.ip_address || '').replace('::ffff:', '')) || null }));
      return json(200, { events: rows });
    } catch (e) {
      return json(500, { error: e.message });
    }
  }

  // Browser events
  if (url.pathname === '/api/events') {
    const events = readEvents();
    const f = url.searchParams.get('type');
    return json(200, { events: f ? events.filter(e => e.type === f) : events });
  }

  // Dashboard UI
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(DASHBOARD_HTML);
  }

  json(404, { error: 'not found' });
});

const DASHBOARD_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>WedFlow Tracker</title>
<style>body{font-family:system-ui;background:#0f0f13;color:#eee;margin:0;padding:20px}h1{color:#d4af37}table{width:100%;border-collapse:collapse;font-size:13px;margin-top:12px}td,th{border-bottom:1px solid #2e2e3e;padding:8px;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:280px}th{color:#d4af37;position:sticky;top:0;background:#0f0f13}input{background:#1a1a24;border:1px solid #2e2e3e;color:#eee;padding:8px;border-radius:6px;width:300px;margin-right:8px}.wrap{overflow:auto;max-height:75vh}</style></head><body>
<h1>WedFlow Tracker</h1>
<p>Logins &amp; backend activity (Postgres) + browser events. Auto-refreshes every 15s.</p>
<input id="q" placeholder="Filter..." oninput="render()">
<h3>Backend Activity (logins, uploads, reminders...)</h3><div class="wrap"><table id="t1"><thead><tr><th>Time (IST)</th><th>User</th><th>Action</th><th>Description</th><th>IP</th><th>Location</th></tr></thead><tbody></tbody></table></div>
<h3>Browser Events (clicks / pageviews)</h3><div class="wrap"><table id="t2"><thead><tr><th>Time</th><th>Type</th><th>Path</th><th>Element</th><th>Text</th><th>IP</th><th>Location</th></tr></thead><tbody></tbody></table></div>
<script>
let A=[],E=[];
async function load(){try{A=(await(await fetch('/api/activity')).json()).events||[];E=(await(await fetch('/api/events')).json()).events||[];render();}catch(e){}}
function esc(s){return (s||'').toString().replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));}
function ist(d){return new Date(d).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'});}
function render(){const q=(document.getElementById('q').value||'').toLowerCase();
 document.querySelector('#t1 tbody').innerHTML=A.filter(r=>JSON.stringify(r).toLowerCase().includes(q)).slice(0,300).map(r=>'<tr><td>'+ist(r.created_at)+'</td><td>'+(esc(r.email)||'-')+'</td><td>'+esc(r.action)+'</td><td>'+esc(r.description)+'</td><td>'+esc(r.ip_address)+'</td><td>'+esc(r.location||'')+'</td></tr>').join('');
 document.querySelector('#t2 tbody').innerHTML=E.filter(r=>JSON.stringify(r).toLowerCase().includes(q)).slice(0,300).map(r=>'<tr><td>'+ist(r.ts?r.ts:r.receivedAt)+'</td><td>'+esc(r.type)+'</td><td>'+esc(r.path)+'</td><td>'+esc(r.element||'')+'</td><td>'+esc(r.text||'')+'</td><td>'+esc(r.ip||'')+'</td><td>'+esc(r.location||'')+'</td></tr>').join('');}
load();setInterval(load,15000);
</script></body></html>`;

server.listen(PORT, () => console.log(`WedFlow Tracker → http://localhost:${PORT}`));
