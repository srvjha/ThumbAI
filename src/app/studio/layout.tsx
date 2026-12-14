import { AppShell } from '@/components/app/AppShell';
import { getSidebarDefaults } from '@/components/app/sidebar-defaults';

// The sidebar, with the saved chats, opens by default; the saved sidebar
// cookie still wins.
export default async function StudioLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const sidebar = await getSidebarDefaults();
  return (
    <AppShell {...sidebar} fullBleed>
      {children}
    </AppShell>
  );
}
