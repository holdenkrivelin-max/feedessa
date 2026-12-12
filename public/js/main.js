'use strict';
// ---- boot + routes ----
function needAuth(handler) {
  return async (params) => {
    if (!F.me) { try { await refreshMe(); } catch { return go('#/auth'); } }
    if (!F.me.onboarded) return go('#/onboarding');
    const out = handler(params);
    if (typeof maybeConductPrompt === 'function') maybeConductPrompt();
    return out;
  };
}
route('/auth', async (p) => { if (F.me) { return go(F.me.onboarded ? '#/' : '#/onboarding'); } authPage(p); });
route('/tour', tourPage);
route('/onboarding', async (p) => { if (!F.me) { try { await refreshMe(); } catch { return go('#/auth'); } } if (F.me.onboarded && !p.query.redo) return go('#/'); onboardingPage(p); });
route('/', needAuth(() => feedPage()));
route('/feed', needAuth(() => feedTabPage()));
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
route('/security', needAuth(() => securityPage()));
route('/profile/security', needAuth(() => securityPage()));
route('/moderation', needAuth(() => moderationPage()));
route('/conduct', () => { location.href = '/conduct'; });
route('/safety', () => { location.href = '/safety'; });
route('/week', needAuth(weekReviewPage));
route('/about', async () => { if (!F.me) await peekMe(); aboutPage(); });

(async function boot() {
  await peekMe();
  if (F.me) liveStart();
  if (!F.me && !/^#\/(about|tour|auth|conduct|safety|waitlist)/.test(location.hash || '')) { location.hash = '#/auth'; return; }
  render();
})();

// Tapping a link to the screen you're already on refreshes it (e.g. Home tab = refresh feed).
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[href^="#/"]');
  if (a && a.getAttribute('href') === location.hash && !e.defaultPrevented) { e.preventDefault(); window.scrollTo(0, 0); render(); }
});
