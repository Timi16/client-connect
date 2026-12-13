import { allowAttempt, signIn } from "@/server/auth";
import { authenticate } from "@/server/users";

export async function POST(request: Request) {
  if (!(await allowAttempt())) {
    return Response.json({ error: "Too many attempts. Wait 10 minutes and try again." }, { status: 429 });
  }
  const body = await request.json().catch(() => null);
  const user = authenticate(body?.email, body?.password);
  if (!user) return Response.json({ error: "That email or password is not correct." }, { status: 401 });
  await signIn(user.id);
  return Response.json({ ok: true });
}
