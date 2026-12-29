import nodemailer from 'nodemailer';
import { Types } from 'mongoose';
import { env } from '../config/env';
import { EmailLog, IEmailLog, PlatformSetting } from '../models/Platform';

export function isSmtpConfigured(): boolean {
  if (env.NODE_ENV === 'test') return false;
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
}

function createTransport() {
  if (!isSmtpConfigured()) return null;
  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE ?? env.SMTP_PORT === 465,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  });
}

function formatBdt(amount: number): string {
  return `৳${Number(amount || 0).toLocaleString('en-BD', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatDateNice(d: Date): string {
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function wrapHtml(title: string, bodyHtml: string, ctaLabel?: string, ctaUrl?: string): string {
  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#f4f7f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111b15;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #d9e4dd;">
    <div style="background:#0E8F5B;padding:22px 28px;color:#ffffff;">
      <div style="font-size:20px;font-weight:800;letter-spacing:-0.3px;">PharmaCookies Cloud</div>
      <div style="font-size:12px;opacity:0.9;margin-top:4px;">Multi-Tenant Pharmacy POS &amp; Management Platform</div>
    </div>
    <div style="padding:28px;">
      <h2 style="margin:0 0 14px;font-size:20px;color:#0b1711;">${title}</h2>
      <div style="font-size:14px;line-height:1.65;color:#2b3d33;">${bodyHtml}</div>
      ${
        ctaLabel && ctaUrl
          ? `<div style="margin-top:24px;">
              <a href="${ctaUrl}" style="display:inline-block;background:#0E8F5B;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:10px;">
                ${ctaLabel}
              </a>
            </div>`
          : ''
      }
    </div>
    <div style="padding:16px 28px;background:#f0f5f2;border-top:1px solid #d9e4dd;font-size:12px;color:#5a6e63;">
      PharmaCookies Cloud • Automated Billing &amp; Subscription Notification
    </div>
  </div>
</body>
</html>`;
}

export async function dispatchSystemEmail(params: {
  tenantId?: Types.ObjectId | null;
  pharmacyName?: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  type: IEmailLog['type'];
  amount?: number;
  daysBeforeDue?: number;
  metadata?: Record<string, unknown>;
}): Promise<IEmailLog> {
  const transport = createTransport();
  let status: IEmailLog['status'] = 'LOGGED_NO_SMTP';
  let errorMessage: string | undefined;

  if (transport) {
    try {
      await transport.sendMail({
        from: env.SMTP_FROM || env.SMTP_USER,
        to: params.to,
        subject: params.subject,
        text: params.text,
        html: params.html,
      });
      status = 'SENT';
    } catch (err) {
      status = 'FAILED';
      errorMessage = err instanceof Error ? err.message : 'SMTP delivery failed';
      console.error(`[Email] Failed sending ${params.type} to ${params.to}:`, errorMessage);
    }
  } else {
    console.log(
      `[Email:LoggedNoSMTP] To=${params.to} | Type=${params.type} | Subject="${params.subject}"`
    );
  }

  return EmailLog.create({
    tenantId: params.tenantId ?? null,
    pharmacyName: params.pharmacyName || '',
    to: params.to,
    subject: params.subject,
    type: params.type,
    amount: params.amount,
    currency: 'BDT',
    daysBeforeDue: params.daysBeforeDue,
    status,
    errorMessage,
    metadata: params.metadata || {},
    sentAt: new Date(),
  });
}

async function getGatewayNumbers() {
  const settings = await PlatformSetting.findOne({ key: 'default' }).lean();
  return {
    bkash: settings?.paymentGateways?.bkash?.merchantNumber || '01779024048',
    nagad: settings?.paymentGateways?.nagad?.merchantNumber || '01779024048',
    supportEmail: settings?.branding?.supportEmail || 'superadmin@pharmacookies.com',
  };
}

