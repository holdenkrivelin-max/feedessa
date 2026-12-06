'use strict';
// ---- Capture (Stage 4) sheet ----
// If the server couldn't name the spot (Nominatim/Photon blocked from the host), try Photon in the browser.
async function resolvePlaceClient(place) {
  if (!place || place.resolved || !Number.isFinite(+place.lat) || !Number.isFinite(+place.lng)) return place;
  try {
    const r = await fetch('https://photon.komoot.io/reverse?' + new URLSearchParams({ lat: String(place.lat), lon: String(place.lng), lang: 'en', limit: '1' }));
    if (!r.ok) return place;
    const j = await r.json();
    const pr = (j.features && j.features[0] && j.features[0].properties) || {};
    const street = [pr.housenumber, pr.street].filter(Boolean).join(' ');
    const name = pr.name || street || pr.district || pr.city || '';
    if (!name) return place;
    return { ...place, name: String(name).slice(0, 120), locality: String(pr.city || pr.town || pr.village || pr.district || pr.county || '').slice(0, 80), category: pr.osm_key || place.category || '', type: pr.osm_value || place.type || '', resolved: true };
  } catch { return place; }
}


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
    h('button', { class: 'btn ghost block', style: 'margin-top:.6rem', onclick: () => { m.close(); openTagProduct(); } }, '▦  Tag a product (scan a barcode)'),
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
    try { const r = await api('/captures', { method: 'POST', form: fd }); draft = r.draft; if (draft.place && !draft.place.resolved) draft.place = await resolvePlaceClient(draft.place); working = false; review(prev); }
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
        try { const r = await api(`/captures/${draft.id}/locate`, { method: 'POST', body: { lat: pos.coords.latitude, lng: pos.coords.longitude, note: note.value } }); draft.place = r.place && !r.place.resolved ? await resolvePlaceClient(r.place) : r.place; place.value = (draft.place && draft.place.name) || ''; drawPlaceSrc(); await applySuggestions(r.suggestions); } catch (er) { toast(er.message); }
        e.target.disabled = false;
      }, () => { toast('Location not shared.'); e.target.disabled = false; }, { timeout: 8000 });
    } }, '📍 Use my location');

    post.addEventListener('click', async () => {
      err.replaceChildren(); post.disabled = true; post.textContent = 'Posting…';
      try {
        const published = await api(`/captures/${draft.id}/publish`, { method: 'POST', body: {
          note: note.value, category: cat.value, subject: subSel.value || null, community: comSel.value || null,
          place: place.value.trim() ? { name: place.value, includeLocation: coords.checked } : null, center: center.value(),
        } });
        const at = draft.place && Number.isFinite(draft.place.lat) ? { lat: draft.place.lat, lng: draft.place.lng, label: place.value.trim() || draft.place.name || 'your capture' } : null;
        const catSlug = cat.value; const catName = (cats.find((c) => c.slug === catSlug) || {}).name || '';
        const subName = subSel.value ? subSel.options[subSel.selectedIndex].textContent : '';
        draft = null;
        if (location.hash === '#/' || location.hash === '') render(); else go('#/');
        body.replaceChildren(h('div', { class: 'hx-result' }, art('camera', { compact: true }), h('h3', {}, 'Captured ✓'),
          h('p', { class: 'muted' }, 'It’s in your feed and your gallery. Want to go further? Your helpers can suggest more — they only propose.'),
          h('div', { class: 'hx-strip' },
            h('button', { class: 'hx-strip-b', type: 'button', onclick: () => { m.close(); openHelper('beck', { ...(at || {}), category: catSlug, topicName: subName || catName, ask: at ? '' : (subName || place.value.trim() || catName) }); } }, helperAvatar('beck', 34), h('span', {}, h('b', {}, 'Beck'), h('small', {}, at ? 'Places like this nearby' : 'Explore this topic'))),
            h('button', { class: 'hx-strip-b', type: 'button', onclick: () => { m.close(); openHelper('becka', { ask: subName || catName.split(' and ')[0] }); } }, helperAvatar('becka', 34), h('span', {}, h('b', {}, 'Becka'), h('small', {}, 'Who posts about this')))),
          published && published.post && h('button', { class: 'btn accent block', style: 'margin-top:.8rem', onclick: () => { m.close(); openFtf({ post: published.post.id }); } }, 'Feed the Feed — open everything related'),
          h('button', { class: 'btn ghost block', style: 'margin-top:.6rem', onclick: () => m.close() }, 'Done')));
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
// Becka and Beck live in helpers.js.
