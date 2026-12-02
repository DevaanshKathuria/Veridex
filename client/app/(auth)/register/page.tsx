"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { MagneticButton } from "@/components/motion/MagneticButton";
import { Input } from "@/components/ui/input";
import { authAPI } from "@/lib/api";
import { fadeUp } from "@/lib/animations";
import { useAuthStore } from "@/stores/authStore";

const schema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters"),
    email: z.string().email("Enter a valid email address"),
    password: z.string().min(8, "Password must be at least 8 characters"),
    confirmPassword: z.string().min(8),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords must match",
    path: ["confirmPassword"],
  });
type FormValues = z.infer<typeof schema>;

export default function RegisterPage() {
  const router = useRouter();
  const setAuth = useAuthStore((state) => state.setAuth);
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState("");
  const { register, handleSubmit, formState } = useForm<FormValues>({ resolver: zodResolver(schema) });

  async function onSubmit(values: FormValues) {
    setServerError("");
    try {
      const { data } = await authAPI.register({
        name: values.name,
        email: values.email,
        password: values.password,
      });
      setAuth(data.user, data.accessToken);
      router.push("/dashboard");
    } catch (error: unknown) {
      const err = error as { response?: { data?: { error?: string } }; message?: string };
      setServerError(err.response?.data?.error || err.message || "Unable to create account.");
    }
  }

  const firstFieldError =
    formState.errors.name?.message ||
    formState.errors.email?.message ||
    formState.errors.password?.message ||
    formState.errors.confirmPassword?.message;

  return (
    <div className="mesh-bg relative flex min-h-[calc(100vh-52px)] items-center justify-center overflow-hidden px-4 py-12">
      <div className="ambient-field absolute inset-0" />
      <motion.div initial="hidden" animate="visible" variants={fadeUp} className="glass-card glow-border-blue relative z-10 w-full max-w-[400px] rounded-2xl p-10">
        <div className="mb-8 flex items-center gap-2 font-mono text-sm uppercase tracking-[0.18em] text-text-primary">
          <span className="size-1.5 rounded-full bg-glow-emerald animate-pulse-glow" />
          VERIDEX
        </div>
        <h1 className="text-2xl text-text-primary">Create account</h1>
        <p className="mt-2 text-sm text-text-secondary">Build a persistent evidence trail.</p>
        <form onSubmit={handleSubmit(onSubmit)} className="mt-8 space-y-4">
          <div>
            <label htmlFor="reg-name" className="mb-2 block text-xs text-text-secondary">Name</label>
            <Input
              id="reg-name"
              type="text"
              autoComplete="name"
              required
              aria-invalid={formState.errors.name ? "true" : "false"}
              {...register("name")}
              className={formState.errors.name ? "animate-[shake_0.35s] border-verdict-false" : ""}
            />
          </div>
          <div>
            <label htmlFor="reg-email" className="mb-2 block text-xs text-text-secondary">Email</label>
            <Input
              id="reg-email"
              type="email"
              autoComplete="username"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              aria-invalid={formState.errors.email ? "true" : "false"}
              {...register("email")}
              className={formState.errors.email ? "animate-[shake_0.35s] border-verdict-false" : ""}
            />
          </div>
          <div>
            <label htmlFor="reg-password" className="mb-2 block text-xs text-text-secondary">Password</label>
            <div className="relative">
              <Input
                id="reg-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                minLength={8}
                required
                aria-invalid={formState.errors.password ? "true" : "false"}
                {...register("password")}
                className={formState.errors.password ? "animate-[shake_0.35s] border-verdict-false pr-10" : "pr-10"}
              />
              <button
                type="button"
                aria-pressed={showPassword}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute right-3 top-3 text-text-tertiary hover:text-text-secondary"
                onClick={() => setShowPassword((value) => !value)}
              >
                {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </div>
          <div>
            <label htmlFor="reg-confirm" className="mb-2 block text-xs text-text-secondary">Confirm password</label>
            <Input
              id="reg-confirm"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              minLength={8}
              required
              aria-invalid={formState.errors.confirmPassword ? "true" : "false"}
              {...register("confirmPassword")}
              className={formState.errors.confirmPassword ? "animate-[shake_0.35s] border-verdict-false" : ""}
            />
          </div>
          {serverError || firstFieldError ? (
            <p role="status" aria-live="polite" className="text-sm text-verdict-false">
              {serverError || firstFieldError}
            </p>
          ) : null}
          <MagneticButton type="submit" className="w-full" disabled={formState.isSubmitting}>
            {formState.isSubmitting ? <span className="shimmer h-4 w-24 rounded" /> : "Create account"}
          </MagneticButton>
        </form>
        <p className="mt-6 text-center text-sm text-text-secondary">
          Already registered? <Link href="/login" className="text-text-accent hover:text-glow-cyan">Sign in</Link>
        </p>
      </motion.div>
    </div>
  );
}
