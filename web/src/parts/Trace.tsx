import type { ToolPart } from '../api.ts';
import { Icon } from './ui.tsx';

/** What each tool did, and what it is doing while it runs. */
const words: Record<string, [done: string, doing: string]> = {
  search_restaurants: ['Searched restaurants', 'Searching restaurants'],
  get_menu: ['Read the menu', 'Reading the menu'],
  plan_group_meal: ['Planned a meal for everyone', 'Planning a meal for everyone'],
  add_to_cart: ['Added to cart', 'Adding to cart'],
  update_cart_item: ['Changed the cart', 'Changing the cart'],
  view_cart: ['Checked the cart', 'Checking the cart'],
  preview_order: ['Previewed the order', 'Preparing the bill'],
  place_order: ['Placed the order', 'Placing the order'],
  track_order: ['Checked the order', 'Checking the order'],
  cancel_order: ['Cancelled the order', 'Cancelling the order'],
  get_profile: ['Read your profile', 'Reading your profile'],
};
export const toolDone = (name: string) => words[name]?.[0] ?? name;

/** What Genie did, in plain words first, with the raw call one level down. */
export function Trace({ tools, running }: { tools: ToolPart[]; running: string | null }) {
  if (!tools.length && !running) return null;
  const refused = tools.filter((t) => !t.ok).length;
  return (
    <details className="trace">
      <summary>
        {running ? (
          <span className="working">{words[running]?.[1] ?? running}…</span>
        ) : (
          <span>
            {tools.length} {tools.length === 1 ? 'step' : 'steps'}
            {refused > 0 && <b> {refused} refused</b>}
          </span>
        )}
        <Icon name="chevron" />
      </summary>
      <ol>
        {tools.map((t, i) => (
          <li key={i} className={t.ok ? '' : 'refused'}>
            <span className="what">
              {t.ok ? toolDone(t.name) : `${t.blocked_by ? 'Genie stopped' : 'Twiggy refused'} ${t.name}`}
            </span>
            <span className="num muted">{t.ms} ms</span>
            <span className="summary">{t.summary}</span>
            <code>
              {t.name}(
              {Object.entries(t.args)
                .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
                .join(', ')}
              )
            </code>
          </li>
        ))}
      </ol>
    </details>
  );
}
