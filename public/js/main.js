'use strict';
// ---- boot + routes ----
function needAuth(handler) {
  return async (params) => {
    if (!F.me) { try { await refreshMe(); } catch { return go('#/auth'); } }
    if (!F.me.onboarded) return go('#/onboarding');
    return handler(params);
  };
}
route('/auth', async () => { if (F.me) { return go(F.me.onboarded ? '#/' : '#/onboarding'); } authPage(); });
route('/onboarding', async (p) => { if (!F.me) { try { await refreshMe(); } catch { return go('#/auth'); } } if (F.me.onboarded && !p.query.redo) return go('#/'); onboardingPage(p); });
route('/', needAuth(() => feedPage()));
route('/compose', needAuth(() => composePage()));
route('/discover', needAuth(discoverPage));
route('/search', needAuth(searchPage));
route('/following', needAuth(() => followingPage()));
route('/profile', needAuth((p) => profilePage(p)));
route('/profile/:tab', needAuth(profilePage));
route('/u/:username', needAuth(userPage));
route('/cat/:slug', needAuth(categoryPage));
route('/c/:id', needAuth(communityPage));
route('/center/:id', needAuth(centerPage));
route('/post/:id', needAuth(postPage));
route('/control', needAuth(() => controlPage()));
route('/notifications', needAuth(() => notificationsPage()));
route('/messages', needAuth(messagesPage));
route('/messages/new', needAuth(newMessagePage));
route('/messages/new-group', needAuth(newGroupPage));
route('/messages/:id', needAuth(threadPage));
route('/weekly', needAuth(weeklyPage));
route('/predict', needAuth(predictPage));
route('/polls', needAuth(pollsPage));
route('/poll/:slug/archive', needAuth(pollArchivePage));
route('/poll/:slug', needAuth(pollPage));
route('/about', async () => { if (!F.me) { try { await refreshMe(); } catch { /* signed out */ } } aboutPage(); });

(async function boot() {
  try { await refreshMe(); } catch { F.me = null; }
  if (!F.me && !(location.hash || '').startsWith('#/about') && location.hash !== '#/auth') { location.hash = '#/auth'; return; }
  render();
})();

// Tapping a link to the screen you're already on refreshes it (e.g. Home tab = refresh feed).
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href^="#/"]');
  if (a && a.getAttribute('href') === location.hash && !e.defaultPrevented) { e.preventDefault(); window.scrollTo(0, 0); render(); }
});
