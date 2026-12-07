#!/usr/bin/env node
// Public figures, celebrities and their official channels: verify each OFFICIAL feed (their own YouTube channel or
// blog) and merge the ones that work into src/sources/catalog.json as kind "figure". Never a fan or parody account,
// never an invented one: a figure whose official feed doesn't verify is simply left out.
//   node tools/sources/figures.js [--write] [--drop slug1,slug2]
// Existing catalog sources that are themselves a person (e.g. Marques Brownlee) get the "public-figure" tag.
const fs = require('fs');
const path = require('path');
const { get } = require('../../src/sources/fetcher');
const { parseFeed } = require('../../src/sources/parse');
const kb = require('../../src/knowledge');

const OUT = path.join(__dirname, '../../src/sources/catalog.json');
const args = process.argv.slice(2);
const DROP = new Set(String((args[args.indexOf('--drop') + 1]) || '').split(',').filter((x) => x && !x.startsWith('--')));
const MAX_AGE = 150 * 864e5;
const yt = (id) => ({ homepage: `https://www.youtube.com/channel/${id}`, feed: `https://www.youtube.com/feeds/videos.xml?channel_id=${id}` });
// [name, tag (celebrity | public-figure), channel id or {homepage, feed}, why, topic slugs (category/topic)]
const F = [
  ['Taylor Swift', 'celebrity', 'UCqECaJ8Gagnn7YCbPEzWH6g', 'Taylor Swift’s official channel: new music videos, lyric videos and releases.', 'entertainment/music'],
  ['Beyoncé', 'celebrity', 'UCuHzBCaKmtaLcRAOoazhCPA', 'Beyoncé’s official channel: music videos, films and performances.', 'entertainment/music'],
  ['Billie Eilish', 'celebrity', 'UCiGm_E4ZwYSHV3bcW1pnSeQ', 'Billie Eilish’s official channel: music videos and behind-the-scenes.', 'entertainment/music'],
  ['Ed Sheeran', 'celebrity', 'UC0C-w0YjGpqDXGB8IHb662A', 'Ed Sheeran’s official channel: new songs, live sessions and videos.', 'entertainment/music'],
  ['Ariana Grande', 'celebrity', 'UC9CoOnJkIBMdeijd9qYoT_g', 'Ariana Grande’s official channel: music videos and performances.', 'entertainment/music'],
  ['Lady Gaga', 'celebrity', 'UCNL1ZadSjHpjm4q9j2sVtOA', 'Lady Gaga’s official channel: music videos, performances and releases.', 'entertainment/music'],
  ['Shakira', 'celebrity', 'UCYLNGLIzMhRTi6ZOLjAPSmw', 'Shakira’s official channel: music videos and performances.', 'entertainment/music'],
  ['BTS', 'celebrity', 'UCLkAepWjdylmXSltofFvsYQ', 'BANGTANTV, the official BTS channel: videos, episodes and performances.', 'entertainment/music'],
  ['Snoop Dogg', 'celebrity', 'UC-OO324clObi3H-U0bP77dw', 'Snoop Dogg’s official channel: music, shows and collaborations.', 'entertainment/music'],
  ['Dwayne “The Rock” Johnson', 'celebrity', 'UCBdw4dLCLLHmTgAOnW4V0hQ', 'Dwayne “The Rock” Johnson’s official channel: films, training and projects.', 'entertainment/film sports/fitness-training'],
  ['Kevin Hart', 'celebrity', 'UCldUDp1ZdJPh1r2NxTIMOEA', 'Kevin Hart’s official channel: stand-up, shows and films.', 'entertainment/comedy entertainment/film'],
  ['Will Smith', 'celebrity', 'UCKuHFYu3smtrl2AwwMOXOlg', 'Will Smith’s official channel: films, music and projects.', 'entertainment/film'],
  ['Trevor Noah', 'celebrity', 'UC8bTQzxgvKkXDAaWkeuUlkg', 'Trevor Noah’s official channel: stand-up and conversations.', 'entertainment/comedy'],
  ['MrBeast', 'celebrity', 'UCX6OQ3DkcsbYNE6H8uQQuVA', 'MrBeast’s official channel: big challenge videos and giveaways.', 'entertainment/tv-streaming'],
  ['Oprah Winfrey', 'celebrity', 'UChFnGuCZ_Fb4DhbxRm9N9UQ', 'Oprah’s official channel: conversations, book club and wellbeing.', 'entertainment/books-literature lifestyle/wellness'],
  ['Michelle Obama', 'public-figure', 'UC64L9OK6WkM0STVxysAWBuA', 'Michelle Obama’s official channel: her podcast, books and conversations.', 'entertainment/books-literature lifestyle/relationships'],
  ['Bill Gates', 'public-figure', 'UCnEiGCE13SUI7ZvojTAVBKw', 'Bill Gates’s official channel: technology, health, climate and books.', 'technology/artificial-intelligence news/climate'],
  ['Sam Altman', 'public-figure', { homepage: 'https://blog.samaltman.com', feed: 'https://blog.samaltman.com/posts.atom' }, 'Sam Altman’s own blog: essays on AI, startups and the future.', 'technology/artificial-intelligence business/startups'],
  ['StarTalk with Neil deGrasse Tyson', 'public-figure', 'UCqoAEDirJPjEUFcF2FklnBA', 'StarTalk, Neil deGrasse Tyson’s official show about space and science.', 'technology/space education/science-explainers'],
  ['Casey Neistat', 'public-figure', 'UCtinbF-Q-fVthA0qrFQTgXQ', 'Casey Neistat’s official channel: filmmaking, New York and travel.', 'entertainment/film travel/travel-photography'],
  ['Vlogbrothers (Hank and John Green)', 'public-figure', 'UCGaVdbSav8xWuFWTadK6loA', 'Hank and John Green’s official channel: ideas, books and science.', 'education/science-explainers entertainment/books-literature'],
  ['Cristiano Ronaldo', 'celebrity', 'UCtxD0x6AuNNqdXO9Wp5GHew', 'Cristiano Ronaldo’s official channel: football, training and life.', 'sports/soccer'],
  ['Neymar Jr', 'celebrity', 'UC5da8mf7_m2eLIlq-GUyxRw', 'Neymar Jr’s official channel: football and behind the scenes.', 'sports/soccer'],
  ['Kylian Mbappé', 'celebrity', 'UCTiJGWJiDJYlMQYUchNrHkA', 'Kylian Mbappé’s official channel: football and his projects.', 'sports/soccer'],
  ['Serena Williams', 'celebrity', 'UCxk_lkotPZrXTqYLPn07nSQ', 'Serena Williams’s official channel: tennis, business and life.', 'sports/tennis-racket'],
  ['Stephen Curry', 'celebrity', 'UC_PXxlBAEnFUXy2Z240jcrQ', 'Stephen Curry’s official channel: basketball and behind the scenes.', 'sports/basketball'],
  ['Gordon Ramsay', 'celebrity', 'UCIEv3lZ_tNXHzL3ox-_uUGQ', 'Gordon Ramsay’s official channel: recipes, restaurants and cooking tips.', 'food/home-cooking food/restaurants-dining'],
  ['Jamie Oliver', 'celebrity', 'UCpSgg_ECBj25s9moCDfSTsA', 'Jamie Oliver’s official channel: easy recipes and home cooking.', 'food/home-cooking'],
  ['Martha Stewart', 'celebrity', 'UC6JBm9OAkpI6NUBV_NsLxTA', 'Martha Stewart’s official channel: cooking, baking, home and garden.', 'food/baking lifestyle/home-interiors'],
  ['Joshua Weissman', 'public-figure', 'UChBEbMKI1eCcejTtmI32UEw', 'Joshua Weissman’s official channel: recipes and food made from scratch.', 'food/home-cooking'],
  ['Gary Vaynerchuk', 'public-figure', 'UCctXZhXmG-kf3tlIXgVZUlw', 'Gary Vaynerchuk’s official channel: marketing, business and media.', 'business/marketing business/startups'],
  ['The Diary Of A CEO with Steven Bartlett', 'public-figure', 'UCGq-a57w-aPwyi3pW7XLiHw', 'Steven Bartlett’s official podcast channel: long talks with founders and experts.', 'business/startups business/leadership'],
  ['Simon Sinek', 'public-figure', 'UCPmfPl-BsCd3wmE8i45LAoA', 'Simon Sinek’s official channel: leadership, purpose and teams.', 'business/leadership'],
  ['Ali Abdaal', 'public-figure', 'UCoOae5nYA7VqaXzerajD0lg', 'Ali Abdaal’s official channel: productivity, study and careers.', 'education/productivity-study business/careers'],
  ['NikkieTutorials', 'celebrity', 'UCzTKskwIc_-a0cGvCXA848Q', 'Nikkie de Jager’s official channel: makeup tutorials and reviews.', 'fashion/makeup'],
  ['Drew Binsky', 'public-figure', 'UC0Ize0RLIbGdH5x4wI45G-A', 'Drew Binsky’s official channel: travel to every country, culture first.', 'travel/cultural-travel travel/city-guides'],
];
// Already in the catalog and themselves a person: tag them so Beck can show them as public figures.
const PEOPLE = ['marques-brownlee-mkbhd', 'lex-fridman-podcast', 'mark-rober', 'seth-godin', 'joshua-weissman', 'ali-abdaal'];

