import { secretExpiryState, isRotationDue } from "../shared/index.js";

export interface SecretLifecycleStatus {
  expiry: "expired" | "expiring" | null;
  rotationDue: boolean;
}

/** Single place that decides "does this secret need attention" — used by both `secrets list`'s
 *  inline annotations and `status`'s warning block, which otherwise duplicated these checks with
 *  slightly different wording. */
export function secretLifecycleStatus(s: {
  expiresAt?: string | null;
  rotationReminderIntervalDays?: number | null;
  lastRotatedAt?: string | null;
}): SecretLifecycleStatus {
  return {
    expiry: secretExpiryState(s.expiresAt),
    rotationDue: isRotationDue(s.rotationReminderIntervalDays, s.lastRotatedAt),
  };
}
