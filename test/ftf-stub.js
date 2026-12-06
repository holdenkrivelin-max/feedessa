// Local stand-in for the outside services Feed the Feed / Digital Tags call (Open*Facts, Overpass, Nominatim,
// Photon, Open-Meteo), served from fixtures in test/fixtures. Used by ftf.test.js and e2e-ftf.js only.
const fs = require('fs');
const path = require('path');
const http = require('http');
const FIX = path.join(__dirname, 'fixtures');
const off = (code) => JSON.parse(fs.readFileSync(path.join(FIX, 'off', code + '.json'), 'utf8'));
function startStub() {
  const hits = { off: 0, overpass: 0, nominatim: 0 };
  const overpass = fs.readFileSync(path.join(FIX, 'overpass-paris.json'), 'utf8');
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    let m;
    if ((m = u.pathname.match(/^\/(off|obf|opf|opff)\/api\/v2\/product\/(\d+)\.json$/))) {
      hits.off++;
      const code = m[2]; const db = m[1];
      if (code === '4000000000007') return json(503, { error: 'down' });
      if (db === 'off' && fs.existsSync(path.join(FIX, 'off', code + '.json'))) return json(200, off(code));
      return json(404, { status: 0, status_verbose: 'product not found' });
    }
    if (u.pathname === '/overpass') { hits.overpass++; let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => json(200, overpass)); return; }
    if (u.pathname === '/nominatim/search') { hits.nominatim++; const q = (u.searchParams.get('q') || '').toLowerCase(); return json(200, q.startsWith('paris') ? [{ name: 'Paris', display_name: 'Paris, Île-de-France, France', lat: '48.8566', lon: '2.3522' }] : []); }
    if (u.pathname === '/nominatim/reverse') return json(200, { address: { city: 'Paris', suburb: 'Le Marais' }, display_name: 'Le Marais, Paris' });
    if (u.pathname.startsWith('/photon')) return json(200, { features: [] });
    if (u.pathname.startsWith('/meteo')) return json(200, { results: [] });
    json(404, {});
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, hits, base: `http://127.0.0.1:${srv.address().port}` })));
}

const stubEnv = (base) => ({ GEOCODER_DISABLED: '0', NOMINATIM_URL: base + '/nominatim', PHOTON_URL: base + '/photon', GEOCODE_FALLBACK_URL: base + '/meteo', OVERPASS_URL: base + '/overpass',
  PRODUCT_DB_URLS: `openfoodfacts|${base}/off,openbeautyfacts|${base}/obf,openproductsfacts|${base}/opf,openpetfoodfacts|${base}/opff` });
module.exports = { startStub, stubEnv };
