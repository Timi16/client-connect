import { signOut, userRoute } from "@/server/auth";

export const POST = userRoute(async () => {
  await signOut();
  return Response.json({ ok: true });
});
