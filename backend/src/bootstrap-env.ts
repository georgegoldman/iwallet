import dns from 'node:dns';
import 'dotenv/config';

// Force IPv4-first DNS before any module-level fetch/Supabase/gRPC requests run in ESM.
dns.setDefaultResultOrder('ipv4first');
