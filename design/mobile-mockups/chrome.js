/*
 * Injects the phone status bar, dynamic island and home indicator into every
 * .screen, then supports ?screen rendering: open the page with #home or #chat
 * to render a single 390x844 screen for close inspection.
 */
const phoneChrome = `
  <div class="statusbar">
    <span>9:41</span>
    <span class="st-right">
      <svg width="20" height="14" viewBox="0 0 20 14" fill="currentColor" aria-hidden="true">
        <rect x="0" y="9" width="3" height="5" rx="1"/>
        <rect x="5.5" y="6" width="3" height="8" rx="1"/>
        <rect x="11" y="3" width="3" height="11" rx="1"/>
        <rect x="16.5" y="0" width="3" height="14" rx="1"/>
      </svg>
      <svg width="19" height="14" viewBox="0 0 19 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
        <path d="M2 4.2a13.5 13.5 0 0 1 15 0"/>
        <path d="M4.7 7.6a9 9 0 0 1 9.6 0"/>
        <path d="M7.4 10.9a4.5 4.5 0 0 1 4.2 0"/>
        <circle cx="9.5" cy="12.8" r="1" fill="currentColor" stroke="none"/>
      </svg>
      <svg width="27" height="14" viewBox="0 0 27 14" aria-hidden="true">
        <rect x="0.6" y="0.6" width="22" height="12.8" rx="4" fill="none" stroke="currentColor" stroke-width="1" opacity=".4"/>
        <rect x="2.2" y="2.2" width="17" height="9.6" rx="2.4" fill="currentColor"/>
        <rect x="24.2" y="4.6" width="2.2" height="4.8" rx="1.1" fill="currentColor" opacity=".45"/>
      </svg>
    </span>
  </div>
  <div class="island"></div>
  <div class="home-ind"></div>`;

document.querySelectorAll('.screen').forEach((screen) => {
  screen.insertAdjacentHTML('afterbegin', phoneChrome);
});

const only = location.hash.slice(1);
if (only === 'home' || only === 'chat') {
  document.documentElement.dataset.only = only;
  document.querySelectorAll('.shot').forEach((shot) => {
    if (shot.dataset.screen !== only) shot.remove();
  });
}
