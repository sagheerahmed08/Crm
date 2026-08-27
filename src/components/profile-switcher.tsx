import { useCallback, useEffect, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { Check, ChevronsUpDown, Pencil, Plus, Users } from "lucide-react"
import { toast } from "sonner"

import type { ProfileEntry, ProfilesInfo } from "@/lib/types"
import {
  PROFILE_SWITCHED_EVENT,
  notifyProfileSwitched,
} from "@/lib/profile-events"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"

type NameDialogMode =
  | { kind: "closed" }
  | { kind: "add" }
  | { kind: "rename"; profile: ProfileEntry }

/**
 * The user (profile) switcher at the bottom of the sidebar. Each user is a
 * completely separate dataset — own customers, finance accounts, payments,
 * settings. Switching swaps the backend's database in place and fires
 * PROFILE_SWITCHED_EVENT so the UI reloads over the new data: no restart,
 * no page reload, no flash.
 */
export function ProfileSwitcher() {
  const [info, setInfo] = useState<ProfilesInfo | null>(null)
  const [dialog, setDialog] = useState<NameDialogMode>({ kind: "closed" })
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [switchingTo, setSwitchingTo] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setInfo(await invoke<ProfilesInfo>("list_profiles"))
    } catch {
      // The switcher just stays hidden if profiles can't be listed.
    }
  }, [])

  useEffect(() => {
    refresh()
    // Also fires when a user is deleted from Settings, which lands on a
    // different user — this label and list would otherwise still be showing
    // the one that no longer exists.
    window.addEventListener(PROFILE_SWITCHED_EVENT, refresh)
    return () => window.removeEventListener(PROFILE_SWITCHED_EVENT, refresh)
  }, [refresh])

  function closeDialog() {
    setDialog({ kind: "closed" })
    setName("")
  }

  async function handleSwitch(profile: ProfileEntry) {
    if (!info || profile.id === info.active_id || switchingTo) return
    setSwitchingTo(profile.id)
    try {
      await invoke("switch_profile", { id: profile.id })
      // Optimistically mark the new user active so the sidebar label
      // updates in the same frame as the page content.
      setInfo((current) =>
        current ? { ...current, active_id: profile.id } : current
      )
      notifyProfileSwitched()
      toast.success(`Switched to ${profile.name}`)
    } catch (err) {
      toast.error(`Could not switch user: ${err}`)
    } finally {
      setSwitchingTo(null)
    }
  }

  async function handleSubmitName() {
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error("Enter a name for the user")
      return
    }

    setBusy(true)
    try {
      if (dialog.kind === "rename") {
        const renamed = await invoke<ProfileEntry>("rename_profile", {
          id: dialog.profile.id,
          name: trimmed,
        })
        await refresh()
        closeDialog()
        toast.success(`Renamed to ${renamed.name}`)
      } else if (dialog.kind === "add") {
        const created = await invoke<ProfileEntry>("create_profile", {
          name: trimmed,
        })
        await refresh()
        closeDialog()
        await handleSwitch(created)
      }
    } catch (err) {
      toast.error(`${err}`)
    } finally {
      setBusy(false)
    }
  }

  if (!info) return null

  const active = info.profiles.find((p) => p.id === info.active_id)

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size="lg"
                tooltip="Switch user"
                className="text-base [&_svg]:size-5"
              >
                <Users />
                <span className="flex-1 truncate text-left group-data-[collapsible=icon]:hidden">
                  {active?.name ?? "User"}
                </span>
                <ChevronsUpDown className="size-4 opacity-60 group-data-[collapsible=icon]:hidden" />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-60">
              <DropdownMenuLabel>Users</DropdownMenuLabel>
              {/* Five users tall — each row is one 28px menu item — with the
                  rest reachable by scrolling. The label above and "Add
                  user..." below stay pinned outside the scrolling area. */}
              <div className="max-h-[8.75rem] overflow-y-auto">
                {info.profiles.map((profile) => (
                  <div key={profile.id} className="flex items-center gap-1">
                    <DropdownMenuItem
                      className="flex-1"
                      onSelect={() => handleSwitch(profile)}
                    >
                      <span className="flex-1 truncate">{profile.name}</span>
                      {profile.id === info.active_id && (
                        <Check className="size-4" />
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      aria-label={`Rename ${profile.name}`}
                      title="Rename"
                      onSelect={() => {
                        setName(profile.name)
                        setDialog({ kind: "rename", profile })
                      }}
                    >
                      <Pencil className="size-4" />
                    </DropdownMenuItem>
                  </div>
                ))}
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setDialog({ kind: "add" })}>
                <Plus className="size-4" />
                Add user...
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>

      <Dialog
        open={dialog.kind !== "closed"}
        onOpenChange={(open) => {
          if (!open) closeDialog()
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {dialog.kind === "rename" ? "Rename user" : "Add user"}
            </DialogTitle>
            <DialogDescription>
              {dialog.kind === "rename"
                ? "Only the name changes. This user's customers, finance accounts, and payments are not affected."
                : "A new user starts with no customers or finance data of their own — completely separate from every other user. Company info and logo are copied over so receipts print correctly."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="profile-name">User name</Label>
            <Input
              id="profile-name"
              value={name}
              placeholder="e.g. Branch 2"
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !busy) handleSubmitName()
              }}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={handleSubmitName} disabled={busy}>
              {busy
                ? "Saving..."
                : dialog.kind === "rename"
                  ? "Save name"
                  : "Create & switch"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
