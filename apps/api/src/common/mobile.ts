import type { Principal } from './access';

/** Every role with the tick "See full mobile number" gets it in full; everybody else masked (C-07). */
export function mobileFor(principal: Principal, mobile: string): string;
export function mobileFor(principal: Principal, mobile: string | null): string | null;
export function mobileFor(principal: Principal, mobile: string | null): string | null {
  return mobile === null || principal.permissions.has('customer.mobile') ? mobile : maskedMobile(mobile);
}

/** As it stands on printed receipts and exports: 90XXXXXX98. */
export const maskedMobile = (mobile: string): string => (mobile.length < 6 ? 'X'.repeat(mobile.length) : `${mobile.slice(0, 2)}${'X'.repeat(mobile.length - 4)}${mobile.slice(-2)}`);
