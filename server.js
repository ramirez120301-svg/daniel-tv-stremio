const http = require('http');
const https = require('https');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 10000);
const DEFAULT_M3U = process.env.DEFAULT_M3U || '';
const DEFAULT_EPG = process.env.DEFAULT_EPG || '';
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map();

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function encodeConfig(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

function decodeConfig(value) {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

function getConfig(pathname) {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length > 1 && parts[0] !== 'catalog' && parts[0] !== 'meta' && parts[0] !== 'stream') {
    try { return decodeConfig(parts[0]); } catch (_) {}
  }
  return { m3u: DEFAULT_M3U, epg: DEFAULT_EPG };
}

function fetchText(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https://') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'Daniel-TV/1.0' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchText(new URL(res.headers.location, url).toString()).then(resolve, reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
      let data = '';
      res.setEncoding('utf8');
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
  });
}

function attr(line, key) {
  const m = line.match(new RegExp(`${key}="([^"]*)"`, 'i'));
  return m ? m[1] : '';
}

function parseM3U(text) {
  const lines = text.split(/\r?\n/);
  const channels = [];
  let pending = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const comma = line.indexOf(',');
      pending = {
        name: comma >= 0 ? line.slice(comma + 1).trim() : 'Canal',
        group: attr(line, 'group-title') || 'Otros',
        logo: attr(line, 'tvg-logo'),
        country: attr(line, 'tvg-country'),
        language: attr(line, 'tvg-language')
      };
    } else if (pending && !line.startsWith('#')) {
      pending.url = line;
      channels.push(pending);
      pending = null;
    }
  }
  return channels;
}

function categoryFor(c) {
  const s = `${c.name} ${c.group} ${c.country} ${c.language}`.toLowerCase();
  if (/sport|deport|espn|fox sports|tnt sports|nba|nfl|mlb|nhl|ufc|f1|formula/.test(s)) return 'Deportes';
  if (/mex|méxico|mexico|mx|azteca|televisa|las estrellas|canal 5|foro tv|adn40|imagen/.test(s)) return 'México';
  if (/usa|united states|american|abc|cbs|nbc|cnn|fox news/.test(s)) return 'Estados Unidos';
  return c.group || 'Otros';
}

async function getChannels(config) {
  if (!config.m3u) return [];
  const key = config.m3u;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.time < CACHE_MS) return hit.channels;
  const text = await fetchText(config.m3u);
  const channels = parseM3U(text).map((c, i) => ({
    ...c,
    id: `danieltv:${i}:${Buffer.from(c.name).toString('base64url')}`,
    category: categoryFor(c)
  }));
  cache.set(key, { time: Date.now(), channels });
  return channels;
}

function manifest(config) {
  return {
    id: 'com.danieltv.iptv',
    version: '1.0.0',
    name: 'Daniel TV',
    description: 'TV en vivo desde tus playlists M3U/M3U8, con categorías para Deportes, México, Estados Unidos y más.',
    resources: ['catalog', 'meta', 'stream'],
    types: ['tv'],
    idPrefixes: ['danieltv:'],
    catalogs: [{
      type: 'tv',
      id: 'live',
      name: 'Daniel TV',
      extra: [
        { name: 'search', isRequired: false },
        { name: 'genre', isRequired: false, options: ['Deportes', 'México', 'Estados Unidos', 'Otros'] }
      ]
    }],
    behaviorHints: {
      configurable: true,
      configurationRequired: !config.m3u
    }
  };
}

function configureHtml() {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Daniel TV</title><style>body{font-family:system-ui;background:#111;color:#eee;max-width:760px;margin:40px auto;padding:20px}.card{background:#1d1d1d;border-radius:18px;padding:28px}input{width:100%;box-sizing:border-box;padding:13px;margin:8px 0 18px;border-radius:10px;border:1px solid #444;background:#111;color:#fff}button{padding:13px 18px;border:0;border-radius:10px;font-weight:700;cursor:pointer}code{word-break:break-all}a{color:#8ab4ff}</style></head><body><div class="card"><h1>📺 Daniel TV</h1><p>Introduce una playlist M3U/M3U8 que tengas derecho a utilizar.</p><label>URL M3U/M3U8</label><input id="m3u" placeholder="https://ejemplo.com/lista.m3u"><label>EPG XMLTV (opcional)</label><input id="epg" placeholder="https://ejemplo.com/epg.xml"><button onclick="go()">Generar URL para Stremio</button><p id="out"></p></div><script>function go(){const m3u=document.getElementById('m3u').value.trim();const epg=document.getElementById('epg').value.trim();if(!m3u)return alert('Escribe una URL M3U/M3U8');const cfg={m3u,epg};const enc=btoa(unescape(encodeURIComponent(JSON.stringify(cfg)))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');const url=location.origin+'/'+enc+'/manifest.json';document.getElementById('out').innerHTML='<b>URL de instalación:</b><br><code>'+url+'</code><br><br><a href="stremio://'+location.host+'/'+enc+'/manifest.json">Abrir en Stremio</a>';}</script></body></html>`;
}

async function handler(req, res) {
  try {
    const u = new URL(req.url, `http://localhost:${PORT}`);
    const config = getConfig(u.pathname);

    if (u.pathname === '/' || u.pathname === '/configure') {
      return send(res, 200, configureHtml(), 'text/html; charset=utf-8');
    }
    if (u.pathname === '/manifest.json' || u.pathname.endsWith('/manifest.json')) {
      return send(res, 200, manifest(config));
    }

    const catalog = u.pathname.match(/\/catalog\/tv\/live(?:\/[^/]*)?\.json$/);
    if (catalog) {
      let channels = await getChannels(config);
      const search = u.searchParams.get('search');
      const genre = u.searchParams.get('genre');
      if (search) channels = channels.filter(c => c.name.toLowerCase().includes(search.toLowerCase()));
      if (genre) channels = channels.filter(c => c.category === genre);
      return send(res, 200, { metas: channels.slice(0, 200).map(c => ({
        id: c.id,
        type: 'tv',
        name: c.name,
        poster: c.logo || undefined,
        posterShape: 'landscape',
        description: `${c.category} · ${c.group}`,
        genres: [c.category]
      })) });
    }

    const meta = u.pathname.match(/\/meta\/tv\/([^/]+)\.json$/);
    if (meta) {
      const id = decodeURIComponent(meta[1]);
      const c = (await getChannels(config)).find(x => x.id === id);
      if (!c) return send(res, 404, { error: 'Canal no encontrado' });
      return send(res, 200, { meta: {
        id: c.id,
        type: 'tv',
        name: c.name,
        poster: c.logo || undefined,
        posterShape: 'landscape',
        description: `${c.category} · ${c.group}`
      }});
    }

    const stream = u.pathname.match(/\/stream\/tv\/([^/]+)\.json$/);
    if (stream) {
      const id = decodeURIComponent(stream[1]);
      const c = (await getChannels(config)).find(x => x.id === id);
      if (!c) return send(res, 200, { streams: [] });
      return send(res, 200, { streams: [{
        name: 'Daniel TV',
        title: `${c.name} · ${c.category}`,
        url: c.url,
        behaviorHints: { notWebReady: true }
      }] });
    }

    return send(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error(err);
    return send(res, 500, { error: err.message });
  }
}

http.createServer(handler).listen(PORT, '0.0.0.0', () => {
  console.log(`Daniel TV listening on ${PORT}`);
});
