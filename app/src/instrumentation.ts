export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { checkEnv } = await import("./server/env");
  const { core } = await import("./server/core");
  checkEnv();
  core();
}
