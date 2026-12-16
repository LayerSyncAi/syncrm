"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, FormEvent, useEffect } from "react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useMutation } from "convex/react";
import { motion, AnimatePresence } from "framer-motion";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { Check, Eye, EyeOff, Loader2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { authToasts } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { AuthLayout, RequiredLabel } from "@/components/auth/auth-layout";
import { brand } from "@/config/brand";
import { markActiveNow } from "@/hooks/useIdleSignOut";

type SubmitState = "idle" | "submitting" | "success";

// Module-level guard for the "already authenticated, move forward" redirect.
// A per-component ref would reset on remount, and a middleware bounce back to
// /login remounts this page, so a ref-based guard could loop forever when the
// client token is valid but the server auth cookie is absent (the PWA desync
// case). A module-level flag survives client-side remounts (it only resets on a
// full page reload), so the forward redirect is attempted at most once: if it
// bounces back we show the login form instead of looping.
let didAttemptForward = false;

export default function LoginPage() {
  const router = useRouter();
  const { signIn } = useAuthActions();
  const { isLoading: authLoading, isSessionAuthenticated } = useAuth();
  const recordLogin = useMutation(api.logs.recordLogin);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitState, setSubmitState] = useState<SubmitState>("idle");
  const [shake, setShake] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    if (process.env.NODE_ENV === "development") {
      console.log("[LoginPage] Auth state:", {
        authLoading,
        isSessionAuthenticated,
      });
    }
  }, [authLoading, isSessionAuthenticated]);

  // If the client already holds a valid session when landing on /login (e.g. a
  // PWA cold-launch where the client token rehydrated), move forward to the app
  // once. Gated on submitState === "idle" so it never races a sign-in in
  // progress, which navigates by itself once it finishes. The module-level
  // didAttemptForward flag ensures this fires at most once per page load, so a
  // middleware bounce back to /login cannot loop.
  useEffect(() => {
    if (
      !authLoading &&
      isSessionAuthenticated &&
      submitState === "idle" &&
      !didAttemptForward
    ) {
      didAttemptForward = true;
      router.replace("/app");
    }
  }, [authLoading, isSessionAuthenticated, submitState, router]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitState("submitting");

    try {
      const formData = new FormData();
      formData.set("email", email);
      formData.set("password", password);
      // Sign-in only: there is no self sign-up. Logins are created by LayerSync
      // (Platform onboarding) or by an agency admin, and the server refuses the
      // "signUp" flow (convex/auth.ts).
      formData.set("flow", "signIn");

      if (process.env.NODE_ENV === "development") {
        console.log("[LoginPage] Calling signIn");
      }

      await signIn("password", formData);
      markActiveNow();

      // Record login event in audit trail (best-effort — never block sign-in).
      try {
        await recordLogin();
      } catch (logErr) {
        console.error("[LoginPage] Failed to record login audit:", logErr);
      }

      if (process.env.NODE_ENV === "development") {
        console.log("[LoginPage] signIn completed successfully");
        console.log("[LoginPage] Navigating to /app");
      }

      setSubmitState("success");
      didAttemptForward = true;
      await new Promise((resolve) => setTimeout(resolve, 600));
      router.replace("/app");
    } catch (err) {
      console.error("[LoginPage] Auth error:", err);

      let errorMessage: string;
      if (err instanceof Error) {
        const message = err.message.toLowerCase();
        errorMessage = "Invalid email or password";
        if (
          !message.includes("invalid") &&
          !message.includes("password") &&
          !message.includes("credentials")
        ) {
          console.warn("[LoginPage] Unexpected sign-in error:", err.message);
        }
      } else {
        errorMessage = "Invalid email or password";
      }

      setError(errorMessage);
      authToasts.loginFailed(errorMessage);
      setSubmitState("idle");
      setShake(true);
    }
  };

  if (authLoading) {
    return (
      <AuthLayout>
        <div className="flex flex-col items-center gap-4 py-20">
          <Loader2 className="h-8 w-8 animate-spin text-primary-ink" />
          <p className="text-sm text-text-muted">Loading...</p>
        </div>
      </AuthLayout>
    );
  }

  const isDisabled = submitState !== "idle";

  return (
    <AuthLayout>
      {/* Shake wrapper */}
      <motion.div
        animate={shake ? { x: [0, -10, 10, -8, 8, -4, 4, 0] } : {}}
        transition={{ duration: 0.5 }}
        onAnimationComplete={() => setShake(false)}
      >
        {/* Single entrance animation */}
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
        >
          {/* Header */}
          <h1 className="text-display mb-3">
            {`Sign in to ${brand.name}`}
          </h1>
          <p className="text-[15px] text-text-muted mb-8">
            One sign-in for every product your agency uses.
          </p>

          {/* Form */}
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-1.5">
              <RequiredLabel>Email</RequiredLabel>
              <Input
                type="email"
                placeholder="you@agency.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                disabled={isDisabled}
              />
            </div>

            <div className="space-y-1.5">
              <RequiredLabel>Password</RequiredLabel>
              <div className="relative">
                <Input
                  type={showPassword ? "text" : "password"}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                  disabled={isDisabled}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-text-dim hover:text-text-muted transition-colors"
                  tabIndex={-1}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            <AnimatePresence>
              {error && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.2 }}
                  className="overflow-hidden"
                >
                  <div className="text-sm text-red-500 bg-red-50 border border-red-200 rounded-lg p-3">
                    {error}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <motion.button
              type="submit"
              disabled={isDisabled}
              className={cn(
                "relative inline-flex h-12 w-full items-center justify-center rounded-full text-[15px] font-semibold text-primary-foreground transition-colors duration-300 disabled:cursor-not-allowed overflow-hidden",
                submitState === "success"
                  ? "bg-primary-600"
                  : "bg-primary hover:bg-primary-600 shadow-[0_0_0_4px_var(--primary-glow)] disabled:opacity-50"
              )}
              whileTap={
                submitState === "idle" ? { scale: 0.98 } : undefined
              }
            >
              <AnimatePresence mode="wait">
                {submitState === "idle" && (
                  <motion.span
                    key="idle"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                    transition={{ duration: 0.15 }}
                  >
                    Sign in
                  </motion.span>
                )}
                {submitState === "submitting" && (
                  <motion.span
                    key="submitting"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                    transition={{ duration: 0.15 }}
                    className="flex items-center"
                  >
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Signing in...
                  </motion.span>
                )}
                {submitState === "success" && (
                  <motion.span
                    key="success"
                    initial={{ opacity: 0, scale: 0.5 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{
                      type: "spring" as const,
                      stiffness: 300,
                      damping: 20,
                    }}
                  >
                    <Check className="h-5 w-5" />
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>

            <div className="flex items-start justify-between gap-4 text-sm">
              <p className="text-text-muted">
                New to {brand.name}? Your agency admin or LayerSync sets up
                your account.
              </p>
              <Link
                href="/forgot-password"
                className="shrink-0 text-text-muted hover:underline"
              >
                Forgot password?
              </Link>
            </div>
          </form>
        </motion.div>
      </motion.div>
    </AuthLayout>
  );
}
