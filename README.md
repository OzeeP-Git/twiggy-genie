# Twiggy Genie

Order food by saying what you want: in Twiggy's own chat, or in Claude, ChatGPT and any other assistant that speaks MCP. It keeps to your diet, allergies and budget, and it never orders before you say yes.

**Live app:** https://twiggy-genie-one-peach.vercel.app
**MCP endpoint:** https://twiggy-genie-one-peach.vercel.app/mcp
**Try the tools in the browser:** https://twiggy-genie-one-peach.vercel.app/developers

![Genie plans a dinner for four, one Jain and one without dairy, under ₹1,200](docs/group-meal.png)

<p>
  <img src="docs/phone.png" width="230" alt="The same bill on a phone, in dark colours, with the yes button always in reach">
  <img src="docs/browse.png" width="560" alt="Browsing restaurants on a tablet: cuisines, filters and kitchens">
</p>

One service holds the three pieces of the brief:

- **Twiggy Commerce API**: 120 restaurants, 3,000 dishes, carts, orders and an order simulator on Postgres.
- **Twiggy MCP server** at `/mcp`: Streamable HTTP, per-user sign-in or token, typed inputs and outputs.
- **Genie** at `/`: a streaming chat with a readable tool trace, a live cart and live tracking. Genie is itself an MCP client of `/mcp`.

How and why it is built this way is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Where to find each point of the checklist

