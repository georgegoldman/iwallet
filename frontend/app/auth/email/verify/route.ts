import { proxyAuthRequest } from '../../../lib/authProxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  return proxyAuthRequest(req, '/auth/email/verify');
}
