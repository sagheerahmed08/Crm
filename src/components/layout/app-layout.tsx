import { useEffect, useState } from "react"
import { Outlet, useLocation, useNavigate } from "react-router-dom"

import { AppSidebar } from "@/components/layout/app-sidebar"
import { navItems } from "@/lib/nav-config"
import { PROFILE_SWITCHED_EVENT } from "@/lib/profile-events"
import { Separator } from "@/components/ui/separator"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar"

export function AppLayout() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  // Bumped on every user switch to remount the page below, so it refetches
  // against the new user's data. Only the page remounts — the sidebar and
  // its collapsed state stay put, which is what makes the swap look
  // instant instead of like a reload.
  const [profileEpoch, setProfileEpoch] = useState(0)

  useEffect(() => {
    function onProfileSwitched() {
      // Detail routes (/customers/5, /finance/3) point at rows that belong
      // to the previous user and generally don't exist for the new one, so
      // a switch always lands on the dashboard.
      navigate("/", { replace: true })
      setProfileEpoch((epoch) => epoch + 1)
    }

    window.addEventListener(PROFILE_SWITCHED_EVENT, onProfileSwitched)
    return () =>
      window.removeEventListener(PROFILE_SWITCHED_EVENT, onProfileSwitched)
  }, [navigate])

  const current =
    navItems.find((item) =>
      item.url === "/" ? pathname === "/" : pathname.startsWith(item.url)
    )?.title ?? "Digibill"

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <header className="flex h-16 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger
            size="icon"
            className="-ml-1 rounded-lg border border-border bg-muted/60 hover:bg-accent hover:text-accent-foreground"
          />
          <Separator orientation="vertical" className="mr-2 h-5" />
          <h1 className="text-base font-medium">{current}</h1>
        </header>
        <div
          key={profileEpoch}
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4"
        >
          <Outlet />
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}
