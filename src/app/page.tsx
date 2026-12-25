import { resolveUserFromSessionCookie } from "@/lib/auth";
import { GenieWorkspace } from "@/components/GenieWorkspace";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await resolveUserFromSessionCookie();
  return <GenieWorkspace initialUser={user} />;
}
