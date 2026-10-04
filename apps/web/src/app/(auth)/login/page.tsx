import { Suspense } from "react";

import { LoginForm } from "@/components/auth/login-form";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata = { title: "Masuk" };

export default function LoginPage() {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-950 p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-700">
            CourtControl
          </p>
          <CardTitle>Masuk</CardTitle>
          <CardDescription>
            Gunakan akun admin atau pencatat skor dari penyelenggara turnamen.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Suspense
            fallback={
              <p className="text-sm text-slate-500">Menyiapkan halaman masuk…</p>
            }
          >
            <LoginForm />
          </Suspense>
        </CardContent>
      </Card>
    </main>
  );
}
