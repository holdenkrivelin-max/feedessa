// Circular avatar PNG for Open Graph share cards (src/share/card.js): an uploaded photo, a drawn avatar or the
// coloured initial, exactly as the person chose it.
const sharp = require('sharp');
const { db } = require('../db');
const storage = require('../storage');
const av = require('./avatars');

async function avatarPng(username, size = 150) {
  const u = await db.get(`SELECT u.id, u.username, u.display_name, u.standing, ${av.avatarCols('u')} FROM users u WHERE lower(u.username) = lower(?)`, [String(username || '')]);
  if (!u || u.standing === 'banned') return null;
  const a = av.avatarOf(u);
  const circle = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`);
  let base;
  if (a.kind === 'photo') {
    try { base = await sharp(await storage.read(u.av_media)).resize(size, size, { fit: 'cover' }).png().toBuffer(); }
    catch { base = null; }
  }
  if (!base) {
    const initial = (String(u.display_name || u.username).trim()[0] || '?').toUpperCase();
    base = await sharp(Buffer.from(av.avatarSvg(a.kind === 'photo' ? { kind: 'initials', color: a.color } : a, initial, size))).resize(size, size).png().toBuffer();
  }
  const ring = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 - 3}" fill="none" stroke="#fbf6ea" stroke-width="6"/></svg>`);
  return sharp(base).composite([{ input: circle, blend: 'dest-in' }, { input: ring }]).png().toBuffer();
}

module.exports = { avatarPng };
