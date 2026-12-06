'use strict';
// ---- Weekly: "What's In" predictions (free points) and "Best of the Week" polls ----
const weekLabel = (ymd) => new Date(ymd + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const etTime = (iso) => new Date(iso).toLocaleString(undefined, { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
const weeklyTabs = (active) => h('div', { class: 'segtabs' },
  h('a', { href: '#/weekly', class: active === 'hub' ? 'on' : '' }, 'This week'),
  h('a', { href: '#/predict', class: active === 'predict' ? 'on' : '' }, 'Predict'),
  h('a', { href: '#/polls', class: active === 'polls' ? 'on' : '' }, 'Best of'));

async function weeklyPage() {
  const view = h('div', {}, loading());
  shell(view, 'messages');
  try {
    const [p, polls] = await Promise.all([api('/predictions'), api('/polls')]);
    view.replaceChildren(
      h('h1', {}, 'This week'), weeklyTabs('hub'),
      h('p', { class: 'muted small' }, `Week of ${weekLabel(p.week.current)} · resets ${etTime(p.week.endsAt)}`),
      h('a', { class: 'bigcard', href: '#/predict' }, h('div', { class: 'bc-emoji' }, h('span', { class: 'emo-tint' }, '📈')), h('div', {}, h('h3', {}, 'What’s In'), h('p', {}, `Stake free points on which topic will be hottest. You have ${p.balance} points. Everyone gets ${p.allowance} free every Monday.`))),
      h('a', { class: 'bigcard', href: '#/polls' }, h('div', { class: 'bc-emoji' }, h('span', { class: 'emo-tint' }, '🏆')), h('div', {}, h('h3', {}, 'Best of the Week'), h('p', {}, 'Nominate and vote for the best posts, creators and sources in each topic. One vote per poll.'))),
      h('div', { class: 'note' }, 'Everything here is counted in the open from real activity and real votes. There’s no hidden algorithm, and none of it changes your feed. Only your own Follow taps do that.'));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

// ---------- predictions ----------
async function predictPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'messages');
  const draw = async () => {
    const dailyP = typeof dailyStandingsCard === 'function' ? api('/predictions/daily').catch((e) => ({ error: e })) : null;
    const p = await api('/predictions');
    const daily = dailyP ? await dailyP : null;
    const max = Math.max(1, ...p.topics.map((t) => t.score));
    const winners = new Set(p.lastResult ? p.lastResult.winners : []);
    const rows = p.topics.map((t) => h('div', { class: 'ptopic' + (params.query.topic === t.slug ? ' focus' : ''), id: 'pt-' + t.slug },
      h('div', { class: 'spread' }, h('b', {}, t.name), t.myStake ? h('span', { class: 'chip accent' }, `Your stake: ${t.myStake}`) : null),
      h('div', { class: 'pbar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.round((t.score / max) * 100)}%` })),
      h('div', { class: 'small muted' }, `So far: ${t.follows} follows · ${t.posts} posts · ${t.likes} likes = `, h('b', {}, `${t.score} pts`), t.people ? ` · ${t.people} ${t.people === 1 ? 'person' : 'people'} staked ${t.poolStake}` : ''),
      h('button', { class: 'btn small accent', style: 'margin-top:.4rem', disabled: p.balance < 1, onclick: () => stakeSheet(t, p) }, p.balance < 1 ? 'No points left this week' : 'Stake points')));
    view.replaceChildren(
      h('h1', {}, 'What’s In'), weeklyTabs('predict'),
      h('div', { class: 'pointscard' }, h('div', {}, h('small', {}, 'Your points'), h('b', { 'data-testid': 'balance' }, String(p.balance))),
        h('p', {}, `+${p.allowance} free every Monday. Points are just for fun: no real money, and they can’t be bought, sold or cashed out.`)),
      daily ? dailyStandingsCard(daily) : null,
      h('div', { class: 'card', style: 'margin:.7rem 0' },
        h('h3', {}, p.week.targetIsNext ? `Picks for next week (starts ${weekLabel(p.week.target)})` : `Picks for this week (${weekLabel(p.week.target)})`),
        h('p', { class: 'small' }, p.week.targetIsNext ? `This week’s picks locked Thursday. You’re predicting next week now. Picks lock ${etTime(p.week.picksLockAt)}.` : `Picks lock ${etTime(p.week.picksLockAt)}. The week resolves ${etTime(p.week.endsAt)}.`),
        h('details', { class: 'formula', open: true }, h('summary', {}, 'How “hottest” is measured'),
          h('p', { class: 'mono' }, p.formula),
          h('p', { class: 'small muted' }, `New follows count follows of the topic itself, its subjects and its communities. Winning picks pay back ${p.multiplier}× your stake. Ties: every top topic wins. If nothing happens all week, stakes are refunded.`))),
      sectionHead('Live this week', h('span', { class: 'small muted' }, 'real counts, updated as you look')),
      h('div', { class: 'list' }, rows),
      p.lastResult ? h('div', {},
        sectionHead(`Last result · week of ${weekLabel(p.lastResult.week)}`),
        h('div', { class: 'card' },
          h('p', {}, winners.size ? h('span', {}, 'Hottest: ', h('b', {}, p.lastResult.scores.filter((s) => winners.has(s.id)).map((s) => `${s.name} (${s.score} pts)`).join(', '))) : 'Nothing happened that week, so stakes were refunded.'),
          p.lastResult.leaderboard.length ? h('ol', { class: 'leader' }, p.lastResult.leaderboard.map((r) => h('li', {}, h('a', { href: '#/u/' + r.user.username }, r.user.displayName), h('span', { class: r.net > 0 ? 'win' : r.net < 0 ? 'lose' : '' }, `${r.net > 0 ? '+' : ''}${r.net}`)))) : h('p', { class: 'small muted' }, 'No one played that week.'))) : null,
      p.history.length ? h('div', {}, sectionHead('Your picks'), h('div', { class: 'list' }, p.history.map((x) => h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('div', { class: 't' }, x.topic), h('div', { class: 's' }, `Week of ${weekLabel(x.week)} · staked ${x.stake}`)),
        h('span', { class: 'chip' + (x.payout > x.stake ? ' accent' : '') }, x.payout === null ? 'Open' : x.payout > x.stake ? `Won ${x.payout}` : x.payout === x.stake ? 'Refunded' : 'Lost'))))) : h('div', { class: 'empty small', style: 'margin-top:1rem' }, 'You haven’t made a pick yet. Choose a topic above and stake a few points. It’s free.'));
    if (params.query.topic) { const el = document.getElementById('pt-' + params.query.topic); if (el) el.scrollIntoView({ block: 'center' }); }
  };
  function stakeSheet(t, p) {
    let amount = Math.min(10, p.balance);
    const input = h('input', { type: 'number', min: '1', max: String(p.balance), step: '1', value: String(amount), id: 'stake-amt', 'aria-label': 'Points to stake', inputmode: 'numeric' });
    const quick = h('div', { class: 'row wrap' }, [10, 25, 50, p.balance].filter((v, i, a) => v > 0 && v <= p.balance && a.indexOf(v) === i).map((v) => h('button', { type: 'button', class: 'chip', onclick: () => { input.value = String(v); } }, v === p.balance ? `All ${v}` : String(v))));
    const err = h('div');
    const body = h('form', { onsubmit: async (e) => {
      e.preventDefault(); err.replaceChildren();
      amount = Number(input.value);
      try { await api('/predictions', { method: 'POST', body: { topic: t.slug, stake: amount } }); m.close(); toast(`Staked ${amount} on ${t.name}`); await draw(); } catch (ex) { err.replaceChildren(errBox(ex)); }
    } },
      h('p', {}, `How many points on `, h('b', {}, t.name), `? You have ${p.balance}. If it’s the hottest topic ${p.week.targetIsNext ? 'next week' : 'this week'}, you get ${p.multiplier}× back.`),
      input, h('div', { style: 'height:.5rem' }), quick, err, h('div', { style: 'height:.7rem' }),
      h('button', { class: 'btn accent block', type: 'submit' }, 'Stake'), h('p', { class: 'small muted center' }, 'Picks are final. Free points only.'));
    const m = modal('Stake points', body);
    setTimeout(() => input.focus(), 50);
  }
  try { await draw(); } catch (e) { view.replaceChildren(errBox(e)); }
}

// ---------- polls ----------
async function pollsPage() {
  const view = h('div', {}, loading());
  shell(view, 'messages');
  try {
    const r = await api('/polls');
    const sorted = [...r.polls].sort((a, b) => (b.mine - a.mine) || (a.id - b.id));
    view.replaceChildren(h('h1', {}, 'Best of the Week'), weeklyTabs('polls'),
      h('p', { class: 'small muted' }, `One poll per topic. Closes ${etTime(r.week.endsAt)}. One vote each, and results show once you’ve voted.`),
      h('div', { class: 'list' }, sorted.map((p) => h('a', { class: 'item polllink', href: '#/poll/' + p.slug },
        h('div', { class: 'grow' }, h('div', { class: 't' }, p.name, p.mine ? h('span', { class: 'chip', style: 'margin-left:.4rem' }, 'Your interest') : null), h('div', { class: 's' }, `${p.nominations} nominated · ${p.votes} ${p.votes === 1 ? 'vote' : 'votes'}`)),
        h('span', { class: 'chip' + (p.voted ? ' on' : ' accent') }, p.voted ? 'Voted ✓' : 'Vote')))));
  } catch (e) { view.replaceChildren(errBox(e)); }
}

async function pollPage(params) {
  const view = h('div', {}, loading());
  shell(view, 'messages');
  const week = params.query.week || '';
  const draw = async () => {
    const p = await api(`/polls/${params.slug}` + (week ? '?week=' + encodeURIComponent(week) : ''));
    const cards = p.nominations.map((n) => {
      const pct = p.showResults && p.totalVotes ? Math.round((n.votes / p.totalVotes) * 100) : 0;
      const isMine = p.myVote === n.id;
      return h('div', { class: 'nom' + (isMine ? ' voted' : '') },
        h('div', { class: 'row', style: 'align-items:flex-start' },
          n.target.media ? h('img', { class: 'nomthumb', src: n.target.media, alt: '' }) : h('div', { class: 'nomtype' }, h('span', { class: 'emo-tint' }, { post: '📝', user: '👤', subject: '🏷️', community: '👥' }[n.type])),
          h('div', { class: 'grow' },
            n.target.href ? h('a', { class: 't', href: n.target.href }, n.target.title) : h('div', { class: 't' }, n.target.title),
            h('div', { class: 's' }, n.target.subtitle, n.nominatedBy ? ` · nominated by @${n.nominatedBy}` : ''))),
        p.showResults ? h('div', { class: 'res' }, h('div', { class: 'pbar' }, h('i', { style: `width:${pct}%` })), h('span', { class: 'small' }, h('b', {}, `${pct}%`), ` · ${n.votes} ${n.votes === 1 ? 'vote' : 'votes'}`, isMine ? ' · your vote ✓' : '')) : null,
        h('div', { class: 'row wrap', style: 'margin-top:.4rem' },
          !p.ended && !p.myVote ? h('button', { class: 'btn small accent', onclick: async () => { try { await api(`/polls/${params.slug}/vote`, { method: 'POST', body: { nominationId: n.id } }); toast('Vote counted'); await draw(); } catch (e) { toast(e.message); } } }, 'Vote') : null,
          (p.showResults || p.ended) && !n.follow.isMe ? followBtn(n.follow.type, n.follow.id, n.follow.following, { label: n.type === 'post' ? 'Follow author' : 'Follow' }) : null));
    });
    view.replaceChildren(
      h('p', { class: 'small' }, h('a', { href: '#/polls' }, '← All polls'), ' · ', h('a', { href: '#/cat/' + p.topic.slug }, p.topic.name)),
      h('h1', {}, 'Best of the Week'), h('h2', { class: 'subtle' }, p.topic.name),
      h('p', { class: 'small muted' }, p.ended ? `Week of ${weekLabel(p.week)} · final results` : `Week of ${weekLabel(p.week)} · closes ${etTime(p.endsAt)}`),
      !p.ended ? h('div', { class: 'note' }, p.myVote ? 'Thanks for voting. Results update live as real people vote.' : 'One vote per person. Results appear after you vote. Every option is a real post, creator, subject or community someone nominated.') : null,
      cards.length ? h('div', { class: 'list' }, cards) : h('div', { class: 'empty social-empty' }, h('div', { class: 'big-emoji', 'aria-hidden': 'true' }, '🏆'), h('h3', {}, p.ended ? 'No nominations that week' : 'Nothing nominated yet'),
        h('p', {}, p.ended ? 'No one nominated anything in this topic that week.' : `Be the first. Nominate a post, creator, subject or community you think is the best of ${p.topic.name} this week.`)),
      !p.ended ? h('div', { style: 'margin-top:.8rem' }, p.nominationsLeft ? h('button', { class: 'btn ghost block', onclick: () => nominateSheet(p, draw) }, `+ Nominate (${p.nominationsLeft} left)`) : h('p', { class: 'small muted center' }, 'You’ve used your 3 nominations for this poll.')) : null,
      h('p', { class: 'center', style: 'margin-top:1rem' }, h('a', { href: `#/poll/${p.topic.slug}/archive` }, 'Past weeks →')),
      h('p', { class: 'small muted center' }, 'Ranking is simply the vote count. Ties go to whichever was nominated first.'));
  };
  try { await draw(); } catch (e) { view.replaceChildren(errBox(e)); }
}
function nominateSheet(p, done) {
  const input = h('input', { type: 'search', placeholder: `Search ${p.topic.name}`, 'aria-label': 'Search candidates', autocomplete: 'off' });
  const list = h('div', { class: 'list' }, loading());
  const m = modal('Nominate', h('div', {}, h('p', { class: 'small muted' }, 'Only real posts, creators, subjects and communities in this topic. You can’t nominate yourself.'), input, h('div', { style: 'height:.5rem' }), list));
  let tmr;
  const load = async () => {
    try {
      const r = await api(`/polls/${p.topic.slug}/candidates?q=` + encodeURIComponent(input.value.trim()));
      const taken = new Set(p.nominations.map((n) => n.type + ':' + n.target.id));
      const cands = r.candidates.filter((c) => !taken.has(c.type + ':' + c.id));
      list.replaceChildren(cands.length ? cands.map((c) => h('div', { class: 'item' }, h('div', { class: 'nomtype' }, h('span', { class: 'emo-tint' }, { post: '📝', user: '👤', subject: '🏷️', community: '👥' }[c.type])),
        h('div', { class: 'grow' }, h('div', { class: 't clamp' }, c.title), h('div', { class: 's' }, c.subtitle)),
        h('button', { class: 'btn small accent', onclick: async () => { try { await api(`/polls/${p.topic.slug}/nominate`, { method: 'POST', body: { type: c.type, id: c.id } }); m.close(); toast('Nominated'); done(); } catch (e) { toast(e.message); } } }, 'Nominate')))
        : h('div', { class: 'empty small' }, input.value.trim() ? 'Nothing in this topic matches.' : 'Nothing in this topic to nominate yet. Once people post here, their posts and profiles show up.'));
    } catch (e) { list.replaceChildren(errBox(e)); }
  };
  input.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(load, 250); });
  load();
}
async function pollArchivePage(params) {
  const view = h('div', {}, loading());
  shell(view, 'messages');
  try {
    const r = await api(`/polls/${params.slug}/archive`);
    view.replaceChildren(h('p', { class: 'small' }, h('a', { href: '#/poll/' + params.slug }, '← This week')),
      h('h1', {}, 'Past weeks'), h('h2', { class: 'subtle' }, r.topic.name),
      r.weeks.length ? h('div', { class: 'list' }, r.weeks.map((w) => h('div', { class: 'card' },
        h('div', { class: 'spread' }, h('b', {}, `Week of ${weekLabel(w.week)}`), h('a', { class: 'small', href: `#/poll/${params.slug}?week=${w.week}` }, `${w.totalVotes} ${w.totalVotes === 1 ? 'vote' : 'votes'} →`)),
        w.top.length ? h('ol', { class: 'leader' }, w.top.map((n, i) => h('li', {}, h('span', {}, i === 0 && n.votes ? [h('span', { class: 'emo-tint' }, '🏆'), ' '] : '', n.target.href ? h('a', { href: n.target.href }, n.target.title.slice(0, 60)) : n.target.title.slice(0, 60)), h('span', { class: 'small muted' }, `${n.votes}`)))) : h('p', { class: 'small muted' }, 'No nominations.'))))
        : h('div', { class: 'empty small' }, 'No past weeks yet. Results show up here every Monday.'));
  } catch (e) { view.replaceChildren(errBox(e)); }
}
