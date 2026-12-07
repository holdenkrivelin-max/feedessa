'use strict';
// Avatars and profile customisation (client).
// avatarEl(u) draws a person's avatar everywhere: an uploaded photo, one of the 24 drawn line-art avatars, or a
// coloured initial on their top interest's category colour. Colours come from the category palette (data-cat).

const AV_ART = (typeof AvatarArt !== 'undefined' ? AvatarArt : { ART: {}, NAMES: {}, KEYS: [] });
const AV_COLORS = ['technology', 'business', 'food', 'entertainment', 'sports', 'travel', 'fashion', 'news', 'education', 'lifestyle'];
const AV_JEWEL = { technology: 'Sapphire', business: 'Emerald', food: 'Coral', entertainment: 'Amethyst', sports: 'Topaz', travel: 'Teal', fashion: 'Ruby', news: 'Garnet', education: 'Indigo', lifestyle: 'Peridot' };

function svgFrom(markup, cls) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 64 64'); s.setAttribute('aria-hidden', 'true');
  if (cls) s.setAttribute('class', cls);
  s.innerHTML = markup; // static strings from avatar-art.js only
  return s;
}
const avInitial = (u) => ((String((u && (u.displayName || u.username)) || '?').trim()[0]) || '?').toUpperCase();

// u: a user object with .avatar (or an avatar descriptor passed as { avatar }).
function avatarEl(u, opts = {}) {
  u = u || {};
  const av = opts.avatar || u.avatar || { kind: 'initials' };
  const cls = (opts.base || 'avatar') + ' pav' + (u.accountType === 'publisher' ? ' pub' : '') + (opts.cls ? ' ' + opts.cls : '');
  const el = h('div', { class: cls, 'data-cat': AV_COLORS.includes(av.color) ? av.color : null, 'aria-hidden': 'true' });
  if (opts.size) { el.style.width = opts.size + 'px'; el.style.height = opts.size + 'px'; el.style.fontSize = Math.round(opts.size * 0.45) + 'px'; }
  if (av.kind === 'photo' && av.url) {
    el.classList.add('pav-photo');
    el.append(h('img', { src: av.url, alt: '', loading: 'lazy', decoding: 'async' }));
  } else if (av.kind === 'drawn' && AV_ART.ART[av.key]) {
    el.classList.add('pav-drawn');
    el.append(svgFrom(AV_ART.ART[av.key]));
  } else {
    el.classList.add('pav-initial');
    el.textContent = avInitial(u);
  }
  return el;
}

// Swap an existing .avatar element in place (used where markup already exists).
function paintAvatar(el, u) {
  const fresh = avatarEl(u, {});
  el.replaceChildren(...fresh.childNodes);
  el.className = fresh.className.replace('avatar pav', 'avatar pav');
  if (fresh.dataset.cat) el.dataset.cat = fresh.dataset.cat; else delete el.dataset.cat;
  return el;
}

// ---------- profile header pieces (banner, pronouns/city, links, top interests, pinned post) ----------
function bannerEl(profile, cls = '') {
  const b = profile && profile.banner;
  const el = h('div', { class: 'pf-banner ' + cls, 'aria-hidden': 'true' });
  if (b && b.kind === 'photo' && b.url) el.append(h('img', { src: b.url, alt: '' }));
  else if (b && b.kind === 'color' && AV_COLORS.includes(b.color)) el.dataset.cat = b.color;
  else el.classList.add('pf-banner-none');
  return el;
}
function profileMeta(profile) {
  if (!profile) return null;
  const bits = [];
  if (profile.pronouns) bits.push(h('span', {}, profile.pronouns));
  if (profile.city) bits.push(h('span', {}, '📍 ' + profile.city));
  return bits.length ? h('div', { class: 'pf-meta small muted' }, bits) : null;
}
function profileLinks(profile) {
  const ls = (profile && profile.links) || [];
  if (!ls.length) return null;
  return h('div', { class: 'pf-links small' }, ls.map((l) => {
    let host = l.url; try { host = new URL(l.url).hostname.replace(/^www\./, ''); } catch { /* keep */ }
    return h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer nofollow' }, '🔗 ' + (l.label || host));
  }));
}
function topInterestChips(profile) {
  const t = (profile && profile.topInterests) || [];
  if (!t.length) return null;
  return h('div', { class: 'pf-top' }, h('span', { class: 'small muted' }, 'Top interests'), t.map((x) => h('a', {
    class: 'chip', 'data-cat': x.categorySlug || null,
    href: x.type === 'category' ? '#/cat/' + x.slug : '#/topic/' + (x.categorySlug || '') + '/' + x.slug,
  }, x.name)));
}
function pinnedBlock(post) {
  if (!post) return null;
  return h('div', { class: 'pf-pinned' }, h('p', { class: 'pf-pinned-label muted' }, '📌 Pinned post'), postCard(post));
}

