import { allowLoginAttempt, checkPassword, signIn } from "@/server/auth";

export async function POST(request: Request) {
  if (!(await allowLoginAttempt())) {
    return Response.json({ error: "Too many attempts. Wait 10 minutes and try again." }, { status: 429 });
  }
  const body = await request.json().catch(() => null);
  if (typeof body?.password !== "string" || body.password.length > 256 || !checkPassword(body.password)) {
    return Response.json({ error: "That password is not correct." }, { status: 401 });
  }
  await signIn();
  return Response.json({ ok: true });
}