export async function sendRegistrationReceivedEmail(params: {
  tenantId: Types.ObjectId;
  pharmacyName: string;
  ownerName: string;
  ownerEmail: string;
  planName: string;
  billingCycle: string;
  amount: number;
  invoiceNumber: string;
  gateway: string;
  transactionId?: string;
}) {
  const gw = await getGatewayNumbers();
  const statusLine = params.transactionId
    ? `We received your payment reference (<strong>${params.gateway} TrxID: ${params.transactionId}</strong>) for <strong>${formatBdt(params.amount)}</strong>.`
    : `Your payable subscription amount is <strong>${formatBdt(params.amount)}</strong>. Submit your bKash/Nagad/Bank TrxID from your workspace to complete verification.`;

  const html = wrapHtml(
    'Registration Received — Pending Approval',
    `<p>Hello <strong>${params.ownerName}</strong>,</p>
     <p>Thank you for registering <strong>${params.pharmacyName}</strong> on PharmaCookies Cloud on the <strong>${params.planName} (${params.billingCycle})</strong> plan.</p>
     <p>${statusLine}</p>
     <div style="background:#f5faf7;border:1px solid #cce3d6;border-radius:10px;padding:14px;margin:16px 0;">
       <div><strong>Invoice #:</strong> ${params.invoiceNumber}</div>
       <div><strong>Plan:</strong> ${params.planName} (${params.billingCycle})</div>
       <div><strong>Amount:</strong> ${formatBdt(params.amount)}</div>
       <div><strong>bKash:</strong> ${gw.bkash} &nbsp;|&nbsp; <strong>Nagad:</strong> ${gw.nagad}</div>
     </div>
     <p>Once our Super Admin verifies your payment and approves your pharmacy, all POS, Inventory, Purchases &amp; Report features will unlock automatically.</p>`,
    'Check Approval Status',
    `${env.FRONTEND_URL}/dashboard`
  );

  return dispatchSystemEmail({
    tenantId: params.tenantId,
    pharmacyName: params.pharmacyName,
    to: params.ownerEmail,
    subject: `[PharmaCookies] Registration Received — ${params.pharmacyName} (${formatBdt(params.amount)})`,
    text: `Hello ${params.ownerName}, your registration for ${params.pharmacyName} (${params.planName}, ${formatBdt(params.amount)}, Invoice ${params.invoiceNumber}) is pending payment verification and Super Admin approval.`,
    html,
    type: 'REGISTRATION_RECEIVED',
    amount: params.amount,
    metadata: { invoiceNumber: params.invoiceNumber, gateway: params.gateway, transactionId: params.transactionId },
  });
}

export async function sendAdminNewRegistrationAlert(params: {
  tenantId: Types.ObjectId;
  pharmacyName: string;
  ownerName: string;
  ownerEmail: string;
  phone: string;
  planName: string;
  billingCycle: string;
  amount: number;
  gateway: string;
  payerAccount?: string;
  transactionId?: string;
  invoiceNumber: string;
}) {
  const gw = await getGatewayNumbers();
  const html = wrapHtml(
    'New Pharmacy Registration Waiting for Approval',
    `<p>A new pharmacy has registered and requires your payment verification &amp; approval:</p>
     <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:14px;margin:16px 0;">
       <div><strong>Pharmacy:</strong> ${params.pharmacyName}</div>
       <div><strong>Owner:</strong> ${params.ownerName} (${params.ownerEmail}, ${params.phone})</div>
       <div><strong>Plan:</strong> ${params.planName} (${params.billingCycle})</div>
       <div><strong>Amount:</strong> <strong>${formatBdt(params.amount)}</strong></div>
       <div><strong>Payment:</strong> ${params.gateway} • Payer: ${params.payerAccount || 'Not submitted yet'} • TrxID: <strong>${params.transactionId || 'Pending'}</strong></div>
       <div><strong>Invoice #:</strong> ${params.invoiceNumber}</div>
     </div>`,
    'Review & Approve in Super Admin',
    `${env.FRONTEND_URL}/admin/tenants`
  );

  return dispatchSystemEmail({
    tenantId: params.tenantId,
    pharmacyName: params.pharmacyName,
    to: gw.supportEmail,
    subject: `[Approval Required] ${params.pharmacyName} — ${params.planName} (${formatBdt(params.amount)})`,
    text: `New pharmacy ${params.pharmacyName} (${params.ownerEmail}) registered on ${params.planName} (${formatBdt(params.amount)}). Gateway: ${params.gateway}, TrxID: ${params.transactionId || 'None'}. Review at ${env.FRONTEND_URL}/admin/tenants`,
    html,
    type: 'ADMIN_NEW_REGISTRATION',
    amount: params.amount,
    metadata: { invoiceNumber: params.invoiceNumber, transactionId: params.transactionId },
  });
}

