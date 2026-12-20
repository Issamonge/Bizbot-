import { query } from "./_generated/server";

/**
 * Public, non-secret flags that tell the sign-in page which optional auth
 * methods have credentials on this deployment. The browser uses these flags
 * to explain that a method is not set up yet instead of sending the user to a
 * broken provider page.
 */
export const providers = query({
  args: {},
  handler: async () => ({
    google: Boolean(
      process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET,
    ),
    email: Boolean(process.env.VLY_INTEGRATION_KEY),
  }),
});
