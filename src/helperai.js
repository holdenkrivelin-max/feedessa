// Optional AI for Becka and Beck (BECKA_AI_API_KEY / _URL / _MODEL, any OpenAI-compatible endpoint).
// It only expands the user's words into related topic phrases; both helpers then match those phrases
// against real records and the built-in knowledge base. With no key, everything works on keywords alone.
async function expandTerms(text, { who = 'becka' } = {}) {
  if (!process.env.BECKA_AI_API_KEY) return { terms: [], used: false };
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 12000);
    const r = await fetch(process.env.BECKA_AI_API_URL || 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.BECKA_AI_API_KEY}` },
      body: JSON.stringify({
        model: process.env.BECKA_AI_MODEL || 'gpt-4o-mini', max_tokens: 200, temperature: 0,
        messages: [
          { role: 'system', content: 'Expand the user\'s interests into related search topics. Reply with ONLY a JSON array of 3 to 12 short topic phrases (1-4 words). No proper names of specific people, brands, or places you are not certain exist. No commentary.' },
          { role: 'user', content: String(text).slice(0, 400) },
        ],
      }),
      signal: ctl.signal,
    }).finally(() => clearTimeout(t));
    if (!r.ok) throw new Error(`${who}-ai ${r.status}`);
    const j = await r.json();
    const txt = j.choices?.[0]?.message?.content || '';
    const m = txt.match(/\[[\s\S]*\]/);
    if (!m) return { terms: [], used: true };
    const arr = JSON.parse(m[0]);
    const terms = (Array.isArray(arr) ? arr : []).map((x) => String(x || '').trim()).filter((x) => x.length >= 2 && x.length <= 60).slice(0, 12);
    return { terms, used: true };
  } catch (e) {
    require('./log').warn(`${who}_ai.skipped`, { err: e.message });
    return { terms: [], used: false, error: true };
  }
}
module.exports = { expandTerms, enabled: () => !!process.env.BECKA_AI_API_KEY };
