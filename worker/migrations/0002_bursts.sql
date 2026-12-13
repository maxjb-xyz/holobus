ALTER TABLE deliveries ADD COLUMN burst_id TEXT;
CREATE INDEX active_bursts ON deliveries(burst_id,status) WHERE burst_id IS NOT NULL;

-- Preserve still-pending pre-upgrade batches. Do not replay historical successes.
UPDATE deliveries SET burst_id=id WHERE status='pending';
UPDATE deliveries AS f SET burst_id=(
  SELECT p.id FROM deliveries p
  JOIN messages leader ON leader.id=p.message_id
  JOIN messages follower ON follower.id=f.message_id
  WHERE p.status='pending' AND p.recipient=f.recipient AND p.subscription IS f.subscription
    AND p.adapter=f.adapter AND leader.thread_id=follower.thread_id
    AND leader.created BETWEEN follower.created-1500 AND follower.created
    AND p.rowid<f.rowid
  ORDER BY p.rowid DESC LIMIT 1
) WHERE f.status='coalesced';
