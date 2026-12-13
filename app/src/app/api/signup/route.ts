import { allowAttempt, signIn, UserError } from "@/server/auth";
import { signUp } from "@/server/users";

export async function POST(request: Request) {
  if (!(await allowAttempt())) {
    return Response.json({ error: "Too many attempts. Wait 10 minutes and try again." }, { status: 429 });
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error: "Nothing to sign up with." }, { status: 400 });
  try {
    const user = signUp(body);
    await signIn(user.id);
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof Error && error.name === "UserError") {
      return Response.json({ error: error.message }, { status: (error as UserError).status });
    }
    console.error(error);
    return Response.json({ error: "Something went wrong. Check the app logs." }, { status: 500 });
  }
}
