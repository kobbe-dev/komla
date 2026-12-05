import type { RemotePushSubscription } from '@komla/remote-protocol';

// Browser half of Web Push: whether this browser can receive pushes at all, and turning its
// PushManager subscription into the frame the desktop stores.

export type PushSupport = 'supported' | 'needs-home-screen' | 'unsupported' | 'insecure';

export interface PushEnvironment {
  isSecureContext: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
}

export function currentPushEnvironment(): PushEnvironment {
  return {
    isSecureContext: window.isSecureContext,
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    hasNotification: 'Notification' in window,
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone:
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true,
  };
}

/** iPhone or iPad. iPadOS reports a Mac user agent, so touch support tells. */
export function isAppleTouchDevice(env: Pick<PushEnvironment, 'userAgent' | 'maxTouchPoints'>) {
  return (
    /iPhone|iPad|iPod/.test(env.userAgent) ||
    (/Macintosh/.test(env.userAgent) && env.maxTouchPoints > 1)
  );
}

/**
 * iOS and iPadOS only offer Web Push to a web app opened from the Home Screen (16.4+); in a
 * Safari tab PushManager is missing.
 */
export function pushSupport(env: PushEnvironment): PushSupport {
  if (!env.isSecureContext) return 'insecure';
  if (env.hasServiceWorker && env.hasPushManager && env.hasNotification) return 'supported';
  return isAppleTouchDevice(env) && !env.standalone ? 'needs-home-screen' : 'unsupported';
}

/** Where to allow notifications again once this browser has blocked them. */
export function pushBlockedNote(
  env: Pick<PushEnvironment, 'userAgent' | 'maxTouchPoints' | 'standalone'>
): string {
  if (isAppleTouchDevice(env)) return 'Blocked. Allow in Settings → Notifications → Komla.';
  if (/Android/.test(env.userAgent)) {
    if (env.standalone) return 'Blocked. Allow in Android Settings → Apps → Komla.';
    if (/Chrome\//.test(env.userAgent) && !/EdgA|Firefox|SamsungBrowser|OPR/.test(env.userAgent)) {
      return 'Blocked. Allow in Chrome: ⋮ → Site settings → Notifications.';
    }
  }
  return 'Blocked. Allow in the site settings.';
}

export interface PushBlockInput {
  support: PushSupport;
  /** False when the desktop can't send pushes; null before it has said. */
  available: boolean | null;
  /** Connected through an SSH host rather than to the desktop itself. */
  viaHost: boolean;
  permission: NotificationPermission;
  env: Pick<PushEnvironment, 'userAgent' | 'maxTouchPoints' | 'standalone'>;
}

/** Why the switch can't work here, said as the one thing to do; null when it can. */
export function pushBlockedReason(input: PushBlockInput): string | null {
  switch (input.support) {
    case 'needs-home-screen':
      return 'Add to Home Screen first';
    case 'unsupported':
      return 'Not available in this browser.';
    case 'insecure':
      return 'Needs your Tailscale HTTPS address.';
  }
  if (input.available === false) {
    return input.viaHost
      ? 'Connect to your computer to turn on.'
      : "Komla can't reach your computer's keychain.";
  }
  return input.permission === 'denied' ? pushBlockedNote(input.env) : null;
}

export function sameApplicationServerKey(current: ArrayBuffer | null, wanted: Uint8Array): boolean {
  if (!current) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === wanted.length && bytes.every((byte, index) => byte === wanted[index]);
}

export function toPushFrameSubscription(json: PushSubscriptionJSON): RemotePushSubscription | null {
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) return null;
  // Browsers emit unpadded base64url; strip padding if one doesn't.
  return {
    endpoint: json.endpoint,
    keys: { p256dh: p256dh.replace(/=+$/, ''), auth: auth.replace(/=+$/, '') },
  };
}

/**
 * Subscribes this browser to pushes signed by `vapidPublicKey`. A subscription made for another
 * key (the desktop replaced its key) is dropped first, since the push service would refuse it.
 */
export async function subscribeBrowser(
  registration: ServiceWorkerRegistration,
  vapidPublicKey: Uint8Array
): Promise<RemotePushSubscription | null> {
  const existing = await registration.pushManager.getSubscription();
  if (
    existing &&
    !sameApplicationServerKey(existing.options.applicationServerKey, vapidPublicKey)
  ) {
    await existing.unsubscribe();
  }
  const subscription =
    existing && sameApplicationServerKey(existing.options.applicationServerKey, vapidPublicKey)
      ? existing
      : await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: vapidPublicKey as BufferSource,
        });
  return toPushFrameSubscription(subscription.toJSON());
}

export async function unsubscribeBrowser(registration: ServiceWorkerRegistration): Promise<void> {
  await (await registration.pushManager.getSubscription())?.unsubscribe();
}
