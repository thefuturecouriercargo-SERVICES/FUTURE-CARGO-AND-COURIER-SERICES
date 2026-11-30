"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { VendorAuthProvider, useVendorAuth, ApiClientError } from "@/context/VendorAuthContext";

import AuthSplit from "@/components/AuthSplit";
import { closeGoldDoors, unlockWelcomeSound } from "@/components/GoldDoors";
function VendorLoginForm() {
  const { login } = useVendorAuth();
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    unlockWelcomeSound();
    setError(null);
    setBusy(true);
    try {
      const v = await login(username.trim(), password);
      await closeGoldDoors(v.name || username.trim());
      router.push("/vendor-portal/home");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Unable to sign in");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthSplit eyebrow="Vendor Portal">
      <div className="fc-rise rounded-[22px] border border-line bg-white p-7 shadow-2xl shadow-black/40 sm:p-8">
        <h2 className="font-display text-2xl font-semibold text-white">Vendor sign in</h2>
        <p className="mb-7 mt-1 text-sm text-ink-soft">View your consignments, labels and balance.</p>

        <form onSubmit={onSubmit} className="space-y-4">
          <div>
            <label htmlFor="vlogin-user" className="mb-1.5 block text-xs font-medium text-ink-soft">Username</label>
            <input
              id="vlogin-user"
              data-keep-case
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="h-12 w-full rounded-xl border border-line px-3.5 text-[15px] outline-none focus:border-brass"
              required
            />
          </div>
          <div>
            <label htmlFor="vlogin-pass" className="mb-1.5 block text-xs font-medium text-ink-soft">Password</label>
            <input
              id="vlogin-pass"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-12 w-full rounded-xl border border-line px-3.5 text-[15px] outline-none focus:border-brass"
              placeholder="••••••••"
              required
            />
          </div>

          {error && <p className="rounded bg-cancelled-bg px-3 py-2 text-xs text-cancelled">{error}</p>}

          <button
            type="submit"
            disabled={busy}
            className="relative w-full overflow-hidden rounded-xl bg-navy py-3 text-sm font-semibold text-paper transition hover:bg-navy-2"
          >
            {busy && <span className="fc-fill absolute inset-y-0 left-0 bg-white/25" aria-hidden />}
            <span className="relative">{busy ? "Signing in…" : "Sign in"}</span>
          </button>
        </form>

        <p className="mt-6 text-center text-xs text-ink-soft">
          Don&apos;t have login details? Ask your Future Courier contact to set them up for you.
        </p>
      </div>
    </AuthSplit>
  );
}

export default function VendorLoginPage() {
  return (
    <VendorAuthProvider>
      <VendorLoginForm />
    </VendorAuthProvider>
  );
}