// ---------- crop step: square (avatar) or 3:1 (banner). Drag to move, slider / pinch / wheel to zoom. ----------
// Resolves { file, crop: { x, y, size } } in pixels of the oriented image, or null if cancelled.
function cropPhoto(file, kind) {
  const ratio = kind === 'banner' ? 3 : 1;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = h('img', { src: url, alt: '', draggable: 'false' });
    const hole = h('div', { class: 'hole' + (kind === 'banner' ? '' : ' round') });
    const stage = h('div', { class: 'crop-stage' }, img, h('div', { class: 'crop-mask' }, hole));
    const zoom = h('input', { type: 'range', min: '1', max: '4', step: '0.01', value: '1', class: 'crop-zoom', 'aria-label': 'Zoom' });
    let nw = 0, nh = 0, sw = 0, sh = 0, fw = 0, fh = 0, fx = 0, fy = 0; // stage, crop frame, base scale
    let z = 1, tx = 0, ty = 0, base = 1; // tx/ty: image offset in stage px
    const layout = () => {
      const r = stage.getBoundingClientRect(); sw = r.width; sh = r.height;
      // crop frame: as large as fits with margins
      fw = sw * 0.86; fh = fw / ratio;
      if (fh > sh * 0.86) { fh = sh * 0.86; fw = fh * ratio; }
      fx = (sw - fw) / 2; fy = (sh - fh) / 2;
      Object.assign(hole.style, { left: fx + 'px', top: fy + 'px', width: fw + 'px', height: fh + 'px' });
      base = Math.max(fw / nw, fh / nh); // image covers the frame at zoom 1
    };
    const clamp = () => {
      const w = nw * base * z, hh = nh * base * z;
      tx = Math.min(fx, Math.max(fx + fw - w, tx));
      ty = Math.min(fy, Math.max(fy + fh - hh, ty));
    };
    const paint = () => { clamp(); img.style.width = nw * base * z + 'px'; img.style.height = nh * base * z + 'px'; img.style.transform = `translate(${tx}px, ${ty}px)`; };
    img.onload = () => {
      nw = img.naturalWidth; nh = img.naturalHeight;
      stage.style.aspectRatio = kind === 'banner' ? '3 / 2' : '1 / 1';
      layout();
      tx = fx + fw / 2 - nw * base / 2; ty = fy + fh / 2 - nh * base / 2;
      paint();
    };
    const setZoom = (nz, cx = fx + fw / 2, cy = fy + fh / 2) => {
      nz = Math.max(1, Math.min(4, nz));
      const k = nz / z; // keep the point under (cx, cy) fixed
      tx = cx - (cx - tx) * k; ty = cy - (cy - ty) * k; z = nz; zoom.value = String(z); paint();
    };
    zoom.addEventListener('input', () => setZoom(Number(zoom.value)));
    stage.addEventListener('wheel', (e) => { e.preventDefault(); const r = stage.getBoundingClientRect(); setZoom(z * (e.deltaY < 0 ? 1.08 : 0.93), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
    const pts = new Map(); let pinchD = 0;
    stage.addEventListener('pointerdown', (e) => { stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
    stage.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      const prev = pts.get(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) { tx += e.clientX - prev.x; ty += e.clientY - prev.y; paint(); }
      else if (pts.size === 2) {
        const [a, b] = [...pts.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchD) { const r = stage.getBoundingClientRect(); setZoom(z * d / pinchD, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top); }
        pinchD = d;
      }
    });
    const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinchD = 0; };
    stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
    let done = false;
    const finish = (v) => { if (done) return; done = true; URL.revokeObjectURL(url); m.close(); resolve(v); };
    const use = h('button', { class: 'btn accent grow', type: 'button', onclick: () => {
      const s = base * z; // stage px per image px
      finish({ file, crop: { x: (fx - tx) / s, y: (fy - ty) / s, size: fw / s } });
    } }, 'Use this crop');
    const m = modal(kind === 'banner' ? 'Crop your banner' : 'Crop your photo', h('div', {},
      h('p', { class: 'small muted' }, 'Drag to move, and use the slider to zoom.'),
      stage, zoom,
      h('div', { class: 'row', style: 'margin-top:.8rem' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => finish(null) }, 'Cancel'), use)), { onclose: () => { if (!done) { done = true; URL.revokeObjectURL(url); resolve(null); } } });
  });
}

