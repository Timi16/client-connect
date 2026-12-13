import { redirect } from "next/navigation";
import { AccountView } from "@/components/account-view";
import { TopNav } from "@/components/top-nav";
import { currentUser } from "@/server/auth";

export default async function AccountPage() {
  const user = await currentUser();
  if (!user) redirect("/login");
  return (
    <div className="grid h-dvh grid-rows-[auto_minmax(0,1fr)]">
      <TopNav />
      <main className="min-h-0 overflow-y-auto">
        <AccountView email={user.email} name={user.name} />
      </main>
    </div>
  );
}
