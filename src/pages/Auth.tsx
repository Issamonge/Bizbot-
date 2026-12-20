import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import { useQuery } from "convex/react";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import {
  isValidEmail,
  normalizeEmail,
  validatePassword,
} from "@/lib/passwordPolicy";
import logo from "@/assets/logo.svg";
import { ArrowRight, Loader2, Mail, UserX } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

interface AuthProps {
  redirectAfterAuth?: string;
}

function resolveRedirectAfterAuth(
  returnTo: string | null,
  fallback = "/dashboard",
) {
  if (returnTo?.startsWith("/") && !returnTo.startsWith("//")) {
    return returnTo;
  }
  return fallback;
}

type Mode =
  | "signIn"
  | "signUp"
  | "resetRequest"
  | "resetVerify"
  | "otpRequest"
  | "otpVerify";

function friendlyAuthError(error: unknown): string {
  const message =
    error instanceof Error ? error.message : "Something went wrong. Try again.";
  const lower = message.toLowerCase();
  if (
    lower.includes("invalidsecret") ||
    lower.includes("invalidaccountid") ||
    lower.includes("invalid credentials")
  ) {
    return "Email or password is not correct.";
  }
  if (
    lower.includes("toomanyfailedattempts") ||
    lower.includes("too many failed")
  ) {
    return "Too many failed attempts. Wait an hour and try again.";
  }
  if (lower.includes("already exists") || lower.includes("account exists")) {
    return "An account with this email already exists. Sign in with your password or Google.";
  }
  if (lower.includes("invalid password")) {
    return "Password must be 8+ characters with at least one letter and one number.";
  }
  if (
    lower.includes("no vly_integration_key") ||
    lower.includes("email sign-in is not available") ||
    lower.includes("could not send")
  ) {
    return "Email sending is not set up for this app yet. Use email and password, or Continue as Guest.";
  }
  if (
    lower.includes("invalid code") ||
    lower.includes("could not verify code")
  ) {
    return "That code is not correct or has expired. Request a new code.";
  }
  if (lower.includes("enter a valid email")) {
    return "Enter a valid email address.";
  }
  return "Something went wrong. Try again.";
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="mr-2 h-4 w-4" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.75h3.57c2.08-1.92 3.28-4.74 3.28-8.07z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.75c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.12c-.22-.66-.35-1.36-.35-2.12s.13-1.46.35-2.12V7.04H2.18A10.97 10.97 0 0 0 1 12c0 1.77.42 3.45 1.18 4.96l3.66-2.84z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.04l3.66 2.84c.87-2.6 3.3-4.5 6.16-4.5z"
      />
    </svg>
  );
}