export async function sendPaymentApprovedEmail(params: {
  tenantId: Types.ObjectId;
  pharmacyName: string;
  ownerEmail: string;
  planName: string;
  billingCycle: string;
  amount: number;
  invoiceNumber?: string;
  validUntil: Date;
}) {
  const html = wrapHtml(
    'Payment Verified — Your Pharmacy Workspace is Active!',
    `<p>Great news! Your payment for <strong>${params.pharmacyName}</strong> has been verified and your account is now <strong>ACTIVE</strong>.</p>
     <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:14px;margin:16px 0;">
       <div><strong>Plan:</strong> ${params.planName} (${params.billingCycle})</div>
       <div><strong>Amount Paid:</strong> ${formatBdt(params.amount)}</div>
       ${params.invoiceNumber ? `<div><strong>Invoice #:</strong> ${params.invoiceNumber}</div>` : ''}
       <div><strong>Active Until:</strong> ${formatDateNice(params.validUntil)}</div>
     </div>
     <p>You can now sign in and use POS Billing, Bangladesh Medicines Catalog, FEFO Inventory, Company Purchases, Prescriptions &amp; Reports.</p>`,
    'Open Pharmacy Dashboard',
    `${env.FRONTEND_URL}/dashboard`
  );

  return dispatchSystemEmail({
    tenantId: params.tenantId,
    pharmacyName: params.pharmacyName,
    to: params.ownerEmail,
    subject: `[Approved] ${params.pharmacyName} is now Active on PharmaCookies!`,
    text: `Your payment (${formatBdt(params.amount)}) for ${params.pharmacyName} has been verified. Your ${params.planName} plan is active until ${formatDateNice(params.validUntil)}.`,
    html,
    type: 'PAYMENT_APPROVED',
    amount: params.amount,
    metadata: { invoiceNumber: params.invoiceNumber, validUntil: params.validUntil.toISOString() },
  });
}

export async function sendPaymentRejectedEmail(params: {
  tenantId: Types.ObjectId;
  pharmacyName: string;
  ownerEmail: string;
  amount: number;
  reason: string;
  invoiceNumber?: string;
}) {
  const html = wrapHtml(
    'Action Required — Payment Verification Failed',
    `<p>We could not verify your submitted payment for <strong>${params.pharmacyName}</strong> (${formatBdt(params.amount)}).</p>
     <div style="background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:14px;margin:16px 0;color:#991b1b;">
       <strong>Reason:</strong> ${params.reason}
     </div>
     <p>Please sign in and resubmit your valid bKash / Nagad / Bank Transaction ID so we can approve your account right away.</p>`,
    'Resubmit Payment Proof',
    `${env.FRONTEND_URL}/dashboard`
  );

  return dispatchSystemEmail({
    tenantId: params.tenantId,
    pharmacyName: params.pharmacyName,
    to: params.ownerEmail,
    subject: `[Action Needed] Payment Verification Issue — ${params.pharmacyName}`,
    text: `Your payment (${formatBdt(params.amount)}) for ${params.pharmacyName} could not be verified: ${params.reason}. Please resubmit at ${env.FRONTEND_URL}/dashboard`,
    html,
    type: 'PAYMENT_REJECTED',
    amount: params.amount,
    metadata: { invoiceNumber: params.invoiceNumber, reason: params.reason },
  });
}

export async function sendRenewalReminderEmail(params: {
  tenantId: Types.ObjectId;
  pharmacyName: string;
  ownerEmail: string;
  planName: string;
  billingCycle: string;
  amount: number;
  dueDate: Date;
  daysLeft: number;
  /** When set and in the future, the account is in its grace window and locks on this date. */
  graceEndsAt?: Date;
}) {
  const gw = await getGatewayNumbers();
  const isPastDue = params.daysLeft <= 0;
  const inGrace = Boolean(isPastDue && params.graceEndsAt && params.graceEndsAt.getTime() > Date.now());
  const graceLine = inGrace
    ? ` Your POS will keep working during the grace period, but it will be <strong>locked on ${formatDateNice(params.graceEndsAt!)}</strong> if payment is not received.`
    : ' Please complete your payment to immediately restore full POS &amp; Pharmacy access.';
  const title = isPastDue
    ? inGrace
      ? `Payment Overdue — ${params.pharmacyName} locks on ${formatDateNice(params.graceEndsAt!)}`
      : `Subscription Expired — Renew ${params.pharmacyName} Now`
    : `Payment Reminder: ${params.daysLeft} Day(s) Left to Renew (${formatBdt(params.amount)})`;

  const html = wrapHtml(
    title,
    `<p>Hello <strong>${params.pharmacyName}</strong>,</p>
     <p>${
       isPastDue
         ? `Your <strong>${params.planName} (${params.billingCycle})</strong> subscription expired on <strong>${formatDateNice(params.dueDate)}</strong>.${graceLine}`
         : `This is an automatic reminder that your <strong>${params.planName} (${params.billingCycle})</strong> subscription will renew in <strong>${params.daysLeft} day(s)</strong> on <strong>${formatDateNice(params.dueDate)}</strong>.`
     }</p>
     <div style="background:#fffbeb;border:1px solid #fcd34d;border-radius:12px;padding:16px;margin:16px 0;">
       <div style="font-size:13px;color:#92400e;font-weight:700;text-transform:uppercase;">Payable Renewal Amount</div>
       <div style="font-size:28px;font-weight:800;color:#0b1711;margin:4px 0;">${formatBdt(params.amount)}</div>
       <div style="font-size:13px;margin-top:6px;"><strong>Due Date:</strong> ${formatDateNice(params.dueDate)} (${params.billingCycle})</div>
       <div style="font-size:13px;margin-top:4px;"><strong>bKash:</strong> ${gw.bkash} &nbsp;|&nbsp; <strong>Nagad:</strong> ${gw.nagad}</div>
     </div>
     <p>Pay via bKash, Nagad, or Bank Transfer and submit your TrxID on your Subscription page to continue uninterrupted service.</p>`,
    'Pay Renewal Now',
    `${env.FRONTEND_URL}/dashboard/subscription`
  );

  return dispatchSystemEmail({
    tenantId: params.tenantId,
    pharmacyName: params.pharmacyName,
    to: params.ownerEmail,
    subject: isPastDue
      ? inGrace
        ? `[Payment Overdue] ${params.pharmacyName} locks on ${formatDateNice(params.graceEndsAt!)} — ${formatBdt(params.amount)} Due`
        : `[Past Due] Renew ${params.pharmacyName} — ${formatBdt(params.amount)} Due`
      : `[Renewal Reminder - ${params.daysLeft}d Left] ${params.pharmacyName} — Payable ${formatBdt(params.amount)}`,
    text: `Reminder for ${params.pharmacyName}: Your ${params.planName} (${params.billingCycle}) payment of ${formatBdt(params.amount)} is due on ${formatDateNice(params.dueDate)} (${params.daysLeft} days left). Pay via bKash (${gw.bkash}) or Nagad (${gw.nagad}) at ${env.FRONTEND_URL}/dashboard/subscription.`,
    html,
    type: isPastDue ? 'SUBSCRIPTION_PAST_DUE' : 'RENEWAL_REMINDER_7D',
    amount: params.amount,
    daysBeforeDue: params.daysLeft,
    metadata: {
      planName: params.planName,
      billingCycle: params.billingCycle,
      dueDate: params.dueDate.toISOString(),
      ...(inGrace ? { graceEndsAt: params.graceEndsAt!.toISOString() } : {}),
    },
  });
}

export async function sendPasswordResetEmail(params: {
  tenantId?: Types.ObjectId | null;
  userName: string;
  to: string;
  code: string;
}) {
  const resetUrl = `${env.FRONTEND_URL}/reset-password?email=${encodeURIComponent(params.to)}&code=${encodeURIComponent(params.code)}`;
  const html = wrapHtml(
    'Password Reset Verification Code',
    `<p>Hello <strong>${params.userName}</strong>,</p>
     <p>We received a request to reset the password for your PharmaCookies account. Use the 6-digit verification code below (valid for <strong>15 minutes</strong>):</p>
     <div style="background:#f5faf7;border:1px solid #cce3d6;border-radius:12px;padding:18px;margin:18px 0;text-align:center;">
       <div style="font-size:12px;text-transform:uppercase;color:#4a6355;font-weight:700;">Verification Code</div>
       <div style="font-size:32px;font-weight:900;letter-spacing:8px;color:#0E8F5B;font-family:monospace;margin-top:6px;">${params.code}</div>
     </div>
     <p>If you did not request a password reset, you can safely ignore this email — your account remains secure.</p>`,
    'Reset Password Now',
    resetUrl
  );

  return dispatchSystemEmail({
    tenantId: params.tenantId ?? null,
    pharmacyName: params.userName,
    to: params.to,
    subject: `[PharmaCookies] Password Reset Code: ${params.code}`,
    text: `Hello ${params.userName}, your PharmaCookies password reset code is ${params.code} (valid for 15 minutes). Reset link: ${resetUrl}`,
    html,
    type: 'PASSWORD_RESET',
    metadata: { expiresMinutes: 15 },
  });
}

export async function sendTestSystemEmail(to: string) {
  const html = wrapHtml(
    'SMTP Email Configuration Verified',
    `<p>Congratulations! Your PharmaCookies Cloud backend SMTP email delivery is working properly.</p>
     <p>All automated registration alerts, Super Admin payment approvals, password resets, and 7-day subscription renewal reminders will now deliver straight to recipients&apos; inboxes.</p>`,
    'Open Super Admin Console',
    `${env.FRONTEND_URL}/admin/payments?tab=emails`
  );

  return dispatchSystemEmail({
    tenantId: null,
    pharmacyName: 'Platform SMTP Check',
    to,
    subject: '[PharmaCookies] Live SMTP Test Email Successful',
    text: 'Your PharmaCookies Cloud SMTP email configuration is live and delivering properly.',
    html,
    type: 'TEST_EMAIL',
  });
}
