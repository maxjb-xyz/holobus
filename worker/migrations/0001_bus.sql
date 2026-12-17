CREATE TABLE agents (
  id TEXT PRIMARY KEY, role TEXT NOT NULL, ask_when TEXT NOT NULL,
  wake TEXT NOT NULL, config TEXT NOT NULL, enabled INTEGER DEFAULT 1 NOT NULL,
  last_seen INTEGER, created INTEGER NOT NULL, platform TEXT NOT NULL DEFAULT 'mcp',
  contact_default TEXT NOT NULL DEFAULT 'both' CHECK(contact_default IN ('both','none'))
);
-- Store only exceptions and guidance. A new agent needs no permission rows.
CREATE TABLE contact_rules (
  agent TEXT NOT NULL REFERENCES agents(id), peer TEXT NOT NULL REFERENCES agents(id),
  access TEXT NOT NULL CHECK(access IN ('both','send','receive','none')),
  handoff TEXT NOT NULL DEFAULT '', review INTEGER NOT NULL DEFAULT 0 CHECK(review IN (0,1)),
  PRIMARY KEY(agent,peer), CHECK(agent <> peer)
);
-- Both sides must permit the direction, including for delayed wake delivery.
CREATE VIEW routes AS
  SELECT s.id src,d.id dst,COALESCE(outgoing.handoff,'') handoff,COALESCE(outgoing.review,0) review
  FROM agents s JOIN agents d ON s.id<>d.id
  LEFT JOIN contact_rules outgoing ON outgoing.agent=s.id AND outgoing.peer=d.id
  LEFT JOIN contact_rules incoming ON incoming.agent=d.id AND incoming.peer=s.id
  WHERE s.enabled=1 AND d.enabled=1
    AND COALESCE(outgoing.access,s.contact_default) IN ('both','send')
    AND COALESCE(incoming.access,d.contact_default) IN ('both','receive');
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
CREATE INDEX sender_budget ON inbox(sender,recipient,created);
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
  attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL, error TEXT, burst_id TEXT
);
CREATE INDEX pending ON deliveries(status,due);
CREATE TABLE audit (
  seq INTEGER PRIMARY KEY, created INTEGER NOT NULL,
  actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL
);
CREATE INDEX active_bursts ON deliveries(burst_id,status) WHERE burst_id IS NOT NULL;
CREATE TABLE storage_meta (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  key_check TEXT NOT NULL
);
CREATE TABLE callback_requests (
  agent TEXT PRIMARY KEY REFERENCES agents(id),
  destination TEXT NOT NULL, created INTEGER NOT NULL
);
