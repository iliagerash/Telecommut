export type AuthTemplatePayload = {
  appName: string;
  actionUrl: string;
  recipientEmail: string;
};

export type MailTemplate = {
  subject: string;
  text: string;
  html: string;
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export type ContactTemplatePayload = {
  senderName: string;
  senderEmail: string;
  message: string;
};

export function contactTemplate(payload: ContactTemplatePayload): MailTemplate {
  return {
    subject: `Contact request from ${payload.senderName}`,
    text: [
      `Name: ${payload.senderName}`,
      `Email: ${payload.senderEmail}`,
      ``,
      payload.message,
    ].join("\n"),
    html: [
      `<p><strong>Name:</strong> ${payload.senderName}</p>`,
      `<p><strong>Email:</strong> ${payload.senderEmail}</p>`,
      `<p>${payload.message.replaceAll("\n", "<br />")}</p>`,
    ].join(""),
  };
}

export function loginTemplate(payload: AuthTemplatePayload & { minutes: number }): MailTemplate {
  const safeAppName = escapeHtml(payload.appName);
  const safeActionUrl = escapeHtml(payload.actionUrl);

  return {
    subject: `Your ${payload.appName} sign-in link`,
    text: [
      `Hi,`,
      ``,
      `Use this link to sign in to ${payload.appName}. It works once and expires in ${payload.minutes} minutes:`,
      payload.actionUrl,
      ``,
      `If you did not ask for it, you can ignore this message.`,
    ].join("\n"),
    html: [
      `<p>Hi,</p>`,
      `<p>Use this link to sign in to <strong>${safeAppName}</strong>. It works once and expires in ${payload.minutes} minutes.</p>`,
      `<p><a href="${safeActionUrl}" target="_blank" rel="noopener noreferrer">Sign in</a></p>`,
      `<p>If the button does not work, copy and paste this URL into your browser:</p>`,
      `<p><code>${safeActionUrl}</code></p>`,
      `<p>If you did not ask for it, you can ignore this message.</p>`,
    ].join(""),
  };
}
