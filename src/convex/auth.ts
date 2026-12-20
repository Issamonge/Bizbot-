// THIS FILE IS READ ONLY. Do not touch this file unless you are correctly adding a new auth provider in accordance to the vly auth documentation

import Google from "@auth/core/providers/google";
import { convexAuth } from "@convex-dev/auth/server";
import { Anonymous } from "@convex-dev/auth/providers/Anonymous";
import { Password } from "@convex-dev/auth/providers/Password";
import { emailOtp, passwordResetEmail } from "./auth/emailOtp";
import {
  isValidEmail,
  normalizeEmail,
  validatePassword,
} from "../lib/passwordPolicy";

const password = Password({
  // Sends a 6-digit code to reset a forgotten password.
  reset: passwordResetEmail,
  validatePasswordRequirements(passwordToValidate: string) {
    const message = validatePassword(passwordToValidate);
    if (message) throw new Error(message);
  },
  profile(params: Record<string, unknown>) {
    const rawEmail = params.email;
    const email = typeof rawEmail === "string" ? normalizeEmail(rawEmail) : "";
    if (!isValidEmail(email)) {
      throw new Error("Enter a valid email address.");
    }
    const rawName = params.name;
    const name =
      typeof rawName === "string" && rawName.trim().length > 0
        ? rawName.trim().slice(0, 80)
        : email.split("@")[0];
    return { email, name };
  },
});

// Google reads AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET from the Convex
// deployment environment. Redirect URI to allow in Google Cloud Console:
// <CONVEX_SITE_URL>/api/auth/callback/google
const google = Google({
  clientId: process.env.AUTH_GOOGLE_ID as string,
  clientSecret: process.env.AUTH_GOOGLE_SECRET as string,
});

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [password, google, emailOtp, Anonymous],
  session: {
    // Users stay signed in for 30 days, but only while active.
    totalDurationMs: 30 * 24 * 60 * 60 * 1000,
    inactiveDurationMs: 7 * 24 * 60 * 60 * 1000,
  },
  signIn: {
    // Slow down password guessing and code brute force.
    maxFailedAttempsPerHour: 5,
  },
});