const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const words = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2 && !['the', 'and', 'official'].includes(w));
const keys = new Set(kb.TOPICS.map((t) => t.key));

(async () => {
  const cat = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  const have = new Set(cat.sources.map((s) => s.feed));
  const ok = []; const bad = [];
  for (const [name, tag, ch, why, topics] of F) {
    const slug = 'fig-' + slugify(name);
    const { homepage, feed } = typeof ch === 'string' ? yt(ch) : ch;
    const tks = topics.split(' ');
    for (const k of tks) if (!keys.has(k)) throw new Error(`${name}: unknown topic ${k}`);
    if (DROP.has(slug)) { bad.push([name, 'dropped by hand']); continue; }
    if (have.has(feed)) { bad.push([name, 'already in catalog']); continue; }
    try {
      const r = await get(feed, { timeoutMs: 20000 });
      const f = parseFeed(r.text, { base: r.url });
      if (f.items.length < 3) throw new Error(`only ${f.items.length} items`);
      if (Date.now() - Date.parse(f.items[0].publishedAt) > MAX_AGE) throw new Error('stale: newest ' + f.items[0].publishedAt.slice(0, 10));
      const a = words(name); const b = String(f.title || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '');
      if (/youtube/.test(feed) && !a.some((w) => b.includes(w)) && !/bangtan/i.test(f.title)) throw new Error(`channel name mismatch: "${f.title}"`);
      ok.push({ slug, name, kind: 'figure', homepage, feed, why, topics: tks, categories: [...new Set(tks.map((k) => k.split('/')[0]))], tags: [tag, /youtube/.test(feed) ? 'youtube' : 'blog'], _t: f.title, _n: f.items[0].publishedAt });
      process.stdout.write('.');
    } catch (e) { bad.push([name, e.message]); process.stdout.write('x'); }
  }
  console.log(`\n${ok.length} ok, ${bad.length} not added`);
  for (const o of ok) console.log('  ✓', o.name, '|', o._t, '|', o._n.slice(0, 10));
  for (const b of bad) console.log('  ✗', b.join(' | '));
  if (args.includes('--write')) {
    const figSlugs = new Set(ok.map((o) => o.slug));
    cat.sources = cat.sources.filter((s) => !figSlugs.has(s.slug));
    for (const s of cat.sources) if (PEOPLE.includes(s.slug) && !s.tags.includes('public-figure')) s.tags.push('public-figure');
    cat.sources.push(...ok.map(({ _t, _n, ...s }) => s));
    cat.sources.sort((x, y) => x.name.localeCompare(y.name));
    cat.version = Math.max(3, (cat.version || 1) + (ok.length ? 1 : 0));
    cat.verifiedAt = new Date().toISOString();
    cat.note = 'Real public syndication feeds, each verified to return recent items. Generated by tools/sources/verify.js (outlets, writers, channels) and tools/sources/figures.js (kind "figure": public figures and celebrities, official channels only); do not hand-edit entries without re-verifying.';
    fs.writeFileSync(OUT, JSON.stringify(cat, null, 1) + '\n');
    console.log('wrote', OUT, 'version', cat.version, 'sources', cat.sources.length);
  }
})();
