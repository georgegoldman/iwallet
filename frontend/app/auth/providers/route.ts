import { proxyAuthRequest } from '../../lib/authProxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  return proxyAuthRequest(req, '/auth/providers');
}
