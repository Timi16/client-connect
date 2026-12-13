import { redirect } from "next/navigation";
import { ActivityView } from "@/components/activity-view";
import { TopNav } from "@/components/top-nav";
import { currentUser } from "@/server/auth";

export default async function ActivityPage() {
  if (!(await currentUser())) redirect("/login");
  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)]">
      <TopNav />
      <main className="min-h-0 overflow-y-auto">
        <ActivityView />
      </main>
    </div>
  );
}
