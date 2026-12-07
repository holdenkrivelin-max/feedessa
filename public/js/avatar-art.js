'use strict';
// The drawn avatar set: 24 original line-art pictures on a 64x64 canvas. Strokes use currentColor, so each one
// takes the ink colour of its category-coloured background. Used by the app (picker, avatars everywhere) and by
// the server (public share pages and OG card images). No copyrighted characters: simple faces, animals, objects.
(function (root) {
  const S = 'fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"';
  const F = 'fill="currentColor"';
  const ART = {
    // ---- abstract faces ----
    smile: `<circle cx="32" cy="32" r="19" ${S}/><circle cx="25" cy="28" r="2.2" ${F}/><circle cx="39" cy="28" r="2.2" ${F}/><path d="M24 37q8 7 16 0" ${S}/>`,
    wink: `<circle cx="32" cy="32" r="19" ${S}/><path d="M21 28h7" ${S}/><circle cx="39" cy="28" r="2.2" ${F}/><path d="M25 37q7 6 14 0" ${S}/>`,
    shades: `<circle cx="32" cy="33" r="19" ${S}/><path d="M17 27h13v5a6.5 6.5 0 01-13 0zM34 27h13v5a6.5 6.5 0 01-13 0zM30 28h4" ${S}/><path d="M26 41q6 4 12 0" ${S}/>`,
    calm: `<circle cx="32" cy="32" r="19" ${S}/><path d="M21 28q4 3 8 0M35 28q4 3 8 0" ${S}/><path d="M27 39h10" ${S}/>`,
    surprised: `<circle cx="32" cy="32" r="19" ${S}/><circle cx="25" cy="28" r="2.4" ${F}/><circle cx="39" cy="28" r="2.4" ${F}/><circle cx="32" cy="39" r="3.5" ${S}/>`,
    laugh: `<circle cx="32" cy="32" r="19" ${S}/><path d="M21 28q4-4 8 0M35 28q4-4 8 0" ${S}/><path d="M23 35h18a9 9 0 01-18 0z" ${S}/>`,
    sleepy: `<circle cx="32" cy="32" r="19" ${S}/><path d="M21 29q4 3 8 0M35 29q4 3 8 0" ${S}/><path d="M29 39q3 2 6 0" ${S}/><path d="M44 14h6l-6 6h6" ${S} stroke-width="2.2"/>`,
    profile: `<path d="M40 14c-9 0-15 6-15 14 0 4-2 6-4 9-1 1 0 3 2 3h2v5c0 3 2 5 5 5h8" ${S}/><circle cx="33" cy="28" r="2" ${F}/><path d="M27 37q3 2 6 0" ${S}/>`,
    // ---- animals ----
    cat: `<path d="M17 30l-2-14 11 7a22 22 0 0112 0l11-7-2 14" ${S}/><path d="M15 32a17 15 0 1034 0 17 15 0 10-34 0z" ${S}/><circle cx="26" cy="32" r="2" ${F}/><circle cx="38" cy="32" r="2" ${F}/><path d="M30 38h4l-2 2z" ${F}/><path d="M12 36h7M12 41l7-2M52 36h-7M52 41l-7-2" ${S} stroke-width="2"/>`,
    dog: `<path d="M20 20c-6 0-8 8-6 16 1 4 3 5 5 3M44 20c6 0 8 8 6 16-1 4-3 5-5 3" ${S}/><path d="M20 24a12 12 0 0124 0v12a12 12 0 01-24 0z" ${S}/><circle cx="27" cy="30" r="2" ${F}/><circle cx="37" cy="30" r="2" ${F}/><ellipse cx="32" cy="38" rx="3" ry="2.2" ${F}/><path d="M32 40v3M28 44q4 3 8 0" ${S} stroke-width="2.2"/>`,
    owl: `<path d="M18 20l4 6M46 20l-4 6" ${S}/><path d="M16 34a16 18 0 1032 0 16 18 0 10-32 0z" ${S}/><circle cx="25" cy="31" r="6" ${S}/><circle cx="39" cy="31" r="6" ${S}/><circle cx="25" cy="31" r="1.8" ${F}/><circle cx="39" cy="31" r="1.8" ${F}/><path d="M32 35l-3 4h6z" ${F}/>`,
    fox: `<path d="M16 16l6 12M48 16l-6 12" ${S}/><path d="M14 28c4-2 10-2 18-2s14 0 18 2c-2 10-9 20-18 24-9-4-16-14-18-24z" ${S}/><circle cx="25" cy="32" r="2" ${F}/><circle cx="39" cy="32" r="2" ${F}/><path d="M30 43h4l-2 2.5z" ${F}/>`,
    bird: `<path d="M22 36a13 13 0 0126 0v2a13 13 0 01-26 0z" ${S}/><circle cx="39" cy="31" r="2" ${F}/><path d="M48 33l6 2-6 3" ${S}/><path d="M24 38q7 6 14 0" ${S} stroke-width="2.2"/><path d="M30 51v4M38 51v4" ${S} stroke-width="2.2"/>`,
    fish: `<path d="M14 32c6-10 22-12 32-2 2 2 2 2 0 4-10 10-26 8-32-2z" ${S}/><path d="M46 32l8-7v14z" ${S}/><circle cx="24" cy="30" r="2" ${F}/><path d="M32 24q3 8 0 16" ${S} stroke-width="2.2"/>`,
    rabbit: `<path d="M24 28c-4-8-4-18 0-18s6 8 6 16M40 28c4-8 4-18 0-18s-6 8-6 16" ${S}/><ellipse cx="32" cy="40" rx="15" ry="13" ${S}/><circle cx="26" cy="38" r="2" ${F}/><circle cx="38" cy="38" r="2" ${F}/><path d="M30 44h4l-2 2z" ${F}/>`,
    bear: `<circle cx="19" cy="20" r="6" ${S}/><circle cx="45" cy="20" r="6" ${S}/><circle cx="32" cy="34" r="18" ${S}/><circle cx="25" cy="31" r="2" ${F}/><circle cx="39" cy="31" r="2" ${F}/><ellipse cx="32" cy="40" rx="6" ry="4.5" ${S} stroke-width="2.2"/><ellipse cx="32" cy="38.5" rx="2.4" ry="1.6" ${F}/>`,
    // ---- objects ----
    camera: `<rect x="13" y="22" width="38" height="26" rx="5" ${S}/><path d="M24 22l3-5h10l3 5" ${S}/><circle cx="32" cy="35" r="8" ${S}/><circle cx="44" cy="28" r="1.6" ${F}/>`,
    book: `<path d="M32 20c-5-4-12-4-18-2v28c6-2 13-2 18 2 5-4 12-4 18-2V18c-6-2-13-2-18 2z" ${S}/><path d="M32 20v28" ${S}/>`,
    coffee: `<path d="M16 24h28v12a12 12 0 01-12 12h-4a12 12 0 01-12-12z" ${S}/><path d="M44 28h4a5 5 0 010 10h-4" ${S}/><path d="M25 12c-2 3 2 5 0 8M34 12c-2 3 2 5 0 8" ${S} stroke-width="2.2"/>`,
    headphones: `<path d="M15 38v-6a17 17 0 0134 0v6" ${S}/><rect x="12" y="34" width="9" height="15" rx="4" ${S}/><rect x="43" y="34" width="9" height="15" rx="4" ${S}/>`,
    plant: `<path d="M22 40h20l-3 12H25z" ${S}/><path d="M32 40V22" ${S}/><path d="M32 30c-8 0-12-5-12-12 7 0 12 4 12 12zM32 26c8 0 12-5 12-12-7 0-12 4-12 12z" ${S}/>`,
    rocket: `<path d="M32 10c8 6 11 16 9 28H23c-2-12 1-22 9-28z" ${S}/><circle cx="32" cy="26" r="4" ${S}/><path d="M23 32l-7 8h7M41 32l7 8h-7" ${S}/><path d="M28 42q4 10 8 0" ${S}/>`,
    mountain: `<path d="M10 48l14-22 8 11 6-8 16 19z" ${S}/><path d="M20 32l4 5 4-4" ${S} stroke-width="2.2"/><circle cx="45" cy="17" r="4" ${S} stroke-width="2.2"/>`,
    music: `<path d="M26 44V18l22-5v26" ${S}/><ellipse cx="21" cy="45" rx="5.5" ry="4.5" ${S}/><ellipse cx="43" cy="40" rx="5.5" ry="4.5" ${S}/>`,
  };
  const NAMES = {
    smile: 'Smile', wink: 'Wink', shades: 'Shades', calm: 'Calm', surprised: 'Surprised', laugh: 'Laugh', sleepy: 'Sleepy', profile: 'Side profile',
    cat: 'Cat', dog: 'Dog', owl: 'Owl', fox: 'Fox', bird: 'Bird', fish: 'Fish', rabbit: 'Rabbit', bear: 'Bear',
    camera: 'Camera', book: 'Book', coffee: 'Coffee', headphones: 'Headphones', plant: 'Plant', rocket: 'Rocket', mountain: 'Mountain', music: 'Music',
  };
  const api = { ART, NAMES, KEYS: Object.keys(ART) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AvatarArt = api;
})(typeof window !== 'undefined' ? window : globalThis);