async function uploadProfilePhoto(file, kind, crop) {
  const fd = new FormData();
  fd.append('media', file); fd.append('kind', kind); if (crop) fd.append('crop', JSON.stringify(crop));
  const r = await fetch('/api/profile/media', { method: 'POST', body: fd, credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Upload failed.');
  return j;
}

// ---------- profile editor with live preview ----------
async function profileEditor({ onboarding = false, onDone } = {}) {
  const view = h('div', { class: 'pe' }, loading());
  let d;
  try { d = await api('/profile'); } catch (e) { view.replaceChildren(errBox(e)); return view; }
  await refreshMe();
  const me = F.me.user;
  const st = {
    avatar: { ...(d.avatarChoice || { kind: 'initials' }) },
    avatarPreviewUrl: d.avatar && d.avatar.kind === 'photo' ? d.avatar.url : null,
    banner: d.banner ? { ...d.banner, media: null } : { kind: 'none' },
    bannerPreviewUrl: d.banner && d.banner.kind === 'photo' ? d.banner.url : null,
    top: (d.topInterestsChosen || []).map((t) => ({ type: t.type, id: t.id })),
    pinned: d.pinnedPostId || null,
  };
  if (st.avatar.kind === 'photo' && !st.avatar.media) st.avatar.kind = 'initials';

  // preview
  const pvBanner = h('div', { class: 'pf-banner' });
  const pvAv = h('div');
  const pvName = h('b', {});
  const pvBio = h('p', { class: 'small', style: 'margin:.3rem 0 0' });
  const pvMeta = h('div', { class: 'pf-meta small muted' });
  const pvLinks = h('div', { class: 'pf-links small' });
  const pvTop = h('div', { class: 'pf-top' });
  const preview = h('div', { class: 'pe-preview', 'aria-label': 'Preview' }, h('div', { class: 'small muted', style: 'padding:.4rem .8rem 0' }, 'Preview'), pvBanner,
    h('div', { class: 'pe-preview-body' }, h('div', { class: 'row gap' }, pvAv, h('div', {}, pvName, h('div', { class: 'small muted' }, '@' + me.username))), pvMeta, pvBio, pvLinks, pvTop));

  const dn = h('input', { id: 'pe-dn', value: me.displayName, maxlength: '50' });
  const bio = h('textarea', { id: 'pe-bio', maxlength: '160', style: 'min-height:70px' }, me.bio || '');
  const bioCount = h('div', { class: 'pe-count muted' });
  let acct = me.accountType;
  const acctCard = (val, label) => h('label', { class: 'row', style: 'font-weight:400' }, h('input', { type: 'radio', name: 'pe-acct', checked: acct === val, onchange: () => (acct = val) }), ' ' + label);
  const acctRow = h('div', {}, acctCard('person', 'Person / creator'), acctCard('publisher', 'Publisher'));
  const pronouns = h('input', { id: 'pe-pronouns', value: d.pronouns || '', maxlength: '30', placeholder: 'e.g. she/her (optional)' });
  const city = h('input', { id: 'pe-city', value: d.city || '', maxlength: '60', placeholder: 'City only (optional)' });
  const linkRows = h('div');
  const links = [...(d.links || [])];
  while (links.length < 3) links.push({ url: '', label: '' });
  const linkInputs = links.slice(0, 3).map((l, i) => {
    const url = h('input', { type: 'url', value: l.url || '', placeholder: 'https://…', 'aria-label': `Link ${i + 1} address`, maxlength: '300' });
    const label = h('input', { value: l.label || '', placeholder: 'Label (optional)', 'aria-label': `Link ${i + 1} label`, maxlength: '40' });
    url.addEventListener('input', paint); label.addEventListener('input', paint);
    linkRows.append(h('div', { class: 'pe-link-row' }, url, label));
    return { url, label };
  });

  const currentAvatar = () => {
    if (st.avatar.kind === 'photo' && st.avatarPreviewUrl) return { kind: 'photo', url: st.avatarPreviewUrl };
    if (st.avatar.kind === 'drawn') return { kind: 'drawn', key: st.avatar.key, color: st.avatar.color || (d.avatar && d.avatar.color) };
    return { kind: 'initials', color: d.avatar && d.avatar.kind === 'initials' ? d.avatar.color : (me.avatar && me.avatar.kind === 'initials' ? me.avatar.color : undefined) };
  };
  function paint() {
    pvBanner.replaceChildren(); pvBanner.className = 'pf-banner'; delete pvBanner.dataset.cat;
    if (st.banner.kind === 'photo' && st.bannerPreviewUrl) pvBanner.append(h('img', { src: st.bannerPreviewUrl, alt: '' }));
    else if (st.banner.kind === 'color') pvBanner.dataset.cat = st.banner.color;
    else pvBanner.classList.add('pf-banner-none');
    pvAv.replaceChildren(avatarEl({ displayName: dn.value || me.username }, { avatar: currentAvatar() }));
    pvName.textContent = dn.value || me.username;
    pvBio.textContent = bio.value.trim();
    bioCount.textContent = `${bio.value.length}/160`;
    pvMeta.replaceChildren(...[pronouns.value.trim(), city.value.trim() ? '📍 ' + city.value.trim() : ''].filter(Boolean).map((t) => h('span', {}, t)));
    pvLinks.replaceChildren(...linkInputs.filter((x) => x.url.value.trim()).map((x) => {
      let host = x.url.value.trim(); try { host = new URL(/^https?:/i.test(host) ? host : 'https://' + host).hostname.replace(/^www\./, ''); } catch { /* keep */ }
      return h('span', {}, '🔗 ' + (x.label.value.trim() || host));
    }));
    const opt = d.topInterestOptions || [];
    pvTop.replaceChildren(...(st.top.length ? [h('span', { class: 'small muted' }, 'Top interests'), ...st.top.map((t) => { const o = opt.find((x) => x.type === t.type && x.id === t.id); return o ? h('span', { class: 'chip', 'data-cat': o.categorySlug || null }, o.name) : null; })] : []));
    paintModes();
  }
  [dn, bio, pronouns, city].forEach((el) => el.addEventListener('input', paint));

  // avatar chooser
  const modes = h('div', { class: 'pe-modes', role: 'group', 'aria-label': 'Avatar type' });
  const avBody = h('div');
  const modeBtn = (k, label) => h('button', { class: 'btn small' + (st.avatar.kind === k ? ' accent' : ''), type: 'button', 'aria-pressed': String(st.avatar.kind === k), 'data-mode': k, onclick: () => { if (k !== 'photo') st.avatar.kind = k; else if (st.avatar.media || st.avatarPreviewUrl) st.avatar.kind = 'photo'; else photoInput.click(); paint(); } }, label);
  function paintModes() {
    modes.replaceChildren(modeBtn('initials', 'Initials'), modeBtn('drawn', 'Drawn avatar'), modeBtn('photo', 'Photo'));
    avBody.replaceChildren();
    if (st.avatar.kind === 'drawn') {
      const bg = st.avatar.color || (d.avatar && d.avatar.color) || 'lifestyle';
      avBody.append(h('p', { class: 'small muted', style: 'margin:.2rem 0 .4rem' }, 'Pick a picture'),
        h('div', { class: 'av-grid', 'data-testid': 'avatar-grid' }, AV_ART.KEYS.map((k) => {
          const b = h('button', { class: 'pe-av', type: 'button', 'data-cat': bg, 'aria-pressed': String(st.avatar.key === k), 'aria-label': AV_ART.NAMES[k], title: AV_ART.NAMES[k], onclick: () => { st.avatar.key = k; paint(); } });
          b.append(svgFrom(AV_ART.ART[k])); return b;
        })),
        h('p', { class: 'small muted', style: 'margin:.6rem 0 .3rem' }, 'Background colour'),
        h('div', { class: 'pe-swatches' }, AV_COLORS.map((c) => h('button', { class: 'pe-swatch', type: 'button', 'data-cat': c, 'aria-pressed': String(bg === c), 'aria-label': AV_JEWEL[c], title: AV_JEWEL[c], onclick: () => { st.avatar.color = c; paint(); } }))));
    } else if (st.avatar.kind === 'photo') {
      avBody.append(h('button', { class: 'btn small', type: 'button', onclick: () => photoInput.click() }, 'Choose another photo'));
    } else {
      avBody.append(h('p', { class: 'small muted' }, 'Your initial on the colour of your top interest.'));
    }
  }
  const photoInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true, 'aria-label': 'Upload a profile photo' });
  const bannerInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true, 'aria-label': 'Upload a banner image' });
  const err = h('div');
  const pick = async (input, kind) => {
    const file = input.files && input.files[0]; input.value = '';
    if (!file) return;
    const c = await cropPhoto(file, kind);
    if (!c) return;
    try {
      const r = await uploadProfilePhoto(c.file, kind, c.crop);
      if (kind === 'avatar') { st.avatar = { kind: 'photo', media: r.media }; st.avatarPreviewUrl = r.url; }
      else { st.banner = { kind: 'photo', media: r.media }; st.bannerPreviewUrl = r.url; }
      paint();
    } catch (e) { err.replaceChildren(errBox(e)); }
  };
  photoInput.addEventListener('change', () => pick(photoInput, 'avatar'));
  bannerInput.addEventListener('change', () => pick(bannerInput, 'banner'));

  // banner chooser
  const bannerBody = h('div', {},
    h('div', { class: 'pe-swatches' },
      h('button', { class: 'pe-swatch pe-banner-swatch', type: 'button', 'aria-label': 'No banner', title: 'No banner', onclick: () => { st.banner = { kind: 'none' }; paint(); } }, h('span', { class: 'small' }, 'None')),
      AV_COLORS.map((c) => h('button', { class: 'pe-swatch pe-banner-swatch', type: 'button', 'data-cat': c, 'aria-label': 'Banner ' + AV_JEWEL[c], title: AV_JEWEL[c], onclick: () => { st.banner = { kind: 'color', color: c }; paint(); } }))),
    h('button', { class: 'btn small', type: 'button', style: 'margin-top:.5rem', onclick: () => bannerInput.click() }, 'Upload a banner image'));

  // top interests
  const topBody = h('div', { class: 'pe-chips' });
  const paintTop = () => {
    const opt = d.topInterestOptions || [];
    topBody.replaceChildren(...(opt.length ? opt.map((o) => {
      const on = st.top.some((t) => t.type === o.type && t.id === o.id);
      return h('button', { class: 'chip pe-chip' + (on ? ' on' : ''), type: 'button', 'data-cat': o.categorySlug || null, 'aria-pressed': String(on), onclick: () => {
        if (on) st.top = st.top.filter((t) => !(t.type === o.type && t.id === o.id));
        else if (st.top.length >= 5) return toast('You can show up to 5 top interests');
        else st.top.push({ type: o.type, id: o.id });
        paintTop(); paint();
      } }, o.name);
    }) : [h('span', { class: 'small muted' }, 'Follow some categories or topics and they’ll appear here to choose from.')]));
  };
  paintTop();

  // pinned post
  const pin = h('select', { id: 'pe-pin', 'aria-label': 'Pinned post' }, h('option', { value: '' }, 'No pinned post'),
    (d.myPosts || []).map((p) => h('option', { value: String(p.id), selected: st.pinned === p.id }, (p.body || (p.kind === 'image' ? 'Photo' : p.kind === 'video' ? 'Video' : 'Post')).slice(0, 70))));

  const payload = () => ({
    displayName: dn.value, bio: bio.value, pronouns: pronouns.value, city: city.value,
    links: linkInputs.map((x) => ({ url: x.url.value.trim(), label: x.label.value.trim() })).filter((l) => l.url),
    avatar: st.avatar.kind === 'photo' ? { kind: 'photo', media: st.avatar.media || (d.avatarChoice && d.avatarChoice.media) } : st.avatar.kind === 'drawn' ? { kind: 'drawn', key: st.avatar.key, color: st.avatar.color || null } : { kind: 'initials' },
    banner: st.banner.kind === 'photo' ? { kind: 'photo', media: st.banner.media || undefined, keep: !st.banner.media } : st.banner,
    topInterests: st.top, pinnedPostId: pin.value ? Number(pin.value) : null,
  });

  const save = h('button', { class: 'btn accent grow lg', type: 'button', onclick: async (e) => {
    e.target.disabled = true; err.replaceChildren();
    try {
      const body = payload();
      if (body.avatar.kind === 'drawn' && !body.avatar.key) throw new Error('Pick a drawn avatar.');
      if (body.banner.kind === 'photo' && !body.banner.media) delete body.banner; // unchanged uploaded banner
      if (acct !== me.accountType) await api('/me', { method: 'PUT', body: { accountType: acct } });
      await api('/profile', { method: 'PUT', body });
      await refreshMe(); toast('Profile saved'); if (onDone) onDone();
    } catch (er) { err.replaceChildren(errBox(er)); e.target.disabled = false; }
  } }, onboarding ? 'Save and continue' : 'Save profile');
  const reset = h('button', { class: 'btn ghost', type: 'button', onclick: async () => {
    try { await api('/profile/avatar', { method: 'DELETE' }); st.avatar = { kind: 'initials' }; st.avatarPreviewUrl = null; await refreshMe(); paint(); toast('Back to your initials'); } catch (e) { err.replaceChildren(errBox(e)); }
  } }, 'Reset to initials');

  view.replaceChildren(
    ...(onboarding ? [] : [preview]),
    onboarding
      ? h('div', { class: 'pe-sec pe-sec-first' }, modes, avBody)
      : h('div', { class: 'pe-sec' }, h('h3', {}, 'Avatar'), modes, avBody, h('div', { style: 'margin-top:.5rem' }, reset)),
    ...(onboarding ? [] : [h('div', { class: 'pe-sec' }, h('h3', {}, 'Banner'), bannerBody)]),
    ...(onboarding ? [] : [h('div', { class: 'pe-sec' }, h('h3', {}, 'About you'),
      h('label', { for: 'pe-dn' }, 'Display name'), dn,
      h('label', { for: 'pe-bio' }, 'Bio'), bio, bioCount,
      h('label', {}, 'Account type'), acctRow,
      h('label', { for: 'pe-pronouns' }, 'Pronouns (optional)'), pronouns,
      h('label', { for: 'pe-city' }, 'City (optional)'), city, h('p', { class: 'small muted' }, 'City only — never a street address.'),
      h('label', {}, 'Links (up to 3)'), linkRows)]),
    ...(onboarding ? [] : [h('div', { class: 'pe-sec' }, h('h3', {}, 'Top interests'), h('p', { class: 'small muted' }, 'Up to 5 of the categories and topics you follow.'), topBody)]),
    ...(onboarding ? [] : [h('div', { class: 'pe-sec' }, h('h3', {}, 'Pinned post'), pin)]),
    photoInput, bannerInput, err,
    h('div', { class: 'row', style: 'margin-top:1rem' }, save));
  paint();
  return view;
}
route('/profile-edit', () => { const v = h('div', {}, loading()); shell(v, 'profile'); profileEditor({ onDone: () => go('#/profile') }).then((e) => { v.replaceChildren(h('p', { class: 'small' }, h('a', { href: '#/profile' }, '← Back to profile')), h('h1', {}, 'Edit profile'), e); }); });
