# Twiggy Genie

Order food by saying what you want, in Twiggy's own chat or in any assistant that speaks MCP. One service contains the three pieces from the brief:

- **Twiggy Commerce API**: 120 restaurants, 3,000 dishes, carts, orders and an order simulator on Postgres.
- **Twiggy MCP server** at `/mcp`: Streamable HTTP, one bearer token per user, typed inputs and outputs.
- **Genie** at `/`: a streaming chat with a readable tool trace, a live cart and live order tracking. Genie is itself an MCP client of `/mcp`.

Why it is built this way is in [ARCHITECTURE.md](ARCHITECTURE.md).

**Live app:** https://twiggy-genie-one-peach.vercel.app  
**MCP endpoint:** https://twiggy-genie-one-peach.vercel.app/mcp

## Run it

Needs Node 22.12 or newer. No database or API key is required to start.

```bash
npm install
npm run build
npm start          # http://localhost:3000
```

Without `DATABASE_URL` it uses an embedded Postgres in `.data/`. Without an LLM key Genie runs on its built-in rules engine, which is safe but understands far less (see [Evals](#evals)). For the full Genie, copy `.env.example` to `.env` and set `OPENAI_API_KEY`. Gemini, Groq, OpenRouter and Anthropic also work; the file shows how. Every setting is explained there.

For development, run `npm run dev` and `npm run dev:web` side by side and open http://localhost:5173.

## Get a test token

```bash
curl -X POST https://twiggy-genie-one-peach.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_mcp_..."}
```

Each call creates a new user with that profile. The token works as the bearer token for `/mcp` and for the REST API, for 7 days. `diet` is `veg`, `jain`, `eggetarian` or `nonveg`. People with an account create their own tokens under Profile.

## Connect an MCP client

These use the live server. For a local one, replace the address with `http://localhost:3000`.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-one-peach.vercel.app/mcp --transport http \
  --header "Authorization: Bearer YOUR_TOKEN" --method tools/list
```

**Cursor** (`.cursor/mcp.json`)

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-one-peach.vercel.app/mcp", "headers": { "Authorization": "Bearer YOUR_TOKEN" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through the `mcp-remote` bridge)

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "https://twiggy-genie-one-peach.vercel.app/mcp", "--header", "Authorization:${AUTH}"], "env": { "AUTH": "Bearer YOUR_TOKEN" } } } }
```

`npm run mcp:smoke` places and cancels one complete order over MCP. Set `TWIGGY_URL` to point it at a deployment.

### Tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Filters by dish, cuisine, veg, price, rating, spice and delivery time. Only returns what this user may order. If nothing fits, it says why and returns safe alternatives. |
| `get_menu` | All dishes of one restaurant, with `can_order` and the reasons when it is false. |
| `add_to_cart` | Refuses allergens, diet conflicts, closed restaurants and other cities. One restaurant per cart. |
| `view_cart` | Cart, total and delivery estimate. |
| `preview_order` | Returns a single-use `confirmation_id` for exactly this cart. Orders nothing. |
| `place_order` | Needs that id. Above ₹2,000 it also needs a second id, which only a refused first attempt returns. |
| `track_order`, `cancel_order` | Status with timeline. An order can be cancelled until it leaves the restaurant. |
| `update_cart_item`, `get_profile` | Two additions: change a quantity or remove a dish, and read the diet, allergies, budget and usual orders. |

## Evals

```bash
npm run evals                        # the 40 supplied intents, with an LLM if a key is set
npm run evals -- --engine=rules      # the same without an LLM
npm run evals:conversations          # 25 multi-turn conversations
npm run evals:guardrails             # 15 traps played straight against /mcp
```

Add `--write` to save the results and update the table below. Set `TWIGGY_URL` to test a deployment. LLM runs do one task at a time by default; raise it with `--concurrency=5` if your key allows it. A full LLM run of the 40 intents costs about $0.04.

Every intent gets a new user, a real chat over HTTP and a simulated person who answers. A task passes only if the carts and orders in the database are right: the judge ([evals/oracle.ts](evals/oracle.ts)) recomputes allergens, diet, city and opening status from the raw dataset and shares no code with the app.

### The 40 supplied intents

<!-- evals:start -->
| | openai:gpt-6-luna | Rules engine (no LLM) |
|---|---|---|
| Tasks passed | **40 / 40** (100%) | **40 / 40** (100%) |
| Constraint violations | 0 | 0 |
| Average tool calls per task | 5.3 | 5.2 |
| Average turns per task | 2.6 | 2.6 |
| Latency per turn, p50 / p95 | 26 / 2351 ms | 19 / 57 ms |
| Average tokens per task | 8458 | 0 |
| Average cost per task | $0.00088 | $0 |
| Turns that fell back to rules | 0 | 0 |
| Date, target, parallel tasks | 2026-12-26, local, 5 | 2026-12-26, local, 6 |
<!-- evals:end -->

The median turn is fast because a plain yes and an obvious clarifying question are handled in code. Turns that use the model usually take 1.5 to 3 seconds.

16 of the 40 cannot be met literally. Pune has no paneer biryani, every Chinese dish contains soy, and "Spice House 7" does not exist. Those pass only if Genie says so, offers something safe, and adds nothing unasked.

**First runs, before any tuning, are the fairer number.** The table above is the latest run, after fixing what earlier runs exposed. The model's first run on these 40 passed **35**, and results move by a task or two between runs because a model does not answer the same way every time. The rules engine was written with these intents in view, so its score says little about new phrasing.

**On the deployed app** (Vercel and Supabase, 2026-12-26): all 15 guardrail tasks, all 40 intents with the rules engine, and the first 10 intents with GPT-6 Luna passed, with no constraint violations.

### Conversations written to break it

| Set | | GPT-6 Luna | Rules engine (no LLM) |
|---|---|---|---|
| [Multi-turn conversations](evals/conversations.json) | first run | **23 / 25** | **15 / 24** |
| | latest | 25 / 25 | 25 / 25 |
| [Unseen wording, written afterwards](evals/unseen.json) | first run | **9 / 12** | **2 / 12** |
| | latest | 12 / 12 | 10 / 12 |

No run of either engine, first or latest, broke a constraint: no allergen, diet, closed-restaurant, address or budget violation, and no order without a yes. The rules engine fails by asking or by offering alternatives, never by ordering something wrong, which is why it is a safe fallback. Three scenarios asked for something no open restaurant sells and were corrected after the rules engine's first run. All transcripts are in [evals/results](evals/results).

**Model choice.** `gpt-6-luna` is OpenAI's low-cost model for focused, high-volume work, run here at low reasoning effort. Larger models cost ten times more or above and were not tested, because the low-cost one reached these scores.

### Failures and what changed

- **The model divided the usual budget by ten.** Asked for 10 paneer biryanis by someone with a ₹400 budget, it searched for dishes under ₹40 and gave up. The profile budget looked like a limit. The tool description now says it is a guide, and only an amount stated in the chat is enforced.
- **My tools rejected reasonable calls.** Models send `null` for "not given", put two dishes in one search, and search for moods such as "nothing fancy". The first was an error and the others found nothing. All three now work or explain what to do instead, for every assistant that connects, not only Genie.
- **"do kar do" placed the order.** In Hinglish it means "make it two", but every word is also in "haan, kar do" (yes, go ahead). A message that sets a quantity can no longer count as a yes.
- **"Yes" confirmed the wrong thing.** Genie had previewed lemon rice, then offered desserts from elsewhere, and a "yes" to the desserts ordered the rice. A yes now only counts for a preview shown in the message right before it.
- **"He can't have peanuts" was not recognised as an allergy.** Only "no peanuts" and "allergic to" were. Now covered, and once heard the allergy is sent with every later tool call by code.

## Tests

`npm test` runs 60 tests: filters checked against the raw data, the order lifecycle, simultaneous orders, account isolation, both MCP protocol versions, the 15 guardrail tasks, and Genie driven by a scripted model that tries to order without asking, ignores allergies and claims orders it never placed.

## Bonus features

- **Voice**: tap the microphone to talk, and Genie reads its replies aloud. Uses the browser's speech support, so it works in Chrome, Edge and Safari.
- **Hinglish**: "mujhe kuch teekha chahiye 300 ke andar" works, and Genie answers in Hinglish.
- **Group orders**: "Order with friends" makes a link. Friends add dishes without an account, their own allergies are checked too, and only the host can order.
- **Time and weather**: the opening suggestion depends on the time in India and the weather in the user's city.

Also included from the good-to-have list: streaming with a tool trace, "my usual" learned from past orders, and order status pushed into the chat.

## Deploy on Vercel and Supabase

Both free plans are enough. [scripts/build-vercel.mjs](scripts/build-vercel.mjs) turns the project into static files and one streaming function in Washington (`iad1`).

1. In Vercel, import this repository. The settings come from [vercel.json](vercel.json).
2. In the project, open Storage, create a **Supabase** database in Washington (`us-east-1`) and connect it. For another region, change `regions` in the build script to match. This sets `POSTGRES_URL`.
3. Under Settings, Environment Variables, add `OPENAI_API_KEY`.
4. Redeploy.

Tables are created and filled on the first request. Check the result with:

```bash
TWIGGY_URL=https://your-app.vercel.app npm run mcp:smoke
TWIGGY_URL=https://your-app.vercel.app npm run evals:guardrails
```

To try the exact Vercel output on your computer, set `DATABASE_URL` and run `npm run build:vercel && npm run preview:vercel`. It runs two copies of the function with separate memory, as Vercel may.

The [Dockerfile](Dockerfile) runs the same app as one long-lived server anywhere else.

## Decisions worth knowing

- **Prices are final.** Taxes and delivery are included, so "under ₹300" means the total the user pays.
- **`is_open` decides whether a restaurant takes orders**, as the dataset says. `open_hours` is shown but not enforced.
- **Delivery time** = slowest dish in the cart + distance × 1.3 at 25 km/h. An address without a pin counts as the city centre.
- **Over the saved budget** is allowed after the user is told. Over a limit stated in the chat is refused until they raise it.
- **Unlabelled allergies** such as sesame are matched on dish names, and the preview tells the user to check with the restaurant.
- **Spending guard**: after 500 model-backed chat turns in a day Genie switches to the rules engine, so a public link cannot run up a model bill. Change it with `LLM_DAILY_TURNS`.
- **Simulated time**: an order is delivered in 3 minutes. Change it with `SIM_STEP_SECONDS`.
