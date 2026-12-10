// device.ts — what kind of browser this is, decided once per session.
//
// The only device question the data layer still asks is "phone or not": a
// phone uses fewer download lanes, and plan.ts starts a phone on the smaller
// Basic plan. Everything else about how much history a device keeps is
// measured (free space) or chosen by the reader, not guessed from a model.
//
// Detection is UA plus a small touch screen; tablets stay desktop. A device
// does not change class mid-visit, so callers can read the module consts.

/** `?phone=1` runs the phone plan on any browser and `?phone=0` runs the
    desktop one, so mobile behaviour can be tested without a device (or a UA
    switcher). Nothing else sets these. */
function phoneOverride(): boolean | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('phone');
  if (value === '1') return true;
  if (value === '0') return false;
  return null;
}

/** True on phones (and phone-sized emulation). Tablets stay desktop. */
export function isMobileDevice(): boolean {
  const forced = phoneOverride();
  if (forced !== null) return forced;
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPod|Mobile/i.test(ua)) return true;
  if (/iPad/i.test(ua)) return false;
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const shortest = Math.min(window.screen?.width ?? 9999, window.screen?.height ?? 9999);
  return coarse && shortest < 500;
}

/** The answer for this session, so callers do not each re-parse the UA. */
export const IS_MOBILE = isMobileDevice();
