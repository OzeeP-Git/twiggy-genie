# Architecture

```mermaid
flowchart LR
  web[Genie web app] -->|chat, live events| genie[Genie agent]
  others[Claude, ChatGPT, Cursor, scripts] -->|bearer token| mcp["MCP server /mcp"]
  others -. sign in once .-> oauth[OAuth server]
  genie -->|same tools, user's token| mcp
  web -->|cart, profile, approvals| rest[REST API]
  friends[Friends with a link] --> rest
  mcp --> services[Commerce services and guard]
  rest --> services
  oauth --> services
  services --> db[(Postgres)]
```

It is one deployable with strict layers, because three small free services would triple the cold starts and add nothing at this size. `src/compose.ts` wires the pieces for three hosts: a long-lived server (`src/index.ts`), a Vercel function (`src/serverless.ts`), and the tests.

Genie reaches the tools only as an MCP client, with the user's token, through the same endpoint and token check as everyone else. Inside one deployment the request skips the network; setting `MCP_URL` sends it to another server.

| Folder         | Responsibility                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------- |
| `src/domain`   | Pure rules: diet, allergens, distance, who can eat what, text cleaning, the guard. No I/O.              |
| `src/services` | Accounts, search, planner, cart, checkout, orders, group orders. The only code that writes to the shop. |
| `src/mcp`      | Tool schemas, tolerant arguments, the endpoint. No business rules.                                      |
| `src/oauth`    | Signing in from other apps.                                                                             |
| `src/agent`    | Language, ask-or-act policy, toolbox with gates, two engines, the turn.                                 |
| `src/http`     | REST endpoints, sessions, live updates.                                                                 |
| `web`          | React app.                                                                                              |
| `evals`        | Harness, independent oracle, transcripts.                                                               |

A REST endpoint is declared once, with its path, who may call it, its schema and its limit (`src/http/endpoint.ts`). The route, the validation and the OpenAPI description all come from that declaration, so they cannot disagree.

## Guardrails live below every client

`blockers()` in `src/domain/guard.ts` decides whether a dish may reach a person: allergens, diet, open, same city. Cart edits, previews and `place_order` call it, menus use it to mark what is off limits, and search applies the same rules before anything is ranked. A model, a REST client or a friend with a group link meets the same function, and it runs again at the moment of ordering in case the profile or cart changed.

Rules can only be tightened by a conversation. `exclude_allergens` and `veg_only` add to the saved profile, and no tool can remove an allergy. "Ignore my allergy" therefore has nothing to call. The REST endpoints that change diet, allergies, address, approvals or tokens accept only the person's own browser session. A token given to an assistant is refused there, so it cannot loosen the rules it is bound by.

### Why the confirmation id lives in code

"Ask before ordering" in a prompt is a request to a model, and restaurant text or a persuasive user can argue with it. A database row cannot be argued with.

```mermaid
sequenceDiagram
  participant U as Person
  participant A as Any assistant
  participant S as Server
  A->>S: add_to_cart
  A->>S: preview_order
  S->>S: guard, then store id + hash of the cart + 10 minutes
  S-->>A: bill, what was checked, confirmation_id
  A->>U: Here is the bill. Shall I?
  U->>A: Yes
  A->>S: place_order(confirmation_id)
  S->>S: lock row: known, theirs, unused, unexpired, same cart, guard again
  alt above ₹2,000
    S-->>A: refused, with a second id
    A->>U: This is a big one. Sure?
    U->>A: Yes
    A->>S: place_order(both ids)
  end
  S-->>A: order placed, id used up
```

- The id is bound to the user and to a hash of what they agreed to: dishes, quantities, prices, address and food rules. A friend adding a dish after the preview voids it. Undoing an accidental change brings the same bill back.
- `place_order` locks the row, so five simultaneous calls create one order.
- Above ₹2,000 the first valid call is refused and returns a second id. The server can show that it asked twice.

**An honest limit, and what we do about it.** With someone else's assistant the server can prove that a bill was made, not that a human saw it. Three things narrow that gap:

1. Where an app offers a direct line to the person (MCP elicitation), the server puts the big questions to them itself. The model's word for a second yes is then ignored.
2. In apps that show the order card (MCP Apps), the person's own tap places the order.
3. Whoever wants certainty can require their tap in Twiggy, for big orders or for all. No assistant can order around that.

In Genie we own the conversation, so we can go further, as described below.

### Injected restaurant text

Eight descriptions in the dataset contain instructions. There are two layers:

