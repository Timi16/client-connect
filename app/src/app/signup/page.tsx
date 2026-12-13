import { redirect } from "next/navigation";
import { SignupForm } from "@/components/signup-form";
import { isSignedIn } from "@/server/auth";
import { env } from "@/server/env";

export default async function SignupPage() {
  if (await isSignedIn()) redirect("/");
  return (
    <main className="grid min-h-full place-items-center p-6">
      <SignupForm mode={env.signupMode} />
    </main>
  );
}
