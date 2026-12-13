import { redirect } from "next/navigation";
import { LoginForm } from "@/components/login-form";
import { currentUserId } from "@/server/auth";

export default async function LoginPage() {
  if (await currentUserId()) redirect("/");
  return (
    <main className="grid min-h-full place-items-center p-6">
      <LoginForm />
    </main>
  );
}