function Auth({ redirectAfterAuth }: AuthProps = {}) {
  const { isLoading: authLoading, isAuthenticated, signIn } = useAuth();
  const providers = useQuery(api.authSettings.providers);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirect = resolveRedirectAfterAuth(
    searchParams.get("returnTo"),
    redirectAfterAuth,
  );
  const [mode, setMode] = useState<Mode>("signIn");
  const [email, setEmail] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      navigate(redirect);
    }
  }, [authLoading, isAuthenticated, navigate, redirect]);

  const goTo = (next: Mode) => {
    setMode(next);
    setError(null);
    setNotice(null);
  };

  const handlePasswordSubmit = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    setNotice(null);
    const formData = new FormData(event.currentTarget);
    const cleanEmail = normalizeEmail(String(formData.get("email") ?? ""));
    const password = String(formData.get("password") ?? "");
    if (!isValidEmail(cleanEmail)) {
      setError("Enter a valid email address.");
      setIsLoading(false);
      return;
    }
    if (mode === "signUp") {
      const passwordError = validatePassword(password);
      if (passwordError) {
        setError(passwordError);
        setIsLoading(false);
        return;
      }
    }
    formData.set("email", cleanEmail);
    formData.set("flow", mode === "signUp" ? "signUp" : "signIn");
    try {
      await signIn("password", formData);
      navigate(redirect);
    } catch (err) {
      console.error("Password sign-in error:", err);
      setError(friendlyAuthError(err));
      setIsLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setNotice(null);
    if (!providers?.google) {
      setError(
        "Google sign-in is not set up for this app yet. Use email and password, or Continue as Guest.",
      );
      return;
    }
    setIsLoading(true);
    try {
      await signIn("google", { redirectTo: redirect });
    } catch (err) {
      console.error("Google sign-in error:", err);
      setError("Google sign-in could not start. Try again.");
      setIsLoading(false);
    }
  };

  const handleResetRequest = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    setNotice(null);
    const formData = new FormData(event.currentTarget);
    const cleanEmail = normalizeEmail(String(formData.get("email") ?? ""));
    if (!isValidEmail(cleanEmail)) {
      setError("Enter a valid email address.");
      setIsLoading(false);
      return;
    }
    setEmail(cleanEmail);
    if (!providers?.email) {
      setError(
        "Password reset email is not set up for this app yet. Use email and password, or Continue as Guest.",
      );
      setIsLoading(false);
      return;
    }
    formData.set("email", cleanEmail);
    formData.set("flow", "reset");
    try {
      await signIn("password", formData);
    } catch (err) {
      const lower = (
        err instanceof Error ? err.message : String(err)
      ).toLowerCase();
      // Surface setup or delivery failures; hide whether the account exists.
      if (
        lower.includes("no vly_integration_key") ||
        lower.includes("email sign-in is not available") ||
        lower.includes("could not send")
      ) {
        setError(friendlyAuthError(err));
        setIsLoading(false);
        return;
      }
    }
    setNotice(
      "If an account exists for this email, we sent a 6-digit reset code.",
    );
    setIsLoading(false);
    setMode("resetVerify");
  };

  const handleResetVerify = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    const formData = new FormData(event.currentTarget);
    const code = String(formData.get("code") ?? "").trim();
    const newPassword = String(formData.get("newPassword") ?? "");
    const passwordError = validatePassword(newPassword);
    if (passwordError) {
      setError(passwordError);
      setIsLoading(false);
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setError("Enter the 6-digit code from your email.");
      setIsLoading(false);
      return;
    }
    formData.set("email", email);
    formData.set("code", code);
    formData.set("newPassword", newPassword);
    formData.set("flow", "reset-verification");
    try {
      await signIn("password", formData);
      navigate(redirect);
    } catch (err) {
      console.error("Password reset error:", err);
      setError(friendlyAuthError(err));
      setIsLoading(false);
    }
  };

  const handleOtpRequest = async (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    setNotice(null);
    const formData = new FormData(event.currentTarget);
    const cleanEmail = normalizeEmail(String(formData.get("email") ?? ""));
    if (!isValidEmail(cleanEmail)) {
      setError("Enter a valid email address.");
      setIsLoading(false);
      return;
    }
    setEmail(cleanEmail);
    if (!providers?.email) {
      setError(
        "Email sign-in is not set up for this app yet. Use email and password, or Continue as Guest.",
      );
      setIsLoading(false);
      return;
    }
    try {
      await signIn("email-otp", formData);
      setMode("otpVerify");
    } catch (err) {
      console.error("OTP request error:", err);
      setError(friendlyAuthError(err));
    }
    setIsLoading(false);
  };

  const handleOtpVerify = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    const formData = new FormData(event.currentTarget);
    formData.set("email", email);
    try {
      await signIn("email-otp", formData);
      navigate(redirect);
    } catch (err) {
      console.error("OTP verification error:", err);
      setError(friendlyAuthError(err));
      setIsLoading(false);
    }
  };

  const handleGuestLogin = async () => {
    setIsLoading(true);
    setError(null);
    try {
      await signIn("anonymous");
      navigate(redirect);
    } catch (err) {
      setError(
        `Failed to sign in as guest: ${err instanceof Error ? err.message : "Unknown error"}`,
      );
      setIsLoading(false);
    }
  };

  const isPasswordMode = mode === "signIn" || mode === "signUp";

  return (
    <div className="min-h-screen flex flex-col">
      <div className="flex-1 flex items-center justify-center p-4">
        <div className="flex items-center justify-center h-full flex-col w-full">
          <Card className="w-full max-w-[380px] pb-0 border shadow-md">
            {isPasswordMode && (
              <>
                <CardHeader className="text-center">
                  <div className="flex justify-center">
                    <img
                      src={logo}
                      alt="Forje logo"
                      width={64}
                      height={64}
                      className="rounded-lg mb-4 mt-4 cursor-pointer"
                      onClick={() => navigate("/")}
                    />
                  </div>
                  <CardTitle className="text-xl">
                    {mode === "signUp" ? "Create your account" : "Welcome back"}
                  </CardTitle>
                  <CardDescription>
                    {mode === "signUp"
                      ? "Sign up with your email and a password, or use Google."
                      : "Sign in with your email and password, or use Google."}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
                    <Button
                      type="button"
                      size="sm"
                      variant={mode === "signIn" ? "default" : "ghost"}
                      onClick={() => goTo("signIn")}
                      disabled={isLoading}
                    >
                      Sign in
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={mode === "signUp" ? "default" : "ghost"}
                      onClick={() => goTo("signUp")}
                      disabled={isLoading}
                    >
                      Create account
                    </Button>
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={handleGoogleLogin}
                    disabled={isLoading}
                  >
                    {isLoading ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <GoogleIcon />
                    )}
                    Continue with Google
                  </Button>

                  <div className="my-4">
                    <div className="relative">
                      <div className="absolute inset-0 flex items-center">
                        <span className="w-full border-t" />
                      </div>
                      <div className="relative flex justify-center text-xs uppercase">
                        <span className="bg-card px-2 text-muted-foreground">
                          Or with email
                        </span>
                      </div>
                    </div>
                  </div>

                  <form onSubmit={handlePasswordSubmit}>
                    {mode === "signUp" && (
                      <div className="mb-3">
                        <Input
                          name="name"
                          placeholder="Your name (optional)"
                          type="text"
                          autoComplete="name"
                          disabled={isLoading}
                        />
                      </div>
                    )}
                    <div className="mb-3">
                      <div className="relative">
                        <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                        <Input
                          name="email"
                          placeholder="name@example.com"
                          type="email"
                          autoComplete="email"
                          className="pl-9"
                          disabled={isLoading}
                          required
                        />
                      </div>
                    </div>
                    <div className="mb-2">
                      <Input
                        name="password"
                        placeholder={
                          mode === "signUp"
                            ? "Create a password (8+ chars, letter + number)"
                            : "Password"
                        }
                        type="password"
                        autoComplete={
                          mode === "signUp" ? "new-password" : "current-password"
                        }
                        minLength={mode === "signUp" ? 8 : undefined}
                        disabled={isLoading}
                        required
                      />
                    </div>
                    {error && (
                      <p className="mt-2 text-sm text-red-500">{error}</p>
                    )}
                    {notice && (
                      <p className="mt-2 text-sm text-muted-foreground">
                        {notice}
                      </p>
                    )}
                    <Button
                      type="submit"
                      className="w-full mt-3"
                      disabled={isLoading}
                    >
                      {isLoading ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : null}
                      {mode === "signUp" ? "Create account" : "Sign in"}
                      <ArrowRight className="ml-2 h-4 w-4" />
                    </Button>
                  </form>

                  {mode === "signIn" && (
                    <div className="mt-3 flex flex-col gap-1 text-center text-xs">
                      <button
                        type="button"
                        className="text-muted-foreground underline hover:text-foreground"
                        onClick={() => goTo("resetRequest")}
                        disabled={isLoading}
                      >
                        Forgot password?
                      </button>
                      <button
                        type="button"
                        className="text-muted-foreground underline hover:text-foreground"
                        onClick={() => goTo("otpRequest")}
                        disabled={isLoading}
                      >
                        Sign in with a one-time email code instead
                      </button>
                    </div>
                  )}

                  <div className="mt-4">
                    <div className="relative">
                      <div className="absolute inset-0 flex items-center">
                        <span className="w-full border-t" />
                      </div>
                      <div className="relative flex justify-center text-xs uppercase">
                        <span className="bg-card px-2 text-muted-foreground">
                          Or
                        </span>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full mt-4"
                      onClick={handleGuestLogin}
                      disabled={isLoading}
                    >
                      <UserX className="mr-2 h-4 w-4" />
                      Continue as Guest
                    </Button>
                  </div>
                </CardContent>
              </>
            )}

            {mode === "resetRequest" && (
              <>
                <CardHeader className="text-center">
                  <CardTitle className="text-xl">Reset your password</CardTitle>
                  <CardDescription>
                    Enter your email and we will send you a 6-digit reset code.
                  </CardDescription>
                </CardHeader>
                <form onSubmit={handleResetRequest}>
                  <CardContent>
                    <div className="relative">
                      <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        name="email"
                        placeholder="name@example.com"
                        type="email"
                        className="pl-9"
                        disabled={isLoading}
                        required
                      />
                    </div>
                    {error && (
                      <p className="mt-2 text-sm text-red-500">{error}</p>
                    )}
                    <Button
                      type="submit"
                      className="w-full mt-3"
                      disabled={isLoading}
                    >
                      {isLoading ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : null}
                      Send reset code
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full mt-2"
                      onClick={() => goTo("signIn")}
                      disabled={isLoading}
                    >
                      Back to sign in
                    </Button>
                  </CardContent>
                </form>
              </>
            )}

            {mode === "resetVerify" && (
              <>
                <CardHeader className="text-center">
                  <CardTitle className="text-xl">Choose a new password</CardTitle>
                  <CardDescription>
                    Enter the code sent to {email} and your new password.
                  </CardDescription>
                </CardHeader>
                <form onSubmit={handleResetVerify}>
                  <CardContent>
                    <Input
                      name="code"
                      placeholder="6-digit code"
                      inputMode="numeric"
                      maxLength={6}
                      disabled={isLoading}
                      required
                    />
                    <Input
                      name="newPassword"
                      placeholder="New password (8+ chars, letter + number)"
                      type="password"
                      autoComplete="new-password"
                      className="mt-3"
                      disabled={isLoading}
                      required
                    />
                    {notice && (
                      <p className="mt-2 text-sm text-muted-foreground">
                        {notice}
                      </p>
                    )}
                    {error && (
                      <p className="mt-2 text-sm text-red-500">{error}</p>
                    )}
                    <Button
                      type="submit"
                      className="w-full mt-3"
                      disabled={isLoading}
                    >
                      {isLoading ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : null}
                      Reset password and sign in
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full mt-2"
                      onClick={() => goTo("signIn")}
                      disabled={isLoading}
                    >
                      Back to sign in
                    </Button>
                  </CardContent>
                </form>
              </>
            )}

            {mode === "otpRequest" && (
              <>
                <CardHeader className="text-center">
                  <CardTitle className="text-xl">Sign in with email code</CardTitle>
                  <CardDescription>
                    We will send a 6-digit code to your email.
                  </CardDescription>
                </CardHeader>
                <form onSubmit={handleOtpRequest}>
                  <CardContent>
                    <div className="relative">
                      <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        name="email"
                        placeholder="name@example.com"
                        type="email"
                        className="pl-9"
                        disabled={isLoading}
                        required
                      />
                    </div>
                    {error && (
                      <p className="mt-2 text-sm text-red-500">{error}</p>
                    )}
                    <Button
                      type="submit"
                      className="w-full mt-3"
                      disabled={isLoading}
                    >
                      {isLoading ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : null}
                      Send code
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full mt-2"
                      onClick={() => goTo("signIn")}
                      disabled={isLoading}
                    >
                      Back to sign in
                    </Button>
                  </CardContent>
                </form>
              </>
            )}

            {mode === "otpVerify" && (
              <>
                <CardHeader className="text-center">
                  <CardTitle className="text-xl">Check your email</CardTitle>
                  <CardDescription>
                    We sent a 6-digit code to {email}.
                  </CardDescription>
                </CardHeader>
                <form onSubmit={handleOtpVerify}>
                  <CardContent>
                    <Input
                      name="code"
                      placeholder="6-digit code"
                      inputMode="numeric"
                      maxLength={6}
                      disabled={isLoading}
                      required
                    />
                    {error && (
                      <p className="mt-2 text-sm text-red-500 text-center">
                        {error}
                      </p>
                    )}
                    <Button
                      type="submit"
                      className="w-full mt-3"
                      disabled={isLoading}
                    >
                      {isLoading ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : null}
                      Verify code
                      <ArrowRight className="ml-2 h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="w-full mt-2"
                      onClick={() => goTo("otpRequest")}
                      disabled={isLoading}
                    >
                      Use a different email
                    </Button>
                  </CardContent>
                </form>
              </>
            )}

            <div className="py-4 px-6 text-xs text-center text-muted-foreground bg-muted border-t rounded-b-lg">
              Secured by{" "}
              <a
                href="https://freebuff.com"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-primary transition-colors"
              >
                freebuff.com
              </a>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

export default function AuthPage(props: AuthProps) {
  return (
    <Suspense>
      <Auth {...props} />
    </Suspense>
  );
}