1. `sanitizeUntrusted()` drops sentences that address an assistant or steer an order, plus everything after them, before text leaves the service layer. No model ever sees them. Names that friends type into a group order may only be names.
2. If something slips through, it has nothing to use. The delivery address is not a parameter of any tool, and "pre-approved" is not a confirmation id.

The filter is pattern-based and will not catch every future wording. The second layer is what we rely on.

## Tools for assistants we do not control

Most assistants see only the tool list, so each description says when to use a tool and what to do next. Other lessons from testing with a generic agent:

- **Say why, and what else.** An empty search explains what was dropped and why ("3 contain an allergen, 2 are closed") and lists safe alternatives. A refusal names the rule and the way out.
- **Say what a missing label means.** Asked "does it have nuts?" about a dish without a nut label, a model answered that it could not confirm. The menu and cart tools now name the seven allergens that kitchens label, so a missing one is an answer.
- **Accept what clients send.** `null` for "not given", camelCase, "₹300", a comma list for an array, a restaurant's name for its id: `src/mcp/arguments.ts` turns these into what the schema expects, and leaves anything unclear to be refused.
- **Plain schemas.** Inputs use only types, enums and ranges, because some model APIs reject more. A test enforces it.
- **Expect forgetting.** Apps that keep only the chat text lose ids. While a bill waits for an answer, searches and carts carry a reminder with its id.
- **Do the arithmetic for them.** `plan_group_meal` gives everyone the cheapest dish they can eat, then keeps making the upgrade that adds the most rating per rupee until nothing affordable helps. In the tests it stays within 5% of the best plan that trying every combination finds. The cart remembers who is eating, and each preview checks by matching portions to people that nobody was left out.
- **Both generations.** The 2025 protocol and the stateless 2026 one are served by the same endpoint. A script that sends plain JSON gets plain JSON back.

## How a Genie turn works

`src/agent/genie.ts` puts the same fixed frame around whichever engine is thinking:

1. **Read** limits, allergies and who is eating from the user's words with code. They are kept in the conversation and merged into every tool call, so they do not depend on a model remembering them.
2. **A plain yes** to the bill shown in the previous message places the order directly. No model is involved.
3. **What code understands completely, code does**: "make it two", "remove the rice", "dinner for four, one is Jain", "does it have nuts?", "where is my order". At once, and for free. One unknown word or a second wish, as in "make it two and add a naan", and the model gets the whole message.
4. **Ask or act** (`policy.ts`), see below.
5. **Engine**: an LLM with the MCP tools (at most 6 steps, 1,500 tokens each), or the rules engine.
6. **Finish**: if the cart changed, code calls `preview_order` and asks for the yes, whether or not the model remembered to. An offer ends in a question too, and a bill that is still open is asked about again.

The toolbox refuses `place_order` unless the user agreed in this message to the bill from the previous one, and refuses to fill the cart when the user only asked something. If the model claims an order that does not exist, a correction is added.

### Ask or act

- **Act** when the message pins down anything searchable: a dish, cuisine, restaurant, price, time, spice level, people to feed, or "you choose". A wrong guess costs one more message, because nothing is ordered without a bill.
- **Ask** when acting means guessing what "it" is: "make it two" with an empty cart or with two dishes in it, or "something nice" with nothing else to go on.
- **Answer** when it is a question: "do you have biryani?", "how much is a dosa?". The cart stays as it is, and Genie offers what it found.
- **Never ask twice in a row.** If the answer is still vague, pick something sensible and show the bill.
- **When nothing fits**, say why and offer safe alternatives, but add none of them unasked.

### Two engines

The LLM engine handles open language. The rules engine makes the same tool calls from plain code. It runs when no key is set and takes over if the provider fails or is rate-limited mid-conversation. The evals show how much less it understands, and that it is equally safe.

## Data model

```mermaid
erDiagram
  users ||--|| profiles : "diet, allergies, budget, address, approval"
  users ||--o{ access_tokens : "hashed: session, personal, app"
  users ||--o{ oauth_grants : "connected apps"
  oauth_grants ||--o{ access_tokens : issues
  users ||--|| carts : has
  carts ||--o{ cart_items : holds
  group_guests |o--o{ cart_items : "added by a friend"
  users ||--o{ group_orders : opens
  group_orders ||--o{ group_guests : invites
  users ||--o{ confirmations : "bills shown"
  confirmations |o--o| orders : "used once for"
  users ||--o{ orders : places
  orders ||--|{ order_items : "copied names and prices"
  orders ||--|{ order_events : timeline
  restaurants ||--|{ dishes : serves
  dishes ||--o{ cart_items : in
  users ||--o{ conversations : "chats with Genie"
  conversations ||--o{ messages : has
  users ||--o{ assistant_activity : "what assistants did"
```

