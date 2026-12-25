import fs from 'fs';
const SOURCE = process.argv[2] || 'https://iptv-org.github.io/iptv/countries/us.m3u';
const OUT = process.argv[3] || 'out/playlist.m3u';
const PROBE = process.env.PROBE !== '0';
const CONC = 25, TMO = 5000;

const SPORTS = [
  ['ESPN HD', 'ESPN.HD.us2', 'ESPN'],
  ['ESPN2 HD', 'ESPN2.HD.us2', 'ESPN2'],
  ['ESPNU HD', 'ESPNU.HD.us2', 'ESPNU'],
  ['ESPN Deportes HD', 'ESPN.Deportes.HD.us2', 'ESPNDeportes'],
  ['Big Ten Network HD', 'Big.Ten.Network.HD.us2', 'BigTenNetwork'],
  ['NFL Network HD', 'NFL.Network.HD.us2', 'NFLNetwork'],
  ['NFL RedZone HD', 'NFL.RedZone.HD.us2', 'NFLRedZone'],
  ['FS1 HD', 'FS1.HD.us2', 'FoxSports1'],
  ['FS2 HD', 'FS2.HD.us2', 'FoxSports2'],
  ['CBS Sports Network HD', 'CBS.Sports.Network.HD.us2', 'CBSSportsNetwork'],
  ['Golf Channel HD', 'Golf.Channel.HD.us2', 'GolfChannel'],
  ['Tennis Channel HD', 'Tennis.Channel.HD.us2', 'TennisChannel'],
  ['WWE Network', 'WWE.Network.us2', 'WWE'],
];
const LOCAL_PORT = process.env.TVPORT || 8788;

const FOREIGN = /(spanish|espa[nñ]ol|german|french|hindi|urdu|arabic|chinese|korean|japanese|russian|portuguese|italian|polish|turkish|greek|vietnamese|tagalog|filipino|persian|farsi|bengali|punjabi|tamil|telugu|gujarati|marathi|thai|indonesian|dutch|swedish|norwegian|danish|finnish|czech|slovak|hungarian|romanian|bulgarian|croatian|serbian|bosnian|albanian|hebrew|amharic|swahili|somali|hong|kando|desi|bollywood)/i;

const EPG_ID_URL = 'https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz';
const norm = s => s.toLowerCase().replace(/\(.*?\)/g, '').replace(/\[.*?\]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const strip = s => norm(s).replace(/\s(channel|hd|sd)$/, '').replace(/\b(hd|sd)\b/g, '').replace(/\s+/g, ' ').trim();
async function buildEpgNameMap() {
  try {
    const buf = Buffer.from(await (await fetch(EPG_ID_URL, { headers: { 'User-Agent': 'Mozilla/5.0' } })).arrayBuffer());
    const zlib = await import('zlib');
    const ids = new Set([...zlib.gunzipSync(buf).toString('utf8').matchAll(/<channel id="([^"]+\.us2)"/g)].map(m => m[1]));
    const map = new Map();
    for (const id of ids) { const base = id.replace(/\.us2$/, ''); map.set(norm(base), id); map.set(strip(base), id); }
    console.log('epg map built: ' + ids.size + ' ids');
    return map;
  } catch (e) { console.log('epg map build FAILED: ' + e.message); return new Map(); }
}

function parse(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.startsWith('#EXTINF')) continue;
    const url = (lines.slice(i + 1, i + 4).find(x => x && !x.startsWith('#')) || '').trim();
    if (!url.startsWith('http')) continue;
    const name = (l.split(',').pop() || '').trim();
    const id = (l.match(/tvg-id="([^"]*)"/) || [])[1] || '';
    const group = (l.match(/group-title="([^"]*)"/) || [])[1] || 'Uncategorized';
    out.push({ name, id, group, url });
  }
  return out;
}

async function probe(url) {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), TMO);
    const r = await fetch(url, { signal: ac.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0', 'Icy-MetaData': '0' } });
    clearTimeout(t);
    if (!r.ok) { try { await r.body?.cancel(); } catch {} return false; }
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('video') || ct.includes('mpegurl') || ct.includes('octet-stream') || ct.includes('mp2t')) { try { await r.body?.cancel(); } catch {} return true; }
    const buf = new Uint8Array(4);
    try {
      const rd = r.body?.getReader();
      const got = await rd?.read();
      if (got?.value) { got.value.slice(0, 4).forEach((b, i) => { buf[i] = b; }); }
      await rd?.cancel();
    } catch {}
    return buf[0] === 0x47;
  } catch { return false; }
}

