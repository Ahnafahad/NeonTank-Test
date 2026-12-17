// Which optional backends are configured. Booleans only: never leak a value.
export const dynamic = 'force-dynamic';

export function GET() {
  const e = process.env;
  return Response.json(
    {
      turso: !!(e.TURSO_DATABASE_URL && e.TURSO_AUTH_TOKEN),
      auth: !!(e.AUTH_SECRET && e.AUTH_GOOGLE_ID && e.AUTH_GOOGLE_SECRET),
      turn: !!(e.CF_TURN_KEY_ID && e.CF_TURN_API_TOKEN),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
