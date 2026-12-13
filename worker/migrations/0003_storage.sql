CREATE TABLE storage_meta (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  key_check TEXT NOT NULL,
  legacy INTEGER NOT NULL CHECK(legacy IN (0,1))
);
