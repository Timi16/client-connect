import { redirect } from "next/navigation";
import { Console } from "@/components/console";
import { isOperator } from "@/server/auth";
import { core } from "@/server/core";
import { env } from "@/server/env";

export default async function Home() {
  if (!(await isOperator())) redirect("/login");
  const arm = new URLSearchParams({ id: "43", meshid: env.meshGroupId.split("/")[2], installflags: "2" });
  return (
    <Console
      initial={core().snapshot()}
      installers={{
        x64: `https://${env.meshHost}/get/${env.installToken}/ClientConnect.msi`,
        arm64: `https://${env.meshHost}/meshagents?${arm}`,
      }}
    />
  );
}
