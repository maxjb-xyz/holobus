CREATE TABLE agents (
  id TEXT PRIMARY KEY, role TEXT NOT NULL, ask_when TEXT NOT NULL,
  wake TEXT NOT NULL, config TEXT NOT NULL, enabled INTEGER DEFAULT 1 NOT NULL,
  last_seen INTEGER, created INTEGER NOT NULL
);
CREATE TABLE routes (
  src TEXT REFERENCES agents(id), dst TEXT REFERENCES agents(id),
  handoff TEXT NOT NULL DEFAULT '', review INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(src,dst), CHECK(src <> dst)
);
CREATE TABLE credentials (
  hash TEXT PRIMARY KEY, agent TEXT NOT NULL REFERENCES agents(id),
  kind TEXT NOT NULL, scopes TEXT NOT NULL, expires INTEGER,
  client TEXT, redirect TEXT, challenge TEXT, family TEXT, used INTEGER DEFAULT 0,
  audience TEXT
);
CREATE INDEX credentials_agent ON credentials(agent);
CREATE TABLE clients (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, redirects TEXT NOT NULL, secret_hash TEXT
);
CREATE TABLE threads (
  id TEXT PRIMARY KEY, name TEXT UNIQUE, members TEXT NOT NULL, hops INTEGER NOT NULL,
  turns INTEGER NOT NULL, expires_at INTEGER NOT NULL, needs_human INTEGER NOT NULL,
  reason TEXT, updated INTEGER NOT NULL
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id),
  sender TEXT NOT NULL REFERENCES agents(id), body TEXT NOT NULL, created INTEGER NOT NULL,
  in_reply_to TEXT REFERENCES messages(id), hops INTEGER NOT NULL
);
CREATE INDEX timeline ON messages(thread_id,created);
CREATE TABLE inbox (
  message_id TEXT REFERENCES messages(id), recipient TEXT REFERENCES agents(id),
  sender TEXT NOT NULL, created INTEGER NOT NULL, outcome TEXT, handled INTEGER,
  PRIMARY KEY(message_id,recipient)
);
CREATE INDEX unread ON inbox(recipient,outcome,created);
CREATE INDEX pair ON inbox(sender,recipient,created);
CREATE TABLE requests (
  actor TEXT, key TEXT, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
  created INTEGER NOT NULL, PRIMARY KEY(actor,key)
);
CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY, agent TEXT NOT NULL REFERENCES agents(id),
  url TEXT NOT NULL, secret TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX leases ON subscriptions(agent,expires);
CREATE TABLE deliveries (
  id TEXT PRIMARY KEY, message_id TEXT REFERENCES messages(id), recipient TEXT NOT NULL,
  subscription TEXT, adapter TEXT NOT NULL, status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL, error TEXT
);
CREATE INDEX pending ON deliveries(status,due);
CREATE TABLE audit (
  seq INTEGER PRIMARY KEY, created INTEGER NOT NULL,
  actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL
);