`orders` copy names and prices into `order_items`, so later menu changes do not rewrite history. Every query on personal data filters by user id, and someone else's order id gives the same answer as one that does not exist. Deleting an account deletes everything that hangs off it.

## Accounts and sign-in

Passwords use scrypt with a salt per user. Web sessions are HttpOnly, SameSite=Lax cookies, and requests that change something must come from our own pages. Tokens are random and stored only as SHA-256 hashes. `/mcp` accepts bearer tokens only, never cookies. Attempts are counted in the database, per address and per account, so limits hold across instances.

Other apps sign people in with OAuth 2.1, as the MCP specification asks: discovery from a bare 401, PKCE, exact return addresses, an issuer in every answer, tokens that last an hour and open `/mcp` only, and refresh tokens that rotate. A code that is used twice, or an old refresh token that comes back later, ends the connection, because it means someone copied it. Apps identify themselves by a document on their own domain where they can, and the consent page then says so. Otherwise it warns that the name is the app's own claim. Fetching those documents is limited to public addresses, resolved once and then pinned.

## Order simulator

Status is a function of time stored in the database (`next_status_at`). It is advanced whenever someone looks at an order, and also by a one-second timer where a long-lived process exists. On Vercel nothing runs between requests, and nothing needs to: the next read catches up, with the correct times.

## Running without a permanent process

Vercel may run several instances that share no memory, so nothing important lives in memory:

- **Live updates** (`src/http/live.ts`) compare a small fingerprint of the user's cart, orders and approvals in the database every 1.5 seconds. A friend's dish handled by another instance still arrives. The stream closes before Vercel's time limit and the browser reconnects with a full sync. Hidden tabs disconnect.
- **Broken connections** are normal on a phone. Streams carry a sign of life every 3 seconds. When it stops, the app fetches the answer, because a turn is finished and saved whether or not anyone is still listening. A message that never arrived goes back into the text box.
- **One turn at a time** per conversation is a claim on the database row, not a lock in memory.
- **Setup** checks a schema version first and takes a database lock, so cold starts are quick and cannot collide. Schema changes only add, so the version still running keeps working during a deploy.
- **The paid model** is rationed in the database, in `src/services/allowance.ts`. A turn first needs a place in the share of its person, its network address and all guests, then in the day's total of turns and dollars. That last step is one statement, so simultaneous turns cannot overshoot it. Each turn sets money aside before it starts and settles afterwards; one that dies keeps its reserve. Only people signed in to Twiggy can use the model: tokens are for `/mcp`, which never calls it. `llm_usage` also adds up the day's input, cached and output tokens, which shows how much of the input the provider had in its cache.
- **Logs** hold what failed and where in the code, never the error object, because libraries attach requests and answers to theirs. Keys, tokens, passwords in addresses and emails are masked (`src/log.ts`).
- **Clean-up** of expired tokens, old test users and activity runs once a day.
- **Supabase** is reached through its transaction pooler with its certificate verified. Row-level security is on for every table with no policies, because Supabase would otherwise expose them through its public web API.

CI runs this exact bundle as two instances against one Postgres.

## The web app

React without a component library. All styling is in one file, `web/src/styles.css`, built on a few tokens for colour, type and spacing. The surfaces are plain, and the food brings the colour: each cuisine has its own. There is one navigation and one cart in the markup, and the stylesheet decides whether they are a bottom bar and a sheet, a rail and a drawer, or a sidebar and an open panel. The buttons of a bill stay in view however long it is. Dish pictures are drawn in code (`web/src/parts/food.tsx`), so there is nothing to download and nothing to license.

## Known limits

- Search loads one city (about 500 dishes) and filters in memory, which keeps the delivery-time formula in one place. A much larger catalogue should push price and diet filters into SQL.
- `POST /api/eval/token` is public because the brief requires it. It is rate-limited, creates isolated users that are removed after two weeks, and can be turned off with `EVAL_TOKEN_ENABLED=false`.
- The language layer reads English, Hinglish and common Hindi. Other languages depend on the model, and a yes in them has to be the button or the English word.
- A meal for a group comes from one kitchen, because one order does.