async function main() {
  console.log('fetching ' + SOURCE);
  const text = await (await fetch(SOURCE, { headers: { 'User-Agent': 'Mozilla/5.0' } })).text();
  let ch = parse(text);
  console.log('parsed ' + ch.length + ' entries');
  const seenName = new Set(), seenUrl = new Set();
  ch = ch.filter(c => {
    const k = c.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!k || seenName.has(k) || seenUrl.has(c.url)) return false;
    if (FOREIGN.test(c.name) || FOREIGN.test(c.group)) return false;
    seenName.add(k); seenUrl.add(c.url);
    return true;
  });
  console.log('deduped/filtered -> ' + ch.length);
  const epgMap = await buildEpgNameMap();
  if (epgMap.size) {
    let remapped = 0;
    for (const c of ch) {
      if (c.id && c.id.endsWith('.us2')) continue;
      const hit = epgMap.get(norm(c.name)) || epgMap.get(strip(c.name));
      if (hit) { c.id = hit; remapped++; }
    }
    console.log('tvg-ids aligned to epg: ' + remapped);
  }
  let live = ch;
  if (PROBE) {
    const queue = [...ch]; live = [];
    const workers = Array.from({ length: CONC }, async () => {
      while (queue.length) {
        const c = queue.shift();
        if (await probe(c.url)) live.push(c);
        process.stderr.write('.');
      }
    });
    await Promise.all(workers);
    console.log('\nlive -> ' + live.length);
    live.sort((a, b) => (a.name > b.name ? 1 : -1));
    const prevPath = 'out/prev.txt';
    let prev = null;
    try { prev = new Set(fs.readFileSync(prevPath, 'utf8').split('\n').filter(Boolean)); } catch {}
    if (prev && prev.size) {
      const kept = live.filter(c => prev.has(c.url));
      console.log('strict (passed previous run too) -> ' + kept.length);
      if (kept.length >= 150) {
        const dead = prev.size - kept.length;
        console.log('dropped since last probe: ' + dead);
        live = kept;
      } else console.log('intersection too small, ignoring prev');
    }
    fs.mkdirSync('out', { recursive: true });
    fs.writeFileSync(prevPath, live.map(c => c.url).join('\n') + '\n');
  }
  const L = ['#EXTM3U x-tvg-url="https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz"'];
  const PROXY_PORT = process.env.DLPORT || '7860';
  const DL_BASE = process.env.DLBL || 'https://dlstreams.pk/';
  const pretty = id => id.replace(/\.us2$/, '').split('.').map(w => /^[A-Z0-9]{2,}$/.test(w) ? w : w[0].toUpperCase() + w.slice(1)).join(' ').replace(/\s+/g, ' ');
  let prem = [];
  try { prem = JSON.parse(fs.readFileSync(new URL('./premium.json', import.meta.url), 'utf8')); } catch (e) { console.log('premium.json missing: ' + e.message); }
  for (const r of prem) {
    const nm = pretty(r.id);
    L.push(`#EXTINF:-1 tvg-id="${r.id}" tvg-name="${nm}" group-title="Premium HD",${nm}`);
    L.push(`http://127.0.0.1:${PROXY_PORT}/proxy/hls/manifest.m3u8?d=${encodeURIComponent(DL_BASE.replace(/\/$/, '') + '/watch.php?id=' + r.dl)}`);
  }
  console.log('premium rows: ' + prem.length);
  for (const [name, id, slug] of SPORTS) {
    L.push(`#EXTINF:-1 tvg-id="${id}" tvg-name="${name}" group-title="Sports Live",${name}`);
    L.push(`http://127.0.0.1:${LOCAL_PORT}/live/${slug}.m3u8`);
  }
  for (const c of live) {
    L.push(`#EXTINF:-1 tvg-id="${c.id}" tvg-name="${c.name}" group-title="${c.group}",${c.name}`);
    L.push(c.url);
  }
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(OUT, L.join('\n') + '\n');
  fs.writeFileSync('out/index.html', `<meta http-equiv="refresh" content="0;url=playlist.m3u">`)
  console.log('wrote ' + OUT + ' with ' + (SPORTS.length + live.length) + ' channels');
}
main();
