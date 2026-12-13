-- The platform helps the owner configure an agent. Wake and auth are independent.
ALTER TABLE agents ADD COLUMN platform TEXT NOT NULL DEFAULT 'mcp';
UPDATE agents SET platform=wake WHERE wake IN ('hermes','openclaw','grok');
