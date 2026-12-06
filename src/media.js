const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const sharp = require('sharp');
const exifr = require('exifr');

// Read GPS + capture time from an image BEFORE metadata is stripped.
async function readExif(file, mime) {
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) return {};
  try {
    const g = await exifr.gps(file);
    if (g && Number.isFinite(g.latitude) && Number.isFinite(g.longitude) && Math.abs(g.latitude) <= 90 && Math.abs(g.longitude) <= 180) return { lat: g.latitude, lng: g.longitude };
  } catch { /* no exif */ }
  return {};
}

// Strip all metadata (EXIF GPS etc.) so uploads never leak location; auto-rotate per EXIF orientation.
async function sanitizeImage(file, mime) {
  if (!/^image\/(jpeg|png|webp)$/.test(mime)) return; // gif left as-is
  const tmp = file + '.tmp';
  try {
    await sharp(file, { failOn: 'error', limitInputPixels: 80e6 }).rotate().toFile(tmp);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw new Error('That image could not be read. Try a different file.');
  }
}

let ffmpegOk = null;
function hasFfmpeg() {
  if (ffmpegOk !== null) return Promise.resolve(ffmpegOk);
  return new Promise((r) => execFile('ffmpeg', ['-version'], (e) => r((ffmpegOk = !e))));
}
// Best effort: remove container metadata (GPS tags) from videos when ffmpeg is installed.
async function sanitizeVideo(file, mime) {
  if (!(await hasFfmpeg())) return false;
  const ext = path.extname(file);
  const tmp = file + '.strip' + ext;
  const fmt = mime === 'video/webm' ? 'webm' : mime === 'video/quicktime' ? 'mov' : 'mp4';
  return new Promise((resolve) => {
    execFile('ffmpeg', ['-y', '-i', file, '-map', '0', '-c', 'copy', '-map_metadata', '-1', '-f', fmt, tmp], { timeout: 60000 }, (err) => {
      if (err || !fs.existsSync(tmp) || fs.statSync(tmp).size === 0) { fs.rmSync(tmp, { force: true }); return resolve(false); }
      fs.renameSync(tmp, file); resolve(true);
    });
  });
}

// Validate real content type of images (don't trust the client's mimetype).
async function verifyImage(file, mime) {
  if (!mime.startsWith('image/')) return;
  try { await sharp(file).metadata(); } catch { throw new Error('That file is not a valid image.'); }
}

async function processUpload(file) {
  const abs = file.path; // temp location; storage.save() moves it to its final home
  let exif = {};
  if (file.mimetype.startsWith('image/')) {
    await verifyImage(abs, file.mimetype);
    exif = await readExif(abs, file.mimetype);
    await sanitizeImage(abs, file.mimetype);
  } else {
    await sanitizeVideo(abs, file.mimetype);
  }
  return { exif, abs };
}
module.exports = { processUpload, readExif };
