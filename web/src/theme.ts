export type Theme = 'system' | 'light' | 'dark';

const KEY = 'twiggy.theme';
const system = matchMedia('(prefers-color-scheme: dark)');
export const savedTheme = () => (localStorage.getItem(KEY) as Theme | null) ?? 'system';

function apply() {
  const theme = savedTheme();
  const dark = theme === 'dark' || (theme === 'system' && system.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
export function setTheme(theme: Theme) {
  localStorage.setItem(KEY, theme);
  apply();
}
/** Runs before the first paint, so the page never flashes in the wrong colours. */
export function startTheme() {
  apply();
  system.addEventListener('change', apply);
}
