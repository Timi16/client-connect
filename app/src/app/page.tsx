import { redirect } from "next/navigation";
import { Console } from "@/components/console";
import { currentUser } from "@/server/auth";
import { core } from "@/server/core";

export default async function Home() {
  const user = await currentUser();
  if (!user) redirect("/login");

  // Create this tenant's device group on first use; null means MeshCentral is still reachable-pending.
  const groupId = await core().ensureTenant(user);
  return (
    <Console
      initial={core().snapshot(user.id)}
      installers={core().installerLinks(user)}
      ready={groupId !== null}
    />
  );
}
