import { describe, expect, it } from "vitest";

import { loginTemplate } from "../src/services/mail/templates";

const payload = {
  appName: "Telecommut",
  actionUrl: "https://telecommut.example/auth/verify?token=abc",
  recipientEmail: "user@example.com",
  minutes: 15,
};

describe("auth mail templates", () => {
  it("renders the sign-in link template", () => {
    const template = loginTemplate(payload);

    expect(template.subject).toMatch(/sign-in link/i);
    expect(template.text).toContain(payload.actionUrl);
    expect(template.html).toContain("token=abc");
    expect(template.text).toContain("15 minutes");
  });

  it("escapes the link in html", () => {
    const template = loginTemplate({ ...payload, actionUrl: 'https://x.example/?a="1"&b=2' });

    expect(template.html).toContain("&quot;1&quot;&amp;b=2");
  });
});
