-- Fan payment intents (crypto lane demo; Stripe/Authorize.net hooks reuse the table).
-- status: awaiting_tx -> confirmed (demo verify) | granted (Odoo access granted)

CREATE TABLE payment_intents (
  id TEXT PRIMARY KEY,
  creator_name TEXT NOT NULL,
  course_title TEXT,
  fan_name TEXT NOT NULL,
  fan_email TEXT NOT NULL,
  denom TEXT NOT NULL DEFAULT 'ATOM',
  amount REAL NOT NULL DEFAULT 10,
  pay_address TEXT,
  memo TEXT,
  tx_hash TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting_tx',
  demo INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  confirmed_at TEXT,
  granted_at TEXT
);

CREATE INDEX idx_payment_intents_fan ON payment_intents(fan_email);
CREATE INDEX idx_payment_intents_status ON payment_intents(status);