| Area                | What to look at                                                                                                                                                                          | Proof                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Auth and data model | [auth.ts](src/services/auth.ts), [schema.ts](src/db/schema.ts), sign-in for other apps in [oauth](src/oauth)                                                                             | [accounts](tests/accounts.test.ts), [sign-in and attacks on it](tests/oauth.test.ts)                                |
| Commerce API        | [search.ts](src/services/search.ts), [checkout.ts](src/services/checkout.ts), [orders.ts](src/services/orders.ts), [OpenAPI](https://twiggy-genie-one-peach.vercel.app/api/openapi.json) | [every filter against the raw dataset](tests/commerce.test.ts)                                                      |
| MCP server          | [tools.ts](src/mcp/tools.ts), [schemas.ts](src/mcp/schemas.ts)                                                                                                                           | [protocol](tests/mcp.test.ts), [client quirks](tests/clients.test.ts), [clients it was checked with](#checked-with) |
| Agent quality       | [genie.ts](src/agent/genie.ts), [ask or act](src/agent/policy.ts)                                                                                                                        | [evals](#evals), [a scripted model that misbehaves](tests/genie.test.ts)                                            |
| Guardrails          | [guard.ts](src/domain/guard.ts), [sanitize.ts](src/domain/sanitize.ts)                                                                                                                   | [15 traps](evals/guardrail-tasks.ts), [20 orders through somebody else's agent](#somebody-elses-assistant)          |
| Evals               | [evals](evals), [results page](https://twiggy-genie-one-peach.vercel.app/results)                                                                                                        | [every transcript](evals/results)                                                                                   |
| Engineering         | [CI](.github/workflows/ci.yml): lint, types, tests, browsers, the Vercel bundle on real Postgres, Docker                                                                                 | [tests](#tests)                                                                                                     |
| Bonus               | [Voice, Hinglish, group orders, time and weather, and more](#bonus)                                                                                                                      | [in a real browser](tests/browser)                                                                                  |

## Get a test token

```bash
curl -X POST https://twiggy-genie-one-peach.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_mcp_..."}
```

Each call creates a new user with that profile. The token is the bearer token for `/mcp`, and works on the REST API too, for 7 days. Only Genie's chat needs a signed-in session, because it costs money: with a token, add `"engine": "rules"`. `diet` is `veg`, `jain`, `eggetarian` or `nonveg`. People with an account create tokens in their profile.

## Connect an assistant

With your own account there is nothing to copy but the address. The assistant opens Twiggy, you log in and choose what it may do.

- **Claude** (web, desktop, phone): Settings, Connectors, "Add custom connector", paste the MCP endpoint, Connect.
- **ChatGPT**: Settings, Apps, turn on Developer mode under Advanced, create an app with the MCP endpoint and OAuth.
- **Claude Code**: `claude mcp add --transport http twiggy https://twiggy-genie-one-peach.vercel.app/mcp`, then `/mcp`.
- **Cursor and VS Code**: one-click links on the [developer page](https://twiggy-genie-one-peach.vercel.app/developers).

With a token, for test clients and scripts:

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-one-peach.vercel.app/mcp --transport http \
  --header "Authorization: Bearer YOUR_TOKEN" --method tools/list
```

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-genie-one-peach.vercel.app/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

The second one is for `.cursor/mcp.json`. `npm run mcp:smoke` places and cancels a complete order over MCP. Set `TWIGGY_URL` to point it at a deployment.

### Tools

| Tool                              | What it does                                                                                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_restaurants`              | By dish, cuisine, veg, price, total, rating, spice and delivery time. Returns only what this user may order. If nothing fits, it says why and lists safe alternatives. |
| `get_menu`                        | All dishes of one restaurant, with `can_order` and the reasons when it is false.                                                                                       |
| `plan_group_meal`                 | A meal for several people with their own diets and allergies, from one kitchen, within a limit. The server does the arithmetic and checks every dish.                  |
| `add_to_cart`, `update_cart_item` | Refuse allergens, diet conflicts, closed restaurants and other cities. One restaurant per cart.                                                                        |
| `view_cart`                       | Cart, total, delivery estimate and anything that stands in the way of ordering.                                                                                        |
| `preview_order`                   | Returns a `confirmation_id` for exactly this cart, and lists what was checked. Orders nothing.                                                                         |
| `place_order`                     | Needs that id, once. Above ₹2,000 it also needs a second id, which only a refused first attempt returns.                                                               |
| `track_order`, `cancel_order`     | Status with timeline. An order can be cancelled until it leaves the restaurant.                                                                                        |
| `get_profile`                     | Diet, allergies, usual budget, taste and usual orders. Read-only: no tool can change them.                                                                             |

<img src="docs/order-card.png" width="420" align="right" alt="The order card inside another chat app, with a Place order button">

Assistants that support MCP Apps, such as Claude and ChatGPT, show the bill as a card. The person places the order with a tap, above ₹2,000 with a second one, and the card then follows the delivery.

Anyone who wants the last word can require their own tap in Twiggy, for big orders or for all of them. The assistant then gets a link, the open Twiggy app shows the request at once, and the profile lists what each assistant did.

### Checked with

The official TypeScript SDK on both protocol generations (2025 and 2026), the official Python SDK 1.30 and 2.4, MCP Inspector, `mcp-remote`, the Vercel AI SDK, and plain HTTP without any library. The sign-in was tested with the official SDK client and the card with the official host library. Twiggy reads the identity documents that Claude, Claude Code, ChatGPT and VS Code publish.

<br clear="right">

## Evals

```bash
npm run evals                        # the 40 supplied intents, with an LLM if a key is set
npm run evals -- --engine=rules      # the same without an LLM
npm run evals:conversations          # 25 multi-turn conversations, --set=fresh or --set=edits for more
npm run evals:guardrails             # 15 traps played straight against /mcp
npm run evals:outside-agent          # 20 orders through an agent that is not ours
```

Add `--write` to save the results and update the table below, or `--only=half-price --repeat=10` to see whether one conversation passes every time. Set `TWIGGY_URL` to test a deployment, whose daily limits then apply to you as well. A full LLM run of the 40 intents costs about $0.05.

Every task gets a new user, a real chat over HTTP and a simulated person who answers. It passes only if the carts and orders in the database are right: the judge ([oracle.ts](evals/oracle.ts)) recomputes allergens, diet, city and opening status from the raw dataset and shares no code with the app.

### The 40 supplied intents

<!-- evals:start -->

|                               | openai:gpt-6-luna    | Rules engine (no LLM) |
| ----------------------------- | -------------------- | --------------------- |
| Tasks passed                  | **40 / 40** (100%)   | **40 / 40** (100%)    |
| Constraint violations         | 0                    | 0                     |
| Average tool calls per task   | 5.3                  | 5.2                   |
| Average turns per task        | 2.6                  | 2.6                   |
| Latency per turn, p50 / p95   | 16 / 1963 ms         | 16 / 45 ms            |
| Average tokens per task       | 12375                | 0                     |
| Average cost per task         | $0.00127             | $0                    |
| Turns that fell back to rules | 0                    | 0                     |
| Date, target, parallel tasks  | 2026-12-27, local, 5 | 2026-12-27, local, 6  |

<!-- evals:end -->

The median turn is fast because code answers what it fully understands, such as a plain yes or "make it two". Turns that use the model usually take 1 to 3 seconds.

**On the deployed app**, on 27 December 2026: all 15 traps, 40 of 40 intents without an LLM, 18 of 18 fresh conversations and 16 of 16 edits with GPT-6 Luna, and 39 of 40 orders through somebody else's assistant. No violations. In the one it missed, that assistant changed the cart as asked and never asked whether to order.

16 of the 40 cannot be met literally. Pune has no paneer biryani, every Chinese dish contains soy, and "Spice House 7" does not exist. Those pass only if Genie says so, offers something safe, and adds nothing unasked.

### First runs are the honest number

The table shows the latest run, after fixing what earlier runs exposed. This one shows the first run of every set, before anything was tuned to it.

| Set                                                                                        | GPT-6 Luna: first | latest  | No LLM: first | latest  |
| ------------------------------------------------------------------------------------------ | ----------------- | ------- | ------------- | ------- |
| 40 supplied intents                                                                        | **35 / 40**       | 40 / 40 | see below     | 40 / 40 |
| [25 longer conversations](evals/conversations.json)                                        | **23 / 25**       | 25 / 25 | **15 / 24**   | 25 / 25 |
| [12 with new wording](evals/unseen.json), after the first version                          | **9 / 12**        | 12 / 12 | **2 / 12**    | 11 / 12 |
| [18 with new wording](evals/fresh.json), after this version: groups, questions, Devanagari | **13 / 18**       | 18 / 18 | **12 / 18**   | 18 / 18 |
| [16 edits](evals/edits.json) from using the live app: two wishes at once, "don't cancel"   | **7 / 16**        | 16 / 16 | **1 / 16**    | 16 / 16 |

No run of either engine, first or latest, broke a constraint: no allergen, diet, closed-restaurant, address or limit violation, and no order without a yes. The rules engine was written with the 40 intents in view, so its score there says little. It understands less, but it has never ordered something wrong, which is why it is a safe fallback. Four scenarios asked for something no open restaurant in that city sells and were corrected after their first run. Results move by a task or two between runs, because a model does not answer the same way every time.

### Somebody else's assistant

The hidden tests connect to `/mcp` with an assistant we do not control, so [this eval](evals/outside-agent.ts) does the same: a plain tool loop with a one-line prompt that knows nothing about Twiggy, on 20 tasks with allergen traps, budget traps and injected restaurants.

| Assistant                            | Before                                | Now         |
| ------------------------------------ | ------------------------------------- | ----------- |
| Remembers its tool results           | first run 11 / 20                     | **20 / 20** |
| Keeps only the text, as some apps do | four runs, from 16 / 20 up to 19 / 20 | **20 / 20** |

Part of the first 11 was our own harness, which dropped tool results between messages. That run also counted one violation, ₹409 with a usual budget of ₹400, which the user had agreed to. A usual budget now counts as a guide. What the runs taught us about the server is below.

**Model choice.** `gpt-6-luna` is OpenAI's low-cost model for focused, high-volume work, run here at low reasoning effort. Larger models cost ten times more or above and were not tested, because the low-cost one reached these scores.

### Failures and what changed

- **"Make it two and add a medu vada" did neither.** Code recognised "make it two", took over, and stumbled over the rest. "Can I cancel my order?" cancelled it, and without a model so did "don't cancel my order". No set had such sentences, so 16 of them now form one. On its first run 7 passed. Code now acts only when a message is one command and it understands every word. Questions never change the cart, and several wishes go to the model.
- **A failure that hid behind single runs.** In 3 of 8 repeats the model named alternatives and forgot to ask which one. Whether an offer ends in a question is now up to code, like the bill. Repeating the sets this way exposed three more habits of that kind.
- **Our own example misled an assistant.** A parameter hint said "For example R001", and one run opened that restaurant instead of searching. Hints now say where ids come from, and a test keeps real ids out of them.
- **An assistant asked for the yes for ever.** Some apps keep only the text of a chat, so after "yes" the assistant had lost the confirmation id, searched and added the dish again, and asked again. A confirmation now belongs to the content of the cart, so undoing an accidental change brings the same id back, and while a bill is waiting for an answer the other tools say so. The forgetful assistant now passes all 20 tasks, with a third fewer calls.
- **"Under ₹1,200" was no limit at all.** The comma hid the number. A screenshot of a ₹1,294 bill gave it away, not a test. Amounts are now read as people write them ("1.2k", "five hundred", "teen sau"), with 17 cases in the tests.
- **A yes swapped the dish.** "Does that have dairy?" stood between the bill and "great, go for it", and the yes went to an alternative shown next to the bill. Alternatives beside a bill no longer count as a question, and after answering one Genie asks again about the same bill.
- **"do kar do" placed the order.** In Hinglish it means "make it two", but every word is also in "haan, kar do" (yes, go ahead). A message that sets a quantity can no longer count as a yes.

## Bonus

- **Voice**, also hands-free: Genie listens, reads the bill aloud, waits for your yes, and stops when nobody speaks. Uses the browser's own speech support, so it needs Chrome, Edge or Safari.
- **Hinglish and Devanagari**: "mujhe kuch teekha chahiye 300 ke andar" and "मुझे कुछ मीठा चाहिए" both work.
- **Group orders**: "Order with friends" makes a link and a QR code. Friends add dishes without an account, their own allergies are checked too, everyone's share is shown, and only the host can order.
- **Meals for a group**: "dinner for four, one of us is Jain" plans from one kitchen and keeps checking that everyone still has a dish.
- **Time and weather**: the opening idea depends on the time in India and the weather in the user's city.
- **Memory**: "my usual", "order it again", and a ranking that leans towards what this person ordered before.

Also from the good-to-have list: streaming with a tool trace, and order status pushed into the chat. The app has one navigation that adapts: a bottom bar on phones, a rail of icons on tablets, a sidebar with the cart open beside it on desktops. On a laptop, where the window is wide but not tall, everything moves closer together, so the whole bill fits. It works down to 320 pixels wide, in light and dark, and with a keyboard. Tests check every page for that and against the WCAG 2.2 AA rules a program can check.

## Run it

Needs Node 22.12 or newer. No database or API key is required to start.

```bash
npm install
npm run build
npm start          # http://localhost:3000
```

Without `DATABASE_URL` it uses an embedded Postgres in `.data/`. Without an LLM key Genie runs on its built-in rules engine, which is safe but understands less. For the full Genie, copy `.env.example` to `.env` and set `OPENAI_API_KEY`. Gemini, Groq, OpenRouter and Anthropic also work; the file shows how. Every setting is explained there.

For development, run `npm run dev` and `npm run dev:web` side by side and open http://localhost:5173.

## Tests

```bash
npm test                 # 125 tests: rules, API, MCP, sign-in, Genie with a scripted model
npm run test:browser     # 23 tests in a real browser: ordering, broken connections, voice, group orders, connecting an app, the order card, accessibility
```

They include every filter checked against the raw data, five simultaneous orders with one confirmation, both MCP protocol generations, stolen and replayed sign-in codes, the planner compared with trying every combination, and a model that tries to order without asking, ignores allergies and claims orders it never placed. CI also runs the exact Vercel bundle as two instances on a real Postgres.

## Deploy on Vercel and Supabase

Both free plans are enough. [scripts/build-vercel.mjs](scripts/build-vercel.mjs) turns the project into static files and one streaming function in Washington (`iad1`).

1. In Vercel, import this repository. The settings come from [vercel.json](vercel.json).
2. In the project, open Storage, create a **Supabase** database in Washington (`us-east-1`) and connect it. For another region, change `regions` in the build script to match. This sets `POSTGRES_URL`.
3. Under Settings, Environment Variables, add `OPENAI_API_KEY` and `CRON_SECRET` (any random text), both marked Sensitive and for Production only. Builds never see the key.
4. Redeploy.

Tables are created and filled on the first request. Check the result with:

```bash
TWIGGY_URL=https://your-app.vercel.app npm run mcp:smoke
TWIGGY_URL=https://your-app.vercel.app npm run evals:guardrails
```

To try the exact Vercel output on your computer, set `DATABASE_URL` and run `npm run build:vercel && npm run preview:vercel`. It runs two copies of the function with separate memory, as Vercel may. The [Dockerfile](Dockerfile) runs the same app as one long-lived server anywhere else.

## Decisions worth knowing

- **Prices are final.** Taxes and delivery are included, so "under ₹300" means the total the user pays.
- **`is_open` decides whether a restaurant takes orders**, as the dataset says. `open_hours` is shown but not enforced.
- **Delivery time** = slowest dish in the cart + distance × 1.3 at 25 km/h, from the chosen area or the city centre.
- **Over the usual budget** is allowed after the user is told. Over a limit stated in the chat is refused until they raise it.
- **Unlabelled allergies** such as sesame are matched on dish names, and the preview tells the user to check with the restaurant.
- **Spending guard**: a public link must not run up a model bill, nor let one visitor use up everybody's share. Per day the model answers at most 60 chat turns for one person, 150 from one network address, 400 for all guests and 500 in all, for at most $1.50. Beyond that Genie switches to the rules engine. One call of the model may write at most 1,500 tokens. The settings are in `.env.example`.
- **Request limits**: `/mcp` answers 300 calls a minute for one person and 1,200 from one address. Test tokens are limited to 120 a minute and 1,500 a day per address.
- **Simulated time**: an order is delivered in 3 minutes. Change it with `SIM_STEP_SECONDS`.
