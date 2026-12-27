import { rupees, type MealPlan, type Option } from '../api.ts';
import { Food } from './food.tsx';
import { Icon, Rating, VegMark } from './ui.tsx';

type Pick = (text: string) => void;

/** Dishes to choose from. The button says out loud what a person would type. */
export function Options(props: { options: Option[]; active: boolean; instead: boolean; onPick: Pick }) {
  return (
    <ul className="options" aria-label={props.instead ? 'Other choices' : 'Choices'}>
      {props.instead && <li className="muted">Or have one of these instead</li>}
      {props.options.map((o) => (
        <li key={o.dish_id}>
          <Food name={o.name} size={56} />
          <div className="grow">
            <strong>
              <VegMark type={o.veg_type} /> {o.name}
            </strong>
            <span className="facts">
              <Rating value={o.rating} />
              <span>
                {o.restaurant_name}, {o.eta_minutes} min
                {o.times_ordered ? `, had ${o.times_ordered === 1 ? 'once' : `${o.times_ordered} times`}` : ''}
              </span>
            </span>
          </div>
          <span className="num price">{rupees(o.price)}</span>
          {props.active && (
            <button
              onClick={() => props.onPick(`Add ${o.name} from ${o.restaurant_name}`)}
              aria-label={`Choose ${o.name}`}
            >
              Choose
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Whole meals for a group, side by side, each from one kitchen. */
export function Plans(props: {
  plans: MealPlan[];
  people: number;
  chosen: string | null;
  active: boolean;
  onPick: Pick;
}) {
  return (
    <ul className="plans" aria-label={`Meals for ${props.people}`}>
      {props.plans.map((p) => {
        const chosen = p.restaurant_id === props.chosen;
        return (
          <li key={p.restaurant_id} className={chosen ? 'chosen' : ''}>
            <header>
              <strong>{p.restaurant_name}</strong>
              <span className="num price">{rupees(p.total)}</span>
            </header>
            <p className="facts">
              <Rating value={p.rating} />
              <span>
                {rupees(p.per_person)} each, {p.eta_minutes} min
              </span>
            </p>
            <ul>
              {p.items.map((i) => {
                const needs = i.for.filter((who) => who !== 'anyone');
                return (
                  <li key={i.dish_id}>
                    <Food name={i.name} size={34} />
                    <span className="grow">
                      {i.quantity} × {i.name}
                      {needs.length > 0 && <em>{needs.join('; ')}</em>}
                    </span>
                  </li>
                );
              })}
            </ul>
            {chosen ? (
              <p className="ok">
                <Icon name="check" />
                In your cart
              </p>
            ) : (
              props.active && (
                <button onClick={() => props.onPick(`Take the meal from ${p.restaurant_name}`)}>Take this one</button>
              )
            )}
          </li>
        );
      })}
    </ul>
  );
}
