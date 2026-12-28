import { createDatabase } from '@limitgate/database';
export function testDatabase() {
  const value=process.env.LIMITGATE_TEST_DATABASE_URL;
  if(!value)throw new Error('Set LIMITGATE_TEST_DATABASE_URL for isolated test database');
  const url=new URL(value);
  if(!['127.0.0.1','localhost'].includes(url.hostname)||!['55432','55433'].includes(url.port)||url.pathname!=='/limitgate_m3_test')throw new Error('Tests require dedicated local limitgate_m3_test DB on port 55432 or isolated 55433');
  return createDatabase(value);
}
