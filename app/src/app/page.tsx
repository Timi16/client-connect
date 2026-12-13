import { redirect } from "next/navigation";
import { Console } from "@/components/console";
import { currentUser } from "@/server/auth";
import { core } from "@/server/core";
import { env } from "@/server/env";

export default async function Home() {
  const user = await currentUser();
  if (!user) redirect("/login");

  // Create this tenant's device group on first use; null means MeshCentral is still reachable-pending.
  const groupId = await core().ensureTenant(user);
  const x64 = `https://${env.meshHost}/get/${user.install_token}/ClientConnect.msi`;
  const arm64 = groupId
    ? `https://${env.meshHost}/meshagents?${new URLSearchParams({ id: "43", meshid: groupId.split("/")[2], installflags: "2" })}`
    : x64;

  return <Console initial={core().snapshot(user.id)} installers={{ x64, arm64 }} ready={groupId !== null} />;
}
