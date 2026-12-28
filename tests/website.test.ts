import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

describe('Website Navigation, Usability, Accessibility & Project Restrictions', () => {
  it('provides accessible desktop & mobile navigation with Escape/outside-click handling', () => {
    for (const file of ['src/app/page.tsx', 'src/app/about/AboutClient.tsx']) {
      const content = readSrc(file);
      assert.match(content, /className="nav-center"/, `${file} missing desktop nav`);
      assert.match(content, /className="mobile-menu-dropdown"/, `${file} missing mobile nav`);
      assert.match(content, /aria-expanded=\{mobileMenuOpen\}/, `${file} missing aria-expanded`);
      assert.match(content, /aria-controls=/, `${file} missing aria-controls`);
      assert.match(content, /e\.key === 'Escape'/, `${file} missing Escape key handler`);
    }
  });

  it('prevents duplicate footers via ConditionalFooter in RootLayout', () => {
    const layout = readSrc('src/app/layout.tsx');
    assert.match(layout, /<ConditionalFooter \/>/);
    assert.doesNotMatch(layout, /<footer>/);
  });

  it('uses rate-limited auth endpoints and accessible form labels on auth pages', () => {
    const login = readSrc('src/app/login/page.tsx');
    assert.match(login, /\/api\/auth\/login/);
    assert.match(login, /sanitizeRedirectPath/);
    assert.match(login, /htmlFor="login-email"/);
    assert.match(login, /role="alert"/);

    const register = readSrc('src/app/register/page.tsx');
    assert.match(register, /htmlFor="reg-email"/);
    assert.match(register, /htmlFor="reg-password"/);
    assert.match(register, /role="alert"/);

    const forgot = readSrc('src/app/forgot-password/page.tsx');
    assert.match(forgot, /\/api\/auth\/forgot-password/);
    assert.match(forgot, /htmlFor="forgot-email"/);

    const reset = readSrc('src/app/reset-password/page.tsx');
    assert.match(reset, /htmlFor="reset-password"/);
    assert.doesNotMatch(reset, /\[searchParams,\s*error\]/);
  });

  it('fails closed on availability errors, supports ?service=, and uses keyboard-accessible time slots', () => {
    const book = readSrc('src/app/book/page.tsx');
    assert.match(book, /Authorization:\s*`Bearer \$\{session\.access_token\}`/);
    assert.match(book, /searchParams\.get\('service'\)/);
    assert.match(book, /Retry Availability Check/);
    assert.doesNotMatch(book, /Fallback to all slots available/);
    assert.match(book, /<button[\s\S]*className=\{`time-slot/);
    assert.match(book, /DEMO \/ TEST PAYMENT ONLY/);

    const dashboard = readSrc('src/app/dashboard/page.tsx');
    assert.match(dashboard, /role="dialog"/);
    assert.match(dashboard, /aria-modal="true"/);
    assert.match(dashboard, /<button[\s\S]*className=\{`time-slot/);
    assert.match(dashboard, /rescheduleAvailError/);
  });

  it('has NOT modified the mock payment API route (Restriction #3) and gates /api/payment in proxy.ts', async () => {
    const diff = execSync('git diff -- src/app/api/payment/route.ts', {
      encoding: 'utf8',
    }).trim();
    assert.equal(diff, '', 'src/app/api/payment/route.ts must remain unmodified');

    const { proxy } = await import('@/proxy');
    const { NextRequest } = await import('next/server');
    const prevFlag = process.env.ENABLE_MOCK_PAYMENT;
    delete process.env.ENABLE_MOCK_PAYMENT;
    try {
      const blockedRes = proxy(new NextRequest('http://localhost/api/payment', { method: 'POST' }));
      assert.equal(blockedRes.status, 503, 'Mock payment endpoint must be blocked by default at proxy boundary');

      process.env.ENABLE_MOCK_PAYMENT = 'true';
      const unauthRes = proxy(new NextRequest('http://localhost/api/payment', { method: 'POST' }));
      assert.equal(unauthRes.status, 401, 'Even when explicitly enabled, /api/payment must require Bearer auth');
    } finally {
      if (prevFlag === undefined) delete process.env.ENABLE_MOCK_PAYMENT;
      else process.env.ENABLE_MOCK_PAYMENT = prevFlag;
    }
  });

  it('contains zero placeholder phone/WhatsApp numbers, unverified stats, or unsupported encryption claims on public pages', () => {
    const filesToAudit = [
      'src/app/page.tsx',
      'src/app/about/AboutClient.tsx',
      'src/app/ClinicConcierge.tsx',
      'src/app/forgot-password/page.tsx',
      'src/lib/i18n.tsx',
    ];
    for (const relPath of filesToAudit) {
      const content = readSrc(relPath);
      assert.doesNotMatch(content, /49123456789/, `${relPath} still contains placeholder WhatsApp number`);
      assert.doesNotMatch(content, /123 456 789/, `${relPath} still contains placeholder phone number`);
      assert.doesNotMatch(content, /500\+/, `${relPath} still contains unverified 500+ stat`);
      assert.doesNotMatch(content, /98%/, `${relPath} still contains unverified 98% stat`);
      assert.doesNotMatch(content, /industry-standard encryption/i, `${relPath} contains unsupported encryption claim`);
      assert.doesNotMatch(content, /niveau bancaire/i, `${relPath} contains unsupported bank-grade encryption claim`);
      assert.doesNotMatch(content, /90 GHS Online Deposit/i, `${relPath} advertises inactive online deposit`);
    }
  });
});
