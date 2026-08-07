INSERT INTO machine_credentials (id, machine_id, display_name, token_hash)
VALUES (
  '00000000-0000-4000-8000-000000000001',
  'development-machine',
  '本机 Hermes',
  '10d6206582d5327ab983778c97666706a3544afc6ef9c7d48929221222febda0'
)
ON CONFLICT (machine_id) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  token_hash = EXCLUDED.token_hash,
  enabled = true;
