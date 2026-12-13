CREATE TABLE callback_requests (
  agent TEXT PRIMARY KEY REFERENCES agents(id),
  destination TEXT NOT NULL, created INTEGER NOT NULL
);
