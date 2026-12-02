"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AuthGuard } from "@/components/layout/AuthGuard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { authAPI } from "@/lib/api";
import type { UserDTO } from "@/lib/types";
import { useAuthStore } from "@/stores/authStore";

export default function SettingsPage() {
  const router = useRouter();
  const storedUser = useAuthStore((state) => state.user);
  const setUser = useAuthStore((state) => state.setUser);
  const setAuth = useAuthStore((state) => state.setAuth);
  const clearAuth = useAuthStore((state) => state.clearAuth);

  const meQuery = useQuery<UserDTO>({
    queryKey: ["auth", "me"],
    queryFn: async () => (await authAPI.me()).data,
  });

  useEffect(() => {
    if (meQuery.data) {
      setUser(meQuery.data);
    }
  }, [meQuery.data, setUser]);

  const user = meQuery.data ?? storedUser;

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [pwStatus, setPwStatus] = useState<{ type: "ok" | "err"; message: string } | null>(null);
  const [pwSubmitting, setPwSubmitting] = useState(false);

  const [confirmEmail, setConfirmEmail] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);

  async function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    setPwStatus(null);
    if (newPassword.length < 8) {
      setPwStatus({ type: "err", message: "New password must be at least 8 characters." });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPwStatus({ type: "err", message: "New passwords do not match." });
      return;
    }

    setPwSubmitting(true);
    try {
      const { data } = await authAPI.updatePassword({ currentPassword, newPassword });
      if (data.accessToken && user) {
        setAuth(user, data.accessToken);
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      setPwStatus({ type: "ok", message: "Password updated successfully." });
    } catch (error: unknown) {
      const err = error as { response?: { data?: { error?: string } }; message?: string };
      setPwStatus({ type: "err", message: err.response?.data?.error || err.message || "Failed to update password." });
    } finally {
      setPwSubmitting(false);
    }
  }

  async function handleDeleteAccount() {
    setDeleteError("");
    setDeleting(true);
    try {
      await authAPI.deleteAccount({ confirmEmail });
      clearAuth();
      router.push("/");
    } catch (error: unknown) {
      const err = error as { response?: { data?: { error?: string } }; message?: string };
      setDeleteError(err.response?.data?.error || err.message || "Failed to delete account.");
      setDeleting(false);
    }
  }

  return (
    <AuthGuard>
      <div className="mesh-bg min-h-[calc(100vh-52px)] px-4 py-8">
        <div className="mx-auto max-w-3xl space-y-5">
          <Card className="glass-card rounded-[10px] border-border-dim">
            <CardHeader><CardTitle>Profile</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div>
                <label htmlFor="profile-name" className="mb-1 block text-xs text-text-secondary">Name</label>
                <Input id="profile-name" value={user?.name ?? ""} readOnly />
              </div>
              <div>
                <label htmlFor="profile-email" className="mb-1 block text-xs text-text-secondary">Email</label>
                <Input id="profile-email" value={user?.email ?? ""} readOnly />
              </div>
              <div className="flex items-center gap-2">
                <Badge className="rounded-md">{user?.plan ?? "FREE"}</Badge>
                {user?.role === "ADMIN" ? <Badge variant="outline">ADMIN</Badge> : null}
              </div>
            </CardContent>
          </Card>

          <Card className="rounded-[10px] border border-border-dim bg-surface">
            <CardHeader><CardTitle>Change password</CardTitle></CardHeader>
            <CardContent>
              <form onSubmit={handlePasswordSubmit} className="space-y-3">
                <div>
                  <label htmlFor="current-password" className="mb-1 block text-xs text-text-secondary">Current password</label>
                  <Input
                    id="current-password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="new-password" className="mb-1 block text-xs text-text-secondary">New password</label>
                  <Input
                    id="new-password"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    required
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="confirm-new-password" className="mb-1 block text-xs text-text-secondary">Confirm new password</label>
                  <Input
                    id="confirm-new-password"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    required
                    value={confirmNewPassword}
                    onChange={(event) => setConfirmNewPassword(event.target.value)}
                  />
                </div>
                {pwStatus ? (
                  <p role="status" className={pwStatus.type === "ok" ? "text-sm text-glow-emerald" : "text-sm text-verdict-false"}>
                    {pwStatus.message}
                  </p>
                ) : null}
                <Button type="submit" variant="outline" disabled={pwSubmitting}>
                  {pwSubmitting ? "Updating..." : "Update password"}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card className="rounded-[10px] border border-border-dim bg-surface">
            <CardHeader><CardTitle>Account stats</CardTitle></CardHeader>
            <CardContent className="grid gap-3 text-sm text-text-secondary sm:grid-cols-2">
              <span>Total analyses: <span className="font-mono text-text-primary">{user?.analysesCount ?? 0}</span></span>
              <span>Daily analyses used: <span className="font-mono text-text-primary">{user?.dailyAnalysesUsed ?? 0}</span></span>
            </CardContent>
          </Card>

          <Card className="rounded-[10px] border border-verdict-false/40 bg-verdict-false-dim/50">
            <CardHeader><CardTitle>Danger zone</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <p className="text-sm text-text-secondary">Type your email ({user?.email}) to permanently delete your account and all analyses.</p>
              <Input
                aria-label="Confirm email to delete account"
                value={confirmEmail}
                onChange={(event) => setConfirmEmail(event.target.value)}
                placeholder={user?.email}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
              />
              {deleteError ? <p role="status" className="text-sm text-verdict-false">{deleteError}</p> : null}
              <Button
                type="button"
                variant="destructive"
                disabled={deleting || !user?.email || confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()}
                onClick={handleDeleteAccount}
              >
                {deleting ? "Deleting..." : "Delete account"}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    </AuthGuard>
  );
}
