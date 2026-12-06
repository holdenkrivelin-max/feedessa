'use strict';
// ---- Capture (Stage 4) and Becka (Stage 3) sheets ----

function openCapture() {
  let draft = null; let working = false; let m;
  const body = h('div');
  const cameraIn = h('input', { type: 'file', accept: 'image/*,video/*', capture: 'environment', class: 'hidden', 'aria-label': 'Take a photo or video' });
  const uploadIn = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/gif,image/webp,video/mp4,video/webm,video/quicktime', class: 'hidden', 'aria-label': 'Upload a photo or video' });
  const onPick = (e) => { const f = e.target.files[0]; if (f) start(f); e.target.value = ''; };
  cameraIn.addEventListener('change', onPick); uploadIn.addEventListener('change', onPick);
  const chooser = () => body.replaceChildren(
    art('camera', { compact: true }),
    h('p', { class: 'muted' }, 'Everything you take a picture of feeds the feed. Capture it, add a line if you like, and post — only people who follow you, the subject or the category will see it.'),
    h('button', { class: 'btn accent block', onclick: () => cameraIn.click() }, '📷  Take a photo or video'),
    h('button', { class: 'btn ghost block', style: 'margin-top:.6rem', onclick: () => uploadIn.click() }, 'Upload from my library'),
    h('p', { class: 'small muted' }, 'Location is read from the photo’s own GPS if it has one, or from your device only if you allow it. Location data is stripped from the saved file.'),
    cameraIn, uploadIn);

  async function start(file) {
    const limitMb = file.type.startsWith('video/') ? 50 : 10;
    if (file.size > limitMb * 1024 * 1024) { body.replaceChildren(errBox(new Error(`That file is over ${limitMb} MB (images 10 MB, videos 50 MB).`)), h('button', { class: 'btn block', onclick: chooser }, 'Choose another')); return; }
    working = true;
    const url = URL.createObjectURL(file);
    const prev = file.type.startsWith('video/') ? h('video', { class: 'preview', src: url, muted: true, playsinline: true, controls: true }) : h('img', { class: 'preview', src: url, alt: 'Your capture' });
    body.replaceChildren(prev, h('p', { class: 'center muted' }, h('span', { class: 'spin' }), ' Reading your capture — place, subject, category…'));
    const fd = new FormData(); fd.set('media', file);
    // Use the device's location only if the user already allowed it (never prompts silently).
    try {
      const perm = navigator.permissions && (await navigator.permissions.query({ name: 'geolocation' }).catch(() => null));
      if (perm && perm.state === 'granted') {
        const pos = await new Promise((res) => navigator.geolocation.getCurrentPosition(res, () => res(null), { timeout: 4000, maximumAge: 60000 }));
        if (pos) { fd.set('lat', pos.coords.latitude); fd.set('lng', pos.coords.longitude); }
      }
    } catch { /* ignore */ }
    try { const r = await api('/captures', { method: 'POST', form: fd }); draft = r.draft; working = false; review(prev); }
    catch (e) { working = false; body.replaceChildren(errBox(e), h('button', { class: 'btn block', onclick: chooser }, 'Choose another')); }
  }

  function review(prev) {
    const sg = draft.suggestions;
    const SRC = { place: 'from the place', note: 'from your note', history: 'from your history', vision: 'recognised in the photo' };
    const note = h('input', { type: 'text', id: 'cap-note', maxlength: '280', placeholder: 'Add a one-line note (optional)' });
    const place = h('input', { type: 'text', id: 'cap-place', maxlength: '120', placeholder: 'Where is this? (optional)', value: draft.place && draft.place.name || '' });
    const coords = h('input', { type: 'checkbox', id: 'cap-coords', checked: false });
    const placeSrc = h('div', { class: 'src' });
    const drawPlaceSrc = () => placeSrc.textContent = draft.place ? (draft.place.source === 'photo' ? 'Found in the photo’s location data' : 'From your device location') + (draft.place.resolved ? '' : ' — couldn’t name the spot, type it if you like') : 'No location found. You can type a place or use your device location.';
    drawPlaceSrc();
    const cat = h('select', { id: 'cap-cat' }, h('option', { value: '' }, 'Choose a category…'));
    const catSrc = h('div', { class: 'src' });
    const subSel = h('select', { id: 'cap-sub' }, h('option', { value: '' }, 'No subject'));
    const subSrc = h('div', { class: 'src' });
    const comSel = h('select', { id: 'cap-com' }, h('option', { value: '' }, 'No community'));
    const err = h('div');
    const center = centerFields(sg.center || {}, { source: sg.center && SRC[sg.center.source] });
    const post = h('button', { class: 'btn accent block', style: 'margin-top:1rem;font-size:1.05rem', disabled: true }, 'Post');
    let cats = []; let subjectsByCat = {};

    const loadCat = async (slug) => {
      subSel.replaceChildren(h('option', { value: '' }, 'No subject')); comSel.replaceChildren(h('option', { value: '' }, 'No community'));
      if (!slug) return;
      if (!subjectsByCat[slug]) subjectsByCat[slug] = await api('/categories/' + slug);
      subjectsByCat[slug].subjects.forEach((s) => subSel.append(h('option', { value: s.id }, s.name)));
      subjectsByCat[slug].communities.forEach((c) => comSel.append(h('option', { value: c.id }, c.name)));
    };
    const applySuggestions = async (s) => {
      if (s.category && (!cat.value || cat.dataset.auto === '1')) { cat.value = s.category.slug; cat.dataset.auto = '1'; catSrc.textContent = 'Suggested ' + (SRC[s.category.source] || '') + ' — ' + s.category.reason + '. Change it any time.'; await loadCat(cat.value); }
      else if (!cat.value) catSrc.textContent = 'No automatic suggestion — choose where this belongs.';
      if (s.subjects.length && cat.value) {
        const match = s.subjects.find((x) => x.category === cat.value);
        if (match && (!subSel.value || subSel.dataset.auto === '1')) { subSel.value = String(match.id); subSel.dataset.auto = '1'; subSrc.textContent = 'Suggested ' + (SRC[match.source] || '') + ': ' + match.reason + '.'; }
      }
      if (s.center && !center.value()) center.set(s.center);
      post.disabled = !cat.value;
    };
    (async () => {
      try { cats = (await api('/categories')).categories; } catch { /* ignore */ }
      cats.forEach((c) => cat.append(h('option', { value: c.slug }, c.name)));
      await applySuggestions(sg);
    })();
    cat.addEventListener('change', async () => { cat.dataset.auto = '0'; subSel.dataset.auto = '0'; catSrc.textContent = cat.value ? 'Chosen by you.' : ''; subSrc.textContent = ''; await loadCat(cat.value); post.disabled = !cat.value; });
    subSel.addEventListener('change', () => { subSel.dataset.auto = '0'; subSrc.textContent = subSel.value ? 'Chosen by you.' : ''; });
    // refresh suggestions from the note / place text (server-side rules; nothing is invented)
    let t;
    const refresh = () => { clearTimeout(t); t = setTimeout(async () => {
      try { const r = await api(`/captures/${draft.id}/suggest`, { method: 'POST', body: { note: note.value, place: { name: place.value } } }); await applySuggestions(r.suggestions); } catch { /* ignore */ }
    }, 500); };
    note.addEventListener('input', refresh); place.addEventListener('input', refresh);
    // Photo recognition that took longer than the server's budget finishes in the background: check back.
    if (draft.visionPending) (async () => {
      for (let i = 0; i < 8 && body.isConnected; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          const r = await api(`/captures/${draft.id}/suggest`, { method: 'POST', body: { note: note.value, place: { name: place.value } } });
          if (!r.visionPending) { draft.visionPending = false; draft.visionUsed = r.visionUsed; await applySuggestions(r.suggestions); break; }
        } catch { break; }
      }
    })();

    const locBtn = h('button', { type: 'button', class: 'btn small ghost', onclick: async (e) => {
      if (!navigator.geolocation) return toast('This device can’t share its location.');
      e.target.disabled = true;
      navigator.geolocation.getCurrentPosition(async (pos) => {
        try { const r = await api(`/captures/${draft.id}/locate`, { method: 'POST', body: { lat: pos.coords.latitude, lng: pos.coords.longitude, note: note.value } }); draft.place = r.place; place.value = r.place.name || ''; drawPlaceSrc(); await applySuggestions(r.suggestions); } catch (er) { toast(er.message); }
        e.target.disabled = false;
      }, () => { toast('Location not shared.'); e.target.disabled = false; }, { timeout: 8000 });
    } }, '📍 Use my location');

    post.addEventListener('click', async () => {
      err.replaceChildren(); post.disabled = true; post.textContent = 'Posting…';
      try {
        await api(`/captures/${draft.id}/publish`, { method: 'POST', body: {
          note: note.value, category: cat.value, subject: subSel.value || null, community: comSel.value || null,
          place: place.value.trim() ? { name: place.value, includeLocation: coords.checked } : null, center: center.value(),
        } });
        draft = null; m.close(); toast('Captured — it’s in your feed and your gallery'); go('#/'); if (location.hash === '#/' || location.hash === '') render();
      } catch (e) { err.replaceChildren(errBox(e)); post.disabled = false; post.textContent = 'Post'; }
    });
    body.replaceChildren(prev,
      h('label', { for: 'cap-note' }, 'Note'), note,
      h('label', { for: 'cap-place' }, 'Place'), place, placeSrc,
      h('div', { class: 'row wrap', style: 'margin-top:.3rem' }, locBtn, h('label', { class: 'row small', style: 'font-weight:400;margin:0' }, coords, ' Also save map coordinates')),
      h('label', { for: 'cap-cat' }, 'Category'), cat, catSrc,
      h('label', { for: 'cap-sub' }, 'Subject'), subSel, subSrc,
      h('label', { for: 'cap-com' }, 'Community (optional)'), comSel,
      center.el,
      draft.visionEnabled && !draft.visionUsed && h('p', { class: 'src' }, 'Photo recognition is on but found nothing it was sure about.'),
      err, post,
      h('button', { class: 'btn ghost block', style: 'margin-top:.5rem', onclick: async () => { try { await api('/captures/' + draft.id, { method: 'DELETE' }); } catch { /* ignore */ } draft = null; chooser(); } }, 'Discard'));
  }

  m = modal('Capture', body, { onclose: () => { if (draft) api('/captures/' + draft.id, { method: 'DELETE' }).catch(() => {}); } });
  chooser();
}

