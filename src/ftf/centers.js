// An OpenStreetMap place -> the app's followable place (a center carrying osm_ref). Shared by Beck's Follow,
// product tags made at a public place, and place claims. Race-safe on centers_osm_ref.
const { db, slugify, findOrCreateCenter } = require('../lib');

async function centerForOsmPlace(p, me) {
  let c = await db.get('SELECT id, name FROM centers WHERE osm_ref = ?', [p.ref]);
  if (c) return c;
  const slug = slugify(p.name);
  const free = slug && await db.get('SELECT id, name FROM centers WHERE slug = ? AND parent_id IS NULL AND osm_ref IS NULL', [slug]);
  if (free) {
    const r = await db.run('UPDATE centers SET osm_ref = ?, lat = ?, lng = ?, place_kind = ? WHERE id = ? AND osm_ref IS NULL', [p.ref, p.lat, p.lng, p.kind, free.id]).catch(() => ({ changes: 0 }));
    if (r.changes) return free;
  } else if (slug && !(await db.get('SELECT 1 AS x FROM centers WHERE slug = ? AND parent_id IS NULL', [slug]))) {
    const id = await findOrCreateCenter([p.name], me);
    const r = await db.run('UPDATE centers SET osm_ref = ?, lat = ?, lng = ?, place_kind = ? WHERE id = ? AND osm_ref IS NULL', [p.ref, p.lat, p.lng, p.kind, id]).catch(() => ({ changes: 0 }));
    if (r.changes) return { id, name: p.name };
  }
  c = await db.get('SELECT id, name FROM centers WHERE osm_ref = ?', [p.ref]);
  if (c) return c;
  const id = await db.insert('INSERT OR IGNORE INTO centers (name, slug, parent_id, created_by, osm_ref, lat, lng, place_kind) VALUES (?,?,?,?,?,?,?,?)',
    [p.name.slice(0, 80), `${slug || 'place'}-${p.ref.replace(/\D+/g, '').slice(-8)}`, null, me, p.ref, p.lat, p.lng, p.kind]);
  return id ? { id, name: p.name } : db.get('SELECT id, name FROM centers WHERE osm_ref = ?', [p.ref]);
}
module.exports = { centerForOsmPlace };
