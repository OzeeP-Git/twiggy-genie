/** Raise this when the schema changes. Servers skip the setup when the database already has this version. */
export const SCHEMA_VERSION = 6;

/**
 * One idempotent schema for hosted Postgres (15+) and the embedded PGlite used locally and in tests.
 * Changes only ever add things, so the version that is still running keeps working during a deploy.
 */
export const schema = `
create table if not exists users (
  id uuid primary key,
  email text unique,
  password_hash text,
  name text not null,
  kind text not null default 'member' check (kind in ('member', 'eval')),
  created_at timestamptz not null default now()
);
create table if not exists profiles (
  user_id uuid primary key references users(id) on delete cascade,
  diet text not null check (diet in ('veg', 'jain', 'eggetarian', 'nonveg')),
  allergens text[] not null default '{}',
  budget integer check (budget > 0),
  address_line text not null,
  city text not null,
  lat double precision not null,
  lng double precision not null,
  updated_at timestamptz not null default now()
);
-- session: Twiggy's own web app. mcp: a token the user created. oauth: issued to a connected assistant.
create table if not exists access_tokens (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  kind text not null check (kind in ('session', 'mcp', 'oauth')),
  label text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists access_tokens_user on access_tokens(user_id);

create table if not exists restaurants (
  id text primary key,
  name text not null,
  city text not null,
  cuisine text not null,
  description text not null,
  lat double precision not null,
  lng double precision not null,
  rating double precision not null,
  open_hours text not null,
  is_open boolean not null,
  price_band integer not null
);
create index if not exists restaurants_city on restaurants(city, is_open);
create table if not exists dishes (
  id text primary key,
  restaurant_id text not null references restaurants(id),
  name text not null,
  veg_type text not null check (veg_type in ('veg', 'egg', 'nonveg')),
  jain_friendly boolean not null,
  spice_level integer not null,
  allergens text[] not null,
  price integer not null check (price > 0),
  prep_minutes integer not null,
  rating double precision not null
);
create index if not exists dishes_restaurant on dishes(restaurant_id);

-- One cart per user. version changes on every edit, which is what invalidates old confirmation ids.
create table if not exists carts (
  user_id uuid primary key references users(id) on delete cascade,
  restaurant_id text references restaurants(id),
  version integer not null default 0,
  extra_allergens text[] not null default '{}',
  updated_at timestamptz not null default now()
);

create table if not exists group_orders (
  code text primary key,
  host_user_id uuid not null references users(id) on delete cascade,
  restaurant_id text not null references restaurants(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  closed_at timestamptz,
  order_id text
);
create unique index if not exists group_orders_one_open on group_orders(host_user_id) where closed_at is null;
create table if not exists group_guests (
  id uuid primary key,
  code text not null references group_orders(code) on delete cascade,
  name text not null,
  allergens text[] not null default '{}',
  token_hash text not null unique
);

create table if not exists cart_items (
  user_id uuid not null references carts(user_id) on delete cascade,
  dish_id text not null references dishes(id),
  guest_id uuid references group_guests(id) on delete cascade,
  quantity integer not null check (quantity > 0),
  added_at timestamptz not null default now(),
  unique nulls not distinct (user_id, dish_id, guest_id)
);

create table if not exists orders (
  id text primary key,
  user_id uuid not null references users(id) on delete cascade,
  restaurant_id text not null references restaurants(id),
  status text not null check (status in ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  total integer not null,
  eta_minutes integer not null,
  address_line text not null,
  city text not null,
  placed_at timestamptz not null default now(),
  next_status_at timestamptz
);
create index if not exists orders_user on orders(user_id, placed_at desc);
create index if not exists orders_due on orders(next_status_at) where next_status_at is not null;
create table if not exists order_items (
  order_id text not null references orders(id) on delete cascade,
  dish_id text not null references dishes(id),
  name text not null,
  price integer not null,
  quantity integer not null,
  added_by text
);
create index if not exists order_items_order on order_items(order_id);
create table if not exists order_events (
  order_id text not null references orders(id) on delete cascade,
  status text not null,
  at timestamptz not null,
  primary key (order_id, status)
);

create table if not exists confirmations (
  id text primary key,
  user_id uuid not null references users(id) on delete cascade,
  cart_version integer not null,
  total integer not null,
  over_budget boolean not null,
  second_id text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  order_id text unique references orders(id) on delete cascade
);
create index if not exists confirmations_user on confirmations(user_id);

create table if not exists conversations (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  state jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists conversations_user on conversations(user_id, created_at desc);
create table if not exists messages (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  parts jsonb not null default '[]',
  created_at timestamptz not null default now()
);
create index if not exists messages_conversation on messages(conversation_id, id);
-- Held while a turn runs, so two instances cannot answer the same conversation at once.
alter table conversations add column if not exists busy_until timestamptz;
create table if not exists llm_usage (
  day date primary key,
  turns integer not null
);
alter table llm_usage add column if not exists guest_turns integer not null default 0;
alter table llm_usage add column if not exists cost_usd double precision not null default 0;
alter table llm_usage add column if not exists input_tokens bigint not null default 0;
alter table llm_usage add column if not exists cached_tokens bigint not null default 0;
alter table llm_usage add column if not exists output_tokens bigint not null default 0;

-- How much a person wants to be involved when an assistant other than Genie orders for them.
alter table profiles add column if not exists approval text not null default 'chat' check (approval in ('chat', 'big', 'always'));
alter table profiles add column if not exists area text;
-- What the bill was for: a hash of the dishes, prices, address and food rules. Replaces cart_version for this purpose.
alter table confirmations add column if not exists cart_hash text;
alter table confirmations add column if not exists requested_by text;
alter table confirmations add column if not exists approval_requested_at timestamptz;
alter table confirmations add column if not exists approved_at timestamptz;
alter table confirmations add column if not exists declined_at timestamptz;
alter table orders add column if not exists placed_via text not null default 'Twiggy';
-- Who is eating, after a meal was planned for several people. Lets the preview check that everyone still has a dish.
alter table carts add column if not exists party jsonb;

-- Signing in from Claude, ChatGPT and other apps (OAuth 2.1). Deleting a grant disconnects the app.
create table if not exists oauth_clients (
  id text primary key,
  name text not null,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);
create table if not exists oauth_requests (
  id text primary key,
  client_id text not null,
  client_name text not null,
  redirect_uri text not null,
  state text,
  code_challenge text not null,
  scopes text[] not null,
  resource text not null,
  expires_at timestamptz not null
);
create table if not exists oauth_grants (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  client_id text not null,
  client_name text not null,
  redirect_host text not null,
  scopes text[] not null,
  resource text not null,
  created_at timestamptz not null default now()
);
create index if not exists oauth_grants_user on oauth_grants(user_id);
create table if not exists oauth_codes (
  code_hash text primary key,
  grant_id uuid not null references oauth_grants(id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  expires_at timestamptz not null,
  used_at timestamptz
);
create table if not exists oauth_refresh_tokens (
  token_hash text primary key,
  grant_id uuid not null references oauth_grants(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);
alter table access_tokens drop constraint if exists access_tokens_kind_check;
alter table access_tokens add constraint access_tokens_kind_check check (kind in ('session', 'mcp', 'oauth'));
alter table access_tokens add column if not exists grant_id uuid references oauth_grants(id) on delete cascade;
alter table access_tokens add column if not exists scopes text[] not null default '{read,order}';
alter table access_tokens add column if not exists last_used_at timestamptz;

-- What assistants did on someone's account, shown to that person.
create table if not exists assistant_activity (
  id bigint generated always as identity primary key,
  user_id uuid not null references users(id) on delete cascade,
  assistant text not null,
  tool text not null,
  ok boolean not null,
  detail text not null,
  at timestamptz not null default now()
);
create index if not exists assistant_activity_user on assistant_activity(user_id, id desc);

-- Bills and orders shown in chats before version 3 lack fields that the app draws now. Their messages keep the text.
update messages set parts = '[]'
 where (parts @> '[{"type": "preview"}]' and not parts @? '$[*].preview.checks')
    or (parts @> '[{"type": "order"}]' and not parts @? '$[*].order.placed_via');

-- Counted here and not in memory, so limits hold across server instances.
create table if not exists rate_limits (
  key text primary key,
  hits integer not null,
  resets_at timestamptz not null
);
`;

/**
 * Supabase serves every table in "public" through its web API. Row security without policies closes that door.
 * Our own connection owns the tables and is not affected.
 */
export const TABLES = [
  'users',
  'profiles',
  'access_tokens',
  'restaurants',
  'dishes',
  'carts',
  'cart_items',
  'group_orders',
  'group_guests',
  'orders',
  'order_items',
  'order_events',
  'confirmations',
  'conversations',
  'messages',
  'llm_usage',
  'oauth_clients',
  'oauth_requests',
  'oauth_grants',
  'oauth_codes',
  'oauth_refresh_tokens',
  'assistant_activity',
  'rate_limits',
  'schema_version',
];