// ---------- Becka ----------
async function openBecka() {
  const body = h('div', {}, loading());
  const m = modal('Becka', body);
  const kindLabel = { interest: 'Interest', subject: 'Subject', creator: 'Creator', publisher: 'Publisher', community: 'Community', center: 'Place', tidy: 'Tidy up', reminder: 'Reminder' };
  const act = async (s, a, card, btn, after) => {
    btn.disabled = true;
    try {
      if (a.action === 'follow') await api('/follows', { method: 'POST', body: { type: a.type, id: a.id } });
      else if (a.action === 'unfollow') await api('/follows', { method: 'DELETE', body: { type: a.type, id: a.id } });
      else if (a.action === 'unhide') await api('/control/hide', { method: 'DELETE', body: { type: a.type, id: a.id } });
      else if (a.action === 'addInterest') { const me = await refreshMe(); await api('/me', { method: 'PUT', body: { interests: [...new Set([...me.interests.map((i) => i.id), a.id])] } }); }
      else if (a.action === 'goto') { m.close(); return go(a.href); }
      await refreshMe(); toast('Done — only because you tapped'); if (after) after(card); else card.remove();
    } catch (e) { toast(e.message); btn.disabled = false; }
  };
  const suggCard = (s, onGone) => {
    const card = h('div', { class: 'sugg' });
    const accept = h('button', { class: 'btn small accent' }, s.accept.label);
    accept.addEventListener('click', () => act(s, s.accept, card, accept, onGone));
    const row = h('div', { class: 'row wrap' }, accept);
    if (s.alt) { const alt = h('button', { class: 'btn small ghost' }, s.alt.label); alt.addEventListener('click', () => act(s, s.alt, card, alt, onGone)); row.append(alt); }
    const dismissLabel = s.kind === 'reminder' ? 'Remind me later' : 'Dismiss';
    if (s.kind !== 'reminder' || true) row.append(h('button', { class: 'btn small ghost', onclick: async () => { try { await api('/becka/dismiss', { method: 'POST', body: { key: s.key } }); (onGone ? onGone(card) : card.remove()); } catch (e) { toast(e.message); } } }, dismissLabel));
    card.append(h('span', { class: 'chip', style: 'margin-bottom:.3rem' }, kindLabel[s.kind] || s.kind), h('div', {}, h('b', {}, s.title)), h('p', {}, s.reason), row);
    return card;
  };
  const draw = async () => {
    try {
      const data = await api('/becka');
      refreshBeckaBadge();
      const askIn = h('input', { type: 'search', id: 'becka-ask', maxlength: '280', placeholder: 'e.g. street photography, ramen, jazz', 'aria-label': 'Ask Becka what you like' });
      const askOut = h('div');
      const askForm = h('form', { onsubmit: async (e) => {
        e.preventDefault(); const q = askIn.value.trim(); if (q.length < 2) return;
        askOut.replaceChildren(loading());
        try {
          const r = await api('/becka/ask', { method: 'POST', body: { text: q } });
          const items = [...(r.interests || []), ...(r.suggestions || [])];
          if (!items.length) askOut.replaceChildren(richEmpty({ compact: true, art: 'becka', title: 'Nothing real matches that yet', body: 'I couldn’t find a real creator, subject, community or place for that — and I never invent them. Try another phrase?' }));
          else {
            const head = h('div', {}, h('p', { class: 'small muted' }, r.note || 'Suggestions only — nothing enters your feed unless you tap.'), r.expanded && r.expanded.length ? h('p', { class: 'src' }, 'Also looked for: ' + r.expanded.join(', ')) : null);
            askOut.replaceChildren(head, items.map((s) => suggCard(s, (c) => c.remove())));
          }
        } catch (er) { askOut.replaceChildren(errBox(er)); }
      } }, h('label', { for: 'becka-ask' }, 'Ask Becka'), h('div', { class: 'row' }, askIn, h('button', { class: 'btn accent', type: 'submit' }, 'Ask')));

      const profileBox = h('div');
      if (data.profile && data.profile.length) {
        const list = h('div', { class: 'list' });
        data.profile.forEach((sig) => {
          const el = h('div', { class: 'item' }, h('div', { class: 'grow' }, h('div', { class: 't' }, sig.label), h('div', { class: 's' }, sig.source + ' — ' + sig.reason)),
            sig.removable && h('button', { class: 'btn small ghost', onclick: async (e) => { e.target.disabled = true; try { await api('/becka/forget', { method: 'POST', body: { key: sig.key } }); el.remove(); toast('Removed from what I know'); refreshBeckaBadge(); } catch (er) { toast(er.message); e.target.disabled = false; } } }, 'Remove'));
          list.append(el);
        });
        profileBox.append(h('h3', { style: 'margin-top:1rem' }, 'What I know you like'), h('p', { class: 'small muted' }, 'Every item lists its source. Remove anything you don’t want me to use. This never changes your feed by itself.'), list);
      } else profileBox.append(h('h3', { style: 'margin-top:1rem' }, 'What I know you like'), h('p', { class: 'small muted' }, 'I learn from your interests, searches, likes, saves, comments, captures and who you follow — and I always tell you why. Follow or search a few things and I’ll have a picture.'));

      const sugBox = h('div');
      const gone = (card) => { card.remove(); if (!sugBox.querySelector('.sugg')) sugBox.append(richEmpty({ compact: true, art: 'becka', title: 'All caught up', body: 'I’ll suggest more as you follow things, search, like and capture.' })); refreshBeckaBadge(); };
      if (data.suggestions.length) data.suggestions.forEach((s) => sugBox.append(suggCard(s, gone)));
      else sugBox.append(richEmpty({ compact: true, art: 'becka', title: 'Nothing to suggest right now', body: 'Tell me what you like in the box above, or follow a few things and I’ll have ideas. I only ever propose — you decide.', steps: ['Search or follow something', 'Like and save what you enjoy', 'I’ll propose — with the reason'] }));

      body.replaceChildren(
        h('div', { class: 'row', style: 'margin-bottom:.8rem' }, h('div', { class: 'becka-av' }, 'B'), h('div', {}, h('b', {}, 'Hi, I’m Becka.'), h('div', { class: 'small muted' }, 'I only suggest, from what I know you like. Nothing changes unless you tap.'))),
        askForm, askOut, profileBox,
        sectionHead('Suggestions for you'), sugBox);
    } catch (e) { body.replaceChildren(errBox(e)); }
  };
  draw();
}
