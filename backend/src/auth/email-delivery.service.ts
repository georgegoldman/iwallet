import {
  NODE_ENV,
  getAuthEmailFrom,
  getBrevoApiKey,
  getEmailDevReturnCode,
  getPublicAppUrl,
  getResendApiKey,
} from '../utils/constants.js';

export interface EmailOtpDeliveryResult {
  deliveryMode: 'resend' | 'brevo' | 'dev_console';
  devCode?: string;
}

export interface AccountWelcomeEmailResult {
  deliveryMode: 'resend' | 'brevo' | 'dev_console' | 'skipped_unconfigured';
}

export function isTransactionalEmailConfigured(): boolean {
  return Boolean(getResendApiKey() || getBrevoApiKey());
}

function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function deliverTransactionalEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
  fetchFn?: typeof fetch;
  allowSkipUnconfiguredInProd?: boolean;
  devLogLine: string;
}): Promise<'resend' | 'brevo' | 'dev_console' | 'skipped_unconfigured'> {
  const fetchImpl = params.fetchFn ?? fetch;
  const from = getAuthEmailFrom();

  const resendKey = getResendApiKey();
  if (resendKey) {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: params.subject,
        text: params.text,
        html: params.html,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      if (
        res.status === 403 &&
        /not verified|only send testing emails|verify a domain/i.test(detail)
      ) {
        throw new Error(
          `EMAIL_SENDER_UNVERIFIED: Resend rejected sender "${from}". Verify your domain in Resend (or use EMAIL_FROM="iWallet <onboarding@resend.dev>" while testing to your Resend account email).`
        );
      }
      throw new Error(`Resend email delivery failed (${res.status}): ${detail.slice(0, 200)}`);
    }
    return 'resend';
  }

  const brevoKey = getBrevoApiKey();
  if (brevoKey) {
    const match = from.match(/^(.*?)<([^>]+)>$/);
    const sender = match
      ? { name: match[1]!.trim() || 'iWallet', email: match[2]!.trim() }
      : { name: 'iWallet', email: from.trim() };
    const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': brevoKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender,
        to: [{ email: params.to }],
        subject: params.subject,
        textContent: params.text,
        htmlContent: params.html,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Brevo email delivery failed (${res.status}): ${detail.slice(0, 200)}`);
    }
    return 'brevo';
  }

  if (NODE_ENV !== 'production') {
    console.info(params.devLogLine);
    return 'dev_console';
  }

  if (params.allowSkipUnconfiguredInProd) {
    console.warn(
      `[WelcomeEmail] Skipping welcome email to ${params.to}: configure RESEND_API_KEY or BREVO_API_KEY in production.`
    );
    return 'skipped_unconfigured';
  }

  throw new Error(
    'EMAIL_PROVIDER_NOT_CONFIGURED: Configure RESEND_API_KEY or BREVO_API_KEY to send sign-in codes in production.'
  );
}

/**
 * Delivers a 6-digit one-time verification code to any personal email address.
 * Supports Resend (`RESEND_API_KEY`) and Brevo (`BREVO_API_KEY`) with zero extra npm deps,
 * and falls back cleanly to local server console logging in non-production dev mode.
 */
export async function sendAuthOtpEmail(params: {
  to: string;
  code: string;
  expiresMinutes: number;
  purpose?: 'signup' | 'login';
  provider?: 'google' | 'email';
  fetchFn?: typeof fetch;
}): Promise<EmailOtpDeliveryResult> {
  const safeCode = escapeHtml(params.code);
  const isSignup = params.purpose === 'signup';
  const subject = isSignup
    ? `${params.code} — confirm your email for iWallet`
    : `${params.code} is your iWallet verification code`;
  const heading = isSignup ? 'Confirm your email' : 'Your verification code';
  const bodyCopy = isSignup
    ? params.provider === 'google'
      ? 'Enter this 6-digit confirmation code to verify your Google email and finish creating your iWallet account.'
      : 'Enter this 6-digit confirmation code to verify your email and finish creating your iWallet account.'
    : 'Enter this 6-digit code to sign in to your iWallet account. It works with any personal email and hardware Passkey.';
  const text = [
    isSignup
      ? `Your iWallet email confirmation code is: ${params.code}`
      : `Your iWallet sign-in code is: ${params.code}`,
    '',
    bodyCopy,
    `This code expires in ${params.expiresMinutes} minutes.`,
    'If you did not request this code, you can safely ignore this email.',
  ].join('\n');
  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:460px;margin:0 auto;padding:32px 24px;background:#f5f5f7;color:#1d1d1f;">
      <div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:18px;padding:28px 24px;">
        <div style="font-size:12px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#d42b00;margin-bottom:10px;">iWallet</div>
        <h1 style="margin:0 0 10px;font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#1d1d1f;">${escapeHtml(heading)}</h1>
        <p style="margin:0 0 20px;font-size:14px;line-height:1.55;color:#4b5563;">${escapeHtml(bodyCopy)}</p>
        <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.24em;padding:16px 20px;border-radius:12px;background:#f9fafb;border:1px solid #e5e7eb;color:#111827;text-align:center;margin-bottom:20px;">${safeCode}</div>
        <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">Expires in ${params.expiresMinutes} minutes. If you didn&apos;t request this code, you can safely ignore this email.</p>
      </div>
    </div>
  `.trim();

  const deliveryMode = await deliverTransactionalEmail({
    to: params.to,
    subject,
    text,
    html,
    fetchFn: params.fetchFn,
    devLogLine: `[AuthEmail] Local dev OTP code for ${params.to}: ${params.code} (expires in ${params.expiresMinutes}m)`,
  });

  if (deliveryMode === 'dev_console') {
    return {
      deliveryMode: 'dev_console',
      ...(getEmailDevReturnCode() ? { devCode: params.code } : {}),
    };
  }
  return { deliveryMode: deliveryMode === 'brevo' ? 'brevo' : 'resend' };
}

