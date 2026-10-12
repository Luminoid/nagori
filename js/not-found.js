// 404.html: the header, texts and theme of the other pages, nothing else.
import { setupThemeToggle } from './util.js';
import { applyLang, setupLanguageToggle, t, themeLabel } from './i18n.js';
import { loadSite, applySite, pageTitle } from './site.js';
import { registerOffline } from './offline.js';

async function main() {
  await loadSite();
  applyLang();
  applySite();
  document.title = pageTitle(t('notFound.title'));
  // The page may carry a <base> (make index writes one for a deployed site), against which "#main" would resolve to the home page.
  document.querySelector('.skip-link')?.setAttribute('href', `${location.pathname}${location.search}#main`);
  setupThemeToggle(themeLabel);
  setupLanguageToggle();
  registerOffline();
}

main();
