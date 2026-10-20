import { Suspense } from "react";

import { AuthLayout } from "@/components/auth/auth-layout";
import { LoginForm } from "@/components/auth/login-form";

export const metadata = { title: "Masuk" };

export default function LoginPage() {
  return (
    <AuthLayout
      eyebrow="Selamat datang"
      title="Masuk ke akun Anda"
      description="Gunakan akun admin dari penyelenggara turnamen."
    >
      <Suspense
        fallback={
          <p className="text-sm text-slate-500">Menyiapkan halaman masuk…</p>
        }
      >
        <LoginForm />
      </Suspense>
    </AuthLayout>
  );
}
