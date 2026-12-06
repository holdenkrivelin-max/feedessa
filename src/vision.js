// Pluggable vision-tagging hook. ACTIVE ONLY when VISION_API_KEY is set; otherwise returns null and
// the app never invents tags. Speaks the OpenAI-compatible chat-completions protocol with an image
// input, so it works with OpenAI, xAI, OpenRouter, or any compatible gateway:
//   VISION_API_KEY   (required to enable)
//   VISION_API_URL   default https://api.openai.com/v1/chat/completions
//   VISION_MODEL     default gpt-4o-mini
const fs = require('fs');
const sharp = require('sharp');
const CATS = require('./categories');

const enabled = () => !!process.env.VISION_API_KEY;

async function analyze(file, mime) {
  if (!enabled() || !mime.startsWith('image/')) return null;
  try {
    const jpeg = await sharp(file).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    const prompt = `Look at this photo. Reply with ONLY compact JSON: {"subject": "what the photo shows, <=6 words, or null", "attraction": "the specific main attraction (painting, dish, film, product…) if identifiable else null", "whole": "the whole it belongs to (exhibit, restaurant, theater, store…) if identifiable else null", "category": one of ${JSON.stringify(CATS.map((c) => c.slug))} or null}. Use null when unsure. Never guess.`;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch(process.env.VISION_API_URL || 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.VISION_API_KEY}` },
      body: JSON.stringify({
        model: process.env.VISION_MODEL || 'gpt-4o-mini', max_tokens: 200, temperature: 0,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + jpeg.toString('base64') } }] }],
      }),
      signal: ctl.signal,
    }).finally(() => clearTimeout(t));
    if (!r.ok) throw new Error('vision ' + r.status);
    const j = await r.json();
    const txt = j.choices?.[0]?.message?.content || '';
    const m = txt.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const o = JSON.parse(m[0]);
    const clean = (v) => (typeof v === 'string' && v.trim() && v.toLowerCase() !== 'null' ? v.trim().slice(0, 80) : null);
    const category = CATS.find((c) => c.slug === o.category)?.slug || null;
    return { subject: clean(o.subject), attraction: clean(o.attraction), whole: clean(o.whole), category };
  } catch (e) {
    require('./log').warn('vision.skipped', { err: e.message });
    return null;
  }
}
module.exports = { analyze, enabled };
