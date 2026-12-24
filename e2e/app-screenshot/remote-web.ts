// npm run app:screenshot -- --workspace --steps e2e/app-screenshot/remote-web.ts
// The remote web app (remote-web/) as a phone shows it: paired with the sandboxed app and signed in,
// saved as `<out>-phone.png`. For another view, import openPhone() from a steps file of your own.
import type { Page } from '@playwright/test';

import type { StepContext, Steps } from './steps';

/**
 * Pairs a phone-sized Chromium with the sandboxed app over localhost, passes its passkey prompts
 * with a virtual authenticator, and runs `use` on the page once it lists the workspaces. No
 * Tailscale, phone or real passkey is involved.
 */
export async function openPhone(
  { app, page, expect, chromium }: StepContext,
  use: (phone: Page) => Promise<void>
): Promise<void> {
  // The app encrypts its identity and push keys with the OS keychain, which a headless Linux lacks and
  // which on macOS is the user's own. The sandbox's keys protect nothing, so store them as they are.
  await app.evaluate(({ safeStorage }) => {
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.encryptString = (text) => Buffer.from(text);
    safeStorage.decryptString = (data) => data.toString();
    safeStorage.isAsyncEncryptionAvailable = async () => true;
    safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
    safeStorage.encryptStringAsync = async (text) => Buffer.from(text);
    safeStorage.decryptStringAsync = async (data) => ({
      result: data.toString(),
      shouldReEncrypt: false,
    });
  });
  const { pairUrl } = await page.evaluate(() => window.api.remoteControlDirectStartPairing());

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
      colorScheme: 'dark',
    });
    const phone = await context.newPage();
    phone.setDefaultTimeout(10_000);
    const cdp = await context.newCDPSession(phone);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    await phone.goto(pairUrl);
    await phone.getByRole('button', { name: 'Pair', exact: true }).click();
    // The list shows before the desktop's reply fills it, so wait for what the reply brings.
    const count = await page.evaluate(async () => (await window.api.getWorkspaces()).length);
    const listed = count > 0 ? '.workspace-open, .workspace-folds' : '.workspace-empty';
    await expect(phone.locator('#workspace-list').locator(listed).first()).toBeVisible();
    await use(phone);
  } finally {
    await browser.close();
  }
}

const steps: Steps = async (context) => {
  await openPhone(context, async (phone) => {
    await context.shot('phone', phone);
  });
};
export default steps;
