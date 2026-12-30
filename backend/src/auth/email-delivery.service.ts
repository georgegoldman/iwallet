import {
  NODE_ENV,
  getAuthEmailFrom,
  getBrevoApiKey,
  getEmailDevReturnCode,
  getResendApiKey,
} from '../utils/constants.js';

export interface EmailOtpDeliveryResult {
  deliveryMode: 'resend' | 'brevo' | 'dev_console';
  devCode?: string;
}

export function isTransactionalEmailConfigured(): boolean {
  return Boolean(getResendApiKey() || getBrevoApiKey());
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
  fetchFn?: typeof fetch;
}): Promise<EmailOtpDeliveryResult> {
  const fetchImpl = params.fetchFn ?? fetch;
  const from = getAuthEmailFrom();
  const subject = `${params.code} is your iWallet verification code`;
  const text = [
    `Your iWallet sign-in code is: ${params.code}`,
    '',
    `This code expires in ${params.expiresMinutes} minutes.`,
    'If you did not request this code, you can safely ignore this email.',
  ].join('\n');
  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:460px;margin:0 auto;padding:32px 24px;background:#f5f5f7;color:#1d1d1f;">
      <div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:18px;padding:28px 24px;">
        <div style="font-size:12px;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;color:#d42b00;margin-bottom:10px;">iWallet</div>
        <h1 style="margin:0 0 10px;font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#1d1d1f;">Your verification code</h1>
        <p style="margin:0 0 20px;font-size:14px;line-height:1.55;color:#4b5563;">Enter this 6-digit code to sign in to your iWallet account. It works with any personal email and hardware Passkey.</p>
        <div style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.24em;padding:16px 20px;border-radius:12px;background:#f9fafb;border:1px solid #e5e7eb;color:#111827;text-align:center;margin-bottom:20px;">${params.code}</div>
        <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">Expires in ${params.expiresMinutes} minutes. If you didn&apos;t request this code, you can safely ignore this email.</p>
      </div>
    </div>
  `.trim();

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
        subject,
        text,
        html,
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
    return { deliveryMode: 'resend' };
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
        subject,
        textContent: text,
        htmlContent: html,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Brevo email delivery failed (${res.status}): ${detail.slice(0, 200)}`);
    }
    return { deliveryMode: 'brevo' };
  }

  if (NODE_ENV !== 'production') {
    console.info(
      `[AuthEmail] Local dev OTP code for ${params.to}: ${params.code} (expires in ${params.expiresMinutes}m)`
    );
    return {
      deliveryMode: 'dev_console',
      ...(getEmailDevReturnCode() ? { devCode: params.code } : {}),
    };
  }

  throw new Error(
    'EMAIL_PROVIDER_NOT_CONFIGURED: Configure RESEND_API_KEY or BREVO_API_KEY to send sign-in codes in production.'
  );
}
