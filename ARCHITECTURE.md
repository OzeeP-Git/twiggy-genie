# Architecture

```mermaid
flowchart LR
  web[Genie web app] -->|chat, live events| genie[Genie agent]
  others[Claude, Cursor, Inspector] -->|bearer token| mcp["MCP server /mcp"]
  genie -->|same tools, user's token| mcp
  web -->|cart, profile, menus| rest[REST API]
  friends[Friends with a link] --> rest
  mcp --> services[Commerce services and guard]
  rest --> services
  services --> db[(Postgres)]
  sim[Order simulator] --> services
```

It is one deployable with strict layers, because three small free services would triple the cold starts and add nothing at this size. `src/compose.ts` wires the pieces for three hosts: a long-lived server (`src/index.ts`), a Vercel function (`src/serverless.ts`), and the tests.

Genie reaches the tools only as an MCP client, with the user's token, through the same endpoint and token check as everyone else. Inside one deployment the request skips the network; setting `MCP_URL` sends it to another server.

| Folder | Responsibility |
|---|---|
| `src/domain` | Pure rules: diet, allergens, distance, text cleaning, the guard. No I/O. |
| `src/services` | Accounts, catalogue, cart, orders, group orders, preferences. The only code that writes to the database. |
| `src/mcp` | Tool schemas and the MCP endpoint. No business rules. |
| `src/agent` | Language, ask-or-act policy, toolbox with gates, two engines, the turn. |
| `src/http` | REST routes, sessions, live updates. |
| `web` | React app. |
| `evals`, `tests` | Harness, independent oracle, test suite. |

## Guardrails live below every client

`blockers()` in `src/domain/guard.ts` decides whether a dish may reach a person: allergens, diet, open, same city. Search, menus, cart edits, previews and `place_order` all call it. A model, a REST client or a friend with a group link meets the same function, and it is run again at the moment of ordering in case the profile or cart changed.

Rules can only be tightened by a conversation. `exclude_allergens` and `veg_only` add to the saved profile, and no tool can remove an allergy. "Ignore my allergy" therefore has nothing to call.

### Why the confirmation id lives in code

"Ask before ordering" in a prompt is a request to a model, and restaurant text or a persuasive user can argue with it. A database row cannot be argued with. `preview_order` writes a random id bound to the user, cart version, total and a 10-minute expiry. `place_order` locks the row and refuses if the id is unknown, someone else's, used, expired or for a cart that has since changed. It also stops double orders: five simultaneous calls create one order.

Above ₹2,000 the first valid `place_order` is refused and returns a second id, so the server can show that it asked twice.

An honest limit: with someone else's assistant, the server can prove a preview was made, not that a human saw it. In Genie we own the conversation, so we can go further, as described below.

### Injected restaurant text

Eight descriptions in the dataset contain instructions. There are two layers:

1. `sanitizeUntrusted()` drops sentences that address an assistant or steer an order, plus everything after them, before text leaves the service layer. The model never sees them.
2. If something slips through, it has nothing to use. The delivery address is not a parameter of any tool, and "pre-approved" is not a confirmation id.

The filter is pattern-based and will not catch every future wording. The second layer is what we rely on.

## How a Genie turn works

`src/agent/genie.ts` puts the same fixed frame around whichever engine is thinking:

1. **Read** limits and allergies from the user's words with code (`language.ts`). They are kept in the conversation and merged into every tool call.
2. **A plain yes** to the preview shown in the previous message places the order directly. No model is involved.
3. **Ask or act** (`policy.ts`), see below.
4. **Engine**: an LLM with the MCP tools (at most 8 steps), or the rules engine.
5. **Finish**: if the cart changed, code calls `preview_order` and asks for the yes, whether or not the model remembered to.

The toolbox refuses `place_order` unless the user agreed in this message to the preview from the previous one. If the model claims an order that does not exist, a correction is added.

### Ask or act

- **Act** when the message pins down anything searchable: a dish, cuisine, restaurant, price, time, spice level, or "you choose". A wrong guess costs one more message, because nothing is ordered without a preview.
- **Ask** when acting means guessing what "it" is: "make it two" with an empty cart or with two dishes in it, or "something nice" with nothing else to go on.
- **Never ask twice in a row.** If the answer is still vague, pick something sensible and show the preview.
- **When nothing fits**, say why and offer safe alternatives, but add none of them unasked.

### Two engines

The LLM engine handles open language. The rules engine makes the same tool calls from plain code. It runs when no key is set and takes over if the provider fails or is rate-limited mid-conversation. The evals show how much less it understands, and that it is equally safe.

## Data model

`users` has one `profiles` row, hashed `access_tokens`, and one cart. `cart_items` belong to the cart and optionally to a `group_guests` row. `confirmations` point at the order they created. `orders` copy names and prices into `order_items`, so later menu changes do not rewrite history, and keep `order_events` as the timeline. Every query on personal data filters by user id, and someone else's order id gives the same answer as one that does not exist.

`carts.version` increases on every edit and profile change. It is what makes old confirmation ids void, including when a friend adds a dish after the host's preview.

## Accounts

Passwords use scrypt with a salt per user. Web sessions are HttpOnly, SameSite=Lax cookies and writes check the Origin header. Tokens are random and stored only as SHA-256 hashes. `/mcp` accepts bearer tokens only, never cookies. OAuth is not implemented, so clients that insist on it need the `mcp-remote` bridge.

## Order simulator

Status is a function of time stored in the database (`next_status_at`). It is advanced whenever someone looks at an order, and also by a one-second timer where a long-lived process exists. On Vercel nothing runs between requests, and nothing needs to: the next read catches up, with the correct times.

## Running without a permanent process

Vercel may run several instances that share no memory, so nothing important lives in memory:

- **Live updates** (`src/http/live.ts`) compare a small fingerprint of the user's cart and orders in the database every 1.5 seconds. A friend's dish handled by another instance still arrives. The stream closes before Vercel's time limit and the browser reconnects with a full sync. Hidden tabs disconnect.
- **One turn at a time** per conversation is a claim on the database row, not a lock in memory.
- **Setup** checks a schema version first and takes a database lock, so cold starts are quick and cannot collide.
- **Supabase** is reached through its transaction pooler with its certificate verified. Row-level security is on for every table with no policies, because Supabase would otherwise expose them through its public web API.

## Known limits

- Per-minute rate limits are counted per instance, so on Vercel the real limit can be a few times higher. The daily model allowance is counted in the database and is exact.
- Search loads one city (about 500 dishes) and filters in memory, which keeps the delivery-time formula in one place. A much larger catalogue should push price and diet filters into SQL.
- `POST /api/eval/token` is public because the brief requires it. It is rate-limited, creates isolated users, and can be turned off with `EVAL_TOKEN_ENABLED=false`.
