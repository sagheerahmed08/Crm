import { useEffect, useState } from "react"
import { NavLink, useLocation } from "react-router-dom"
import { invoke } from "@tauri-apps/api/core"

import type { CompanySettings } from "@/lib/types"
import { COMPANY_SETTINGS_UPDATED_EVENT } from "@/lib/company-settings-events"
import { navItems } from "@/lib/nav-config"
import { PROFILE_SWITCHED_EVENT } from "@/lib/profile-events"
import { ProfileSwitcher } from "@/components/profile-switcher"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"

export function AppSidebar() {
  const { pathname } = useLocation()
  const [companyName, setCompanyName] = useState<string | null>(null)
  const [logoUrl, setLogoUrl] = useState<string | null>(null)

  useEffect(() => {
    async function refresh() {
      try {
        const settings = await invoke<CompanySettings>("get_company_settings")
        setCompanyName(settings.company_name)

        if (settings.company_logo_path) {
          try {
            const url = await invoke<string>("read_file_as_data_url", {
              path: settings.company_logo_path,
            })
            setLogoUrl(url)
          } catch {
            setLogoUrl(null)
          }
        } else {
          setLogoUrl(null)
        }
      } catch {
        // Sidebar renders fine with the Digibill fallback if this fails.
      }
    }

    refresh()
    window.addEventListener(COMPANY_SETTINGS_UPDATED_EVENT, refresh)
    // Company name and logo are per-user, so a switch reloads them too.
    window.addEventListener(PROFILE_SWITCHED_EVENT, refresh)
    return () => {
      window.removeEventListener(COMPANY_SETTINGS_UPDATED_EVENT, refresh)
      window.removeEventListener(PROFILE_SWITCHED_EVENT, refresh)
    }
  }, [])

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" className="h-16 gap-3" asChild>
              <NavLink to="/">
                <img
                  src={logoUrl ?? "/android-chrome-192x192.png"}
                  alt=""
                  className="size-10 shrink-0 rounded-lg object-contain"
                />
                <div className="grid flex-1 text-left text-base leading-tight group-data-[collapsible=icon]:hidden">
                  <span className="truncate font-semibold">
                    {companyName || "Digibill"}
                  </span>
                  <span className="truncate text-sm text-muted-foreground">
                    CRM
                  </span>
                </div>
              </NavLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {navItems.map((item) => {
                const isActive =
                  item.url === "/"
                    ? pathname === "/"
                    : pathname.startsWith(item.url)

                return (
                  <SidebarMenuItem key={item.url}>
                    <SidebarMenuButton
                      asChild
                      tooltip={item.title}
                      isActive={isActive}
                      size="lg"
                      className="text-base [&_svg]:size-5 data-active:ring-1 data-active:ring-inset data-active:ring-sidebar-ring/20"
                    >
                      <NavLink to={item.url}>
                        <item.icon />
                        <span className="group-data-[collapsible=icon]:hidden">
                          {item.title}
                        </span>
                      </NavLink>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                )
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <ProfileSwitcher />
      </SidebarFooter>
    </Sidebar>
  )
}