/**
 * Sends a clean welcome email once a user finishes creating their iWallet account.
 */
export async function sendAccountWelcomeEmail(params: {
  to: string;
  displayName?: string | null;
  handle?: string | null;
  suinsName?: string | null;
  authMethod?: string | null;
  appUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<AccountWelcomeEmailResult> {
  const cleanEmail = String(params.to || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { deliveryMode: 'skipped_unconfigured' };
  }

  const rawHandle = String(params.handle || params.suinsName || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/\.iwallet\.sui$/i, '')
    .replace(/\.sui$/i, '');
  const cleanHandle = rawHandle.toLowerCase().replace(/\s+/g, '');
  const cleanSuins = String(params.suinsName || (cleanHandle ? `${cleanHandle}.iwallet.sui` : '')).trim();
  const rawName = String(params.displayName || '').trim();
  const greetingName = rawName || (cleanHandle ? `@${cleanHandle}` : cleanEmail.split('@')[0] || 'there');

  const appUrl = (params.appUrl || getPublicAppUrl()).replace(/\/+$/, '');
  const chatUrl = `${appUrl}/chat`;
  const payUrl = cleanHandle ? `${appUrl}/pay/@${encodeURIComponent(cleanHandle)}` : '';
  const payDisplayUrl = payUrl.replace(/^https?:\/\//i, '');
  const signInLabel =
    params.authMethod === 'email'
      ? 'Personal Email + Hardware Passkey'
      : 'Google + Hardware Passkey';

  const subject = cleanHandle
    ? `Welcome to iWallet, @${cleanHandle} — your vault is live`
    : 'Welcome to iWallet — your account is ready';

  const introCopy = cleanHandle
    ? 'Your non-custodial Sui & Stellar smart vault is now active — protected by your hardware Passkey and zero-knowledge proofs (no 12-word seed phrase or raw private key to memorize or lose).'
    : 'Welcome aboard! Your email has been confirmed and your iWallet account is ready. Complete your quick hardware Passkey setup in the app to activate your non-custodial Sui & Stellar smart vault — with no 12-word seed phrase to store or lose.';

  const textLines = [
    `Welcome to iWallet, ${greetingName}!`,
    '',
    introCopy,
    '',
    ...(cleanHandle ? [`Your Handle: @${cleanHandle} (${cleanSuins})`] : []),
    ...(payUrl ? [`Your Personal Pay Link: ${payUrl}`] : []),
    `Sign-In Method: ${signInLabel}`,
    '',
    'What you can do right away:',
    '1. Receive money anywhere — Share your @handle or Pay Link to receive Naira bank transfers, Sui, Stellar, or cross-chain crypto with automatic zero-gas staging.',
    '2. Talk or type to transact — Ask your AI assistant to send crypto, swap tokens, or cash out directly to any Nigerian bank account (always gated by your Passkey).',
    '3. Track every receipt — View deposits, transfers, and bank payouts anytime in Transaction History with downloadable PDF receipts.',
    '',
    `Open iWallet: ${chatUrl}`,
    '',
    'Security note: iWallet will never ask you for a seed phrase or private key.',
  ];
  const text = textLines.join('\n');

  const safeGreeting = escapeHtml(greetingName);
  const safeHandle = escapeHtml(cleanHandle);
  const safeSuins = escapeHtml(cleanSuins);
  const safePayUrl = escapeHtml(payUrl);
  const safePayDisplayUrl = escapeHtml(payDisplayUrl);
  const safeChatUrl = escapeHtml(chatUrl);
  const safeSignInLabel = escapeHtml(signInLabel);

  const summaryRows = [
    cleanHandle
      ? `
        <tr>
          <td style="padding:8px 0;font-size:12px;color:#6b7280;border-bottom:1px solid #f0f1f4;">Your Handle</td>
          <td style="padding:8px 0;font-size:13px;font-weight:600;color:#111827;text-align:right;border-bottom:1px solid #f0f1f4;">@${safeHandle}${safeSuins ? ` <span style="color:#6b7280;font-weight:400;">(${safeSuins})</span>` : ''}</td>
        </tr>`
      : '',
    payUrl
      ? `
        <tr>
          <td style="padding:8px 0;font-size:12px;color:#6b7280;border-bottom:1px solid #f0f1f4;">Personal Pay Link</td>
          <td style="padding:8px 0;font-size:13px;font-weight:600;text-align:right;border-bottom:1px solid #f0f1f4;"><a href="${safePayUrl}" style="color:#111827;text-decoration:underline;">${safePayDisplayUrl}</a></td>
        </tr>`
      : '',
    `
      <tr>
        <td style="padding:8px 0;font-size:12px;color:#6b7280;border-bottom:1px solid #f0f1f4;">Sign-In &amp; Custody</td>
        <td style="padding:8px 0;font-size:13px;font-weight:600;color:#111827;text-align:right;border-bottom:1px solid #f0f1f4;">${safeSignInLabel}</td>
      </tr>
      <tr>
        <td style="padding:8px 0 0;font-size:12px;color:#6b7280;">Security Model</td>
        <td style="padding:8px 0 0;font-size:13px;font-weight:600;color:#059669;text-align:right;">Passkey + ZK Gated (No Seed Phrase)</td>
      </tr>`,
  ].join('');

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:0 auto;padding:32px 20px;background:#f5f5f7;color:#1d1d1f;">
      <div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:18px;padding:28px 24px;">
        <div style="font-size:12px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#d42b00;margin-bottom:10px;">iWallet</div>
        <h1 style="margin:0 0 10px;font-size:22px;font-weight:700;letter-spacing:-0.025em;color:#111827;">Welcome to iWallet, ${safeGreeting}</h1>
        <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#4b5563;">${escapeHtml(introCopy)}</p>

        <div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:14px;padding:14px 16px;margin-bottom:22px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
            ${summaryRows}
          </table>
        </div>

        <div style="margin:0 0 22px;">
          <div style="font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#6b7280;margin-bottom:10px;">Get started in seconds</div>
          <p style="margin:0 0 8px;font-size:13.5px;line-height:1.55;color:#374151;"><strong style="color:#111827;">1. Get paid globally</strong> — Share your handle or Pay Link to receive &#8358; Naira bank transfers, Sui, Stellar, or cross-chain crypto (automatically staged to your spendable balance at zero gas).</p>
          <p style="margin:0 0 8px;font-size:13.5px;line-height:1.55;color:#374151;"><strong style="color:#111827;">2. Chat or speak to transact</strong> — Send crypto, swap tokens, or cash out to any Nigerian bank in natural language; outgoing cash-outs are always authorized by your Passkey.</p>
          <p style="margin:0;font-size:13.5px;line-height:1.55;color:#374151;"><strong style="color:#111827;">3. Clean receipts anytime</strong> — Review every deposit, transfer, and bank payout in Transaction History with downloadable PDF receipts.</p>
        </div>

        <div style="text-align:center;margin:24px 0 20px;">
          <a href="${safeChatUrl}" style="display:inline-block;background:#18181b;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;padding:12px 26px;border-radius:999px;">Open iWallet</a>
        </div>

        <p style="margin:0;font-size:12px;line-height:1.55;color:#6b7280;border-top:1px solid #f0f1f4;padding-top:14px;">Security reminder: iWallet will never ask for a seed phrase or raw private key. If you didn&apos;t create this account, please contact support at <a href="${safeChatUrl}" style="color:#4b5563;">iwallet.finance</a>.</p>
      </div>
    </div>
  `.trim();

  const deliveryMode = await deliverTransactionalEmail({
    to: cleanEmail,
    subject,
    text,
    html,
    fetchFn: params.fetchFn,
    allowSkipUnconfiguredInProd: true,
    devLogLine: `[WelcomeEmail] Local dev welcome email for ${cleanEmail} (${cleanHandle ? `@${cleanHandle}` : 'new vault'})`,
  });

  return { deliveryMode };
}

const welcomeEmailInFlightOrSent = new Set<string>();

/**
 * Idempotent, non-throwing helper called right after new account onboarding completes.
 * Guarantees each newly created account receives at most one welcome email and never
 * blocks or fails onboarding if the email provider is temporarily unreachable.
 */
export async function dispatchNewAccountWelcomeEmail(params: {
  to: string;
  displayName?: string | null;
  handle?: string | null;
  suinsName?: string | null;
  authMethod?: string | null;
  alreadySentAt?: string | null;
  sendFn?: typeof sendAccountWelcomeEmail;
  markSent?: (sentAtIso: string) => Promise<void> | void;
}): Promise<{ sent: boolean; deliveryMode?: AccountWelcomeEmailResult['deliveryMode'] }> {
  const cleanEmail = String(params.to || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) return { sent: false };
  if (params.alreadySentAt) return { sent: false };
  if (welcomeEmailInFlightOrSent.has(cleanEmail)) return { sent: false };

  welcomeEmailInFlightOrSent.add(cleanEmail);
  try {
    const sendFn = params.sendFn ?? sendAccountWelcomeEmail;
    const res = await sendFn({
      to: cleanEmail,
      displayName: params.displayName,
      handle: params.handle,
      suinsName: params.suinsName,
      authMethod: params.authMethod,
    });
    if (res.deliveryMode === 'skipped_unconfigured') {
      welcomeEmailInFlightOrSent.delete(cleanEmail);
      return { sent: false, deliveryMode: res.deliveryMode };
    }
    const sentAtIso = new Date().toISOString();
    if (params.markSent) {
      await Promise.resolve(params.markSent(sentAtIso)).catch(() => {});
    }
    return { sent: true, deliveryMode: res.deliveryMode };
  } catch (err: any) {
    welcomeEmailInFlightOrSent.delete(cleanEmail);
    console.warn(
      `[WelcomeEmail] Non-fatal failure sending welcome email to ${cleanEmail}:`,
      err?.message || String(err)
    );
    return { sent: false };
  }
}

/** Test-only helper to clear the in-memory welcome dedupe set. */
export function _resetWelcomeEmailDedupeForTest(): void {
  welcomeEmailInFlightOrSent.clear();
}

export async function sendObligationReminderEmail(params: {
  to: string;
  headline: string;
  summary: string;
  items: Array<{ title: string; amountLabel: string; detail?: string }>;
  ctaLabel?: string;
  fetchFn?: typeof fetch;
}): Promise<AccountWelcomeEmailResult> {
  const cleanEmail = String(params.to || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return { deliveryMode: 'skipped_unconfigured' };
  }
  const appUrl = getPublicAppUrl();
  const safeHeadline = escapeHtml(params.headline);
  const safeSummary = escapeHtml(params.summary);
  const rowsHtml = params.items
    .slice(0, 8)
    .map(
      (it) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f0f0f2;">
          <div style="font-size:14px;font-weight:600;color:#1d1d1f;">${escapeHtml(it.title)}</div>
          ${it.detail ? `<div style="font-size:12px;color:#6e6e73;margin-top:2px;">${escapeHtml(it.detail)}</div>` : ''}
        </td>
        <td style="padding:10px 0;border-bottom:1px solid #f0f0f2;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13.5px;font-weight:700;color:#1d1d1f;white-space:nowrap;">
          ${escapeHtml(it.amountLabel)}
        </td>
      </tr>`
    )
    .join('');

  const textLines = [
    params.headline,
    '',
    params.summary,
    '',
    ...params.items.map(
      (it) => `- ${it.title}: ${it.amountLabel}${it.detail ? ` (${it.detail})` : ''}`
    ),
    '',
    `Open iWallet to settle or adjust drafts: ${appUrl}/chat`,
  ];

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:32px 20px;background:#f5f5f7;color:#1d1d1f;">
      <div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:18px;padding:26px 24px;">
        <div style="font-size:11.5px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#d42b00;margin-bottom:8px;">iWallet · Bills &amp; Promises</div>
        <h1 style="margin:0 0 8px;font-size:19px;font-weight:700;letter-spacing:-0.02em;color:#1d1d1f;">${safeHeadline}</h1>
        <p style="margin:0 0 18px;font-size:14px;line-height:1.55;color:#4b5563;">${safeSummary}</p>
        ${rowsHtml ? `<table style="width:100%;border-collapse:collapse;margin-bottom:20px;">${rowsHtml}</table>` : ''}
        <a href="${escapeHtml(appUrl)}/chat" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;font-size:13.5px;font-weight:600;padding:11px 18px;border-radius:9999px;">
          ${escapeHtml(params.ctaLabel || 'Open iWallet to Pay Now')} →
        </a>
      </div>
    </div>
  `.trim();

  const deliveryMode = await deliverTransactionalEmail({
    to: cleanEmail,
    subject: `iWallet: ${params.headline}`,
    text: textLines.join('\n'),
    html,
    fetchFn: params.fetchFn,
    allowSkipUnconfiguredInProd: true,
    devLogLine: `[BillsEmail] Reminder email for ${cleanEmail}: ${params.headline} — ${params.summary}`,
  });
  return { deliveryMode };
}
