// Test-only env, set BEFORE any module reads CREDS_KEY/CREDS_IV at import
// time (packages/data-schemas crypto reads them at module load). These are
// throwaway test values, never real credentials.
process.env.CREDS_KEY =
  process.env.CREDS_KEY || 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2';
process.env.CREDS_IV = process.env.CREDS_IV || 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
