import { useEffect, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { open } from "@tauri-apps/plugin-dialog"
import {
  AlertTriangle,
  Building2,
  DatabaseBackup,
  FolderOpen,
  Trash2,
  UserMinus,
} from "lucide-react"
import { toast } from "sonner"

import type {
  BackupSettings,
  CompanySettings,
  ProfilesInfo,
} from "@/lib/types"
import { notifyCompanySettingsUpdated } from "@/lib/company-settings-events"
import { DeleteUserDialog } from "@/components/delete-user-dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"

function toEmpty(value: string | null): string {
  return value ?? ""
}

function toNullable(value: string): string | null {
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

export function SettingsPage() {
  const [settings, setSettings] = useState<CompanySettings | null>(null)
  const [logoUrl, setLogoUrl] = useState<string | null>(null)
  const [name, setName] = useState("")
  const [address, setAddress] = useState("")
  const [phone, setPhone] = useState("")
  const [saving, setSaving] = useState(false)
  const [backupSettings, setBackupSettings] = useState<BackupSettings | null>(
    null
  )
  const [backingUp, setBackingUp] = useState(false)
  const [savingBackupSettings, setSavingBackupSettings] = useState(false)
  const [resetWarningOpen, setResetWarningOpen] = useState(false)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [resetConfirmText, setResetConfirmText] = useState("")
  const [resetting, setResetting] = useState(false)
  const [deleteUserOpen, setDeleteUserOpen] = useState(false)
  const [activeUserName, setActiveUserName] = useState<string | null>(null)
  const [userCount, setUserCount] = useState(1)

  /** Which user the danger zone is talking about. Kept in sync after a
   * delete, since deleting one lands on another. */
  async function loadProfiles() {
    try {
      const info = await invoke<ProfilesInfo>("list_profiles")
      const active = info.profiles.find((p) => p.id === info.active_id)
      setActiveUserName(active?.name ?? null)
      setUserCount(info.profiles.length)
    } catch {
      // The delete option simply stays disabled if this fails.
      setActiveUserName(null)
    }
  }

  async function refresh() {
    try {
      const data = await invoke<CompanySettings>("get_company_settings")
      setSettings(data)
      setName(toEmpty(data.company_name))
      setAddress(toEmpty(data.company_address))
      setPhone(toEmpty(data.company_phone))
      if (data.company_logo_path) {
        try {
          const url = await invoke<string>("read_file_as_data_url", {
            path: data.company_logo_path,
          })
          setLogoUrl(url)
        } catch {
          setLogoUrl(null)
        }
      }
    } catch (err) {
      toast.error(`Could not load settings: ${err}`)
    }
  }

  async function refreshBackupSettings() {
    try {
      const data = await invoke<BackupSettings>("get_backup_settings")
      setBackupSettings(data)
    } catch (err) {
      toast.error(`Could not load backup settings: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
    refreshBackupSettings()
    loadProfiles()
  }, [])

  async function saveBackupSettings(next: Omit<BackupSettings, "last_backup_at">) {
    setSavingBackupSettings(true)
    try {
      const data = await invoke<BackupSettings>("update_backup_settings", {
        input: {
          backup_folder: next.backup_folder,
          auto_backup_enabled: next.auto_backup_enabled,
          auto_backup_interval_days: next.auto_backup_interval_days,
        },
      })
      setBackupSettings(data)
    } catch (err) {
      toast.error(`Could not save backup settings: ${err}`)
    } finally {
      setSavingBackupSettings(false)
    }
  }

  async function handleChooseBackupFolder() {
    try {
      const selected = await open({ directory: true, multiple: false })
      if (typeof selected !== "string" || !backupSettings) return
      await saveBackupSettings({ ...backupSettings, backup_folder: selected })
      toast.success("Backup folder set")
    } catch (err) {
      toast.error(`Could not set backup folder: ${err}`)
    }
  }

  async function handleToggleAutoBackup(enabled: boolean) {
    if (!backupSettings) return
    await saveBackupSettings({ ...backupSettings, auto_backup_enabled: enabled })
  }

  async function handleIntervalChange(days: number) {
    if (!backupSettings) return
    await saveBackupSettings({
      ...backupSettings,
      auto_backup_interval_days: days,
    })
  }

  async function handleBackupNow() {
    setBackingUp(true)
    try {
      await invoke("backup_now")
      toast.success("Backup created")
      await refreshBackupSettings()
    } catch (err) {
      toast.error(`Could not create backup: ${err}`)
    } finally {
      setBackingUp(false)
    }
  }

  function handleResetContinue() {
    setResetWarningOpen(false)
    setResetConfirmText("")
    setResetConfirmOpen(true)
  }

  async function handleResetConfirm() {
    setResetting(true)
    try {
      await invoke("reset_all_data")
      toast.success("All data has been reset")
      setResetConfirmOpen(false)
      // Every page's state (customers, finance accounts, dashboard totals,
      // etc.) is now stale — a full reload is the simplest way to make sure
      // nothing keeps showing data that no longer exists.
      window.location.reload()
    } catch (err) {
      toast.error(`Could not reset data: ${err}`)
    } finally {
      setResetting(false)
    }
  }

  async function handleSave() {
    setSaving(true)
    try {
      await invoke("update_company_settings", {
        input: {
          company_name: toNullable(name),
          company_address: toNullable(address),
          company_phone: toNullable(phone),
          company_logo_path: settings?.company_logo_path ?? null,
        },
      })
      toast.success("Settings saved")
      await refresh()
      notifyCompanySettingsUpdated()
    } catch (err) {
      toast.error(`Could not save settings: ${err}`)
    } finally {
      setSaving(false)
    }
  }

  async function handleUploadLogo() {
    try {
      const selected = await open({
        multiple: false,
        filters: [
          { name: "Image", extensions: ["png", "jpg", "jpeg", "gif", "webp"] },
        ],
      })
      if (typeof selected !== "string") return

      await invoke("save_company_logo", { sourcePath: selected })
      toast.success("Logo updated")
      await refresh()
      notifyCompanySettingsUpdated()
    } catch (err) {
      toast.error(`Could not update logo: ${err}`)
    }
  }

  if (!settings) {
    return <p className="text-sm text-muted-foreground">Loading settings...</p>
  }

  const lastBackupLabel = backupSettings?.last_backup_at
    ? new Date(backupSettings.last_backup_at).toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Never"

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <Building2 className="size-4" />
              Company details
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex items-center gap-4">
              <Avatar className="size-16 rounded-md">
                <AvatarImage src={logoUrl ?? undefined} alt="Company logo" />
                <AvatarFallback className="rounded-md">
                  <Building2 className="size-6" />
                </AvatarFallback>
              </Avatar>
              <Button variant="outline" size="sm" onClick={handleUploadLogo}>
                {logoUrl ? "Change logo" : "Upload logo"}
              </Button>
            </div>

            <div className="grid gap-2">
              <Label>Company name</Label>
              <Input
                placeholder="Velan Finance"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="grid gap-2">
              <Label>Phone</Label>
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>

            <div className="grid gap-2">
              <Label>Address</Label>
              <Textarea
                rows={2}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </div>

            <p className="text-xs text-muted-foreground">
              This name, phone, address, and logo appear on printed receipts.
            </p>

            <div>
              <Button onClick={handleSave} disabled={saving}>
                Save changes
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <DatabaseBackup className="size-4" />
              Backups
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid gap-2">
              <Label>Backup folder</Label>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  placeholder="No folder selected"
                  value={backupSettings?.backup_folder ?? ""}
                  className="text-muted-foreground"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleChooseBackupFolder}
                >
                  <FolderOpen className="size-4" />
                  Choose folder
                </Button>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <div>
                <Label>Automatic backups</Label>
                <p className="text-xs text-muted-foreground">
                  Back up automatically when the app is opened, if due.
                </p>
              </div>
              <Switch
                checked={backupSettings?.auto_backup_enabled ?? false}
                disabled={!backupSettings?.backup_folder || savingBackupSettings}
                onCheckedChange={handleToggleAutoBackup}
              />
            </div>

            {backupSettings?.auto_backup_enabled && (
              <div className="grid gap-2">
                <Label>Backup frequency</Label>
                <Select
                  value={String(backupSettings.auto_backup_interval_days)}
                  onValueChange={(v) => handleIntervalChange(Number(v))}
                >
                  <SelectTrigger className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">Daily</SelectItem>
                    <SelectItem value="7">Weekly</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            <p className="text-xs text-muted-foreground">
              Last backup: {lastBackupLabel}
            </p>

            <div>
              <Button
                variant="outline"
                onClick={handleBackupNow}
                disabled={!backupSettings?.backup_folder || backingUp}
              >
                <DatabaseBackup className="size-4" />
                Backup now
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="border-destructive/50">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm font-medium text-destructive">
            <AlertTriangle className="size-4" />
            Danger zone
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Reset all data</p>
              <p className="text-xs text-muted-foreground">
                Permanently erases every customer, finance account, payment,
                receipt, and reminder, and returns this user to a
                fresh-install state. The user itself stays. This cannot be
                undone.
              </p>
            </div>
            <Button
              variant="destructive"
              onClick={() => setResetWarningOpen(true)}
            >
              <Trash2 className="size-4" />
              Reset data
            </Button>
          </div>

          <Separator />

          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">
                Delete this user{activeUserName ? ` (${activeUserName})` : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                Removes this user and everything in it, including uploaded
                photos and documents, and switches to another user. Offers an
                Excel backup first. Other users are not affected.
              </p>
            </div>
            <Button
              variant="destructive"
              onClick={() => setDeleteUserOpen(true)}
              disabled={activeUserName === null}
            >
              <UserMinus className="size-4" />
              Delete user
            </Button>
          </div>
        </CardContent>
      </Card>

      <DeleteUserDialog
        open={deleteUserOpen}
        onOpenChange={setDeleteUserOpen}
        userName={activeUserName ?? ""}
        canDelete={userCount > 1}
        onDeleted={loadProfiles}
      />

      <p className="text-sm text-muted-foreground">
        Currency and default finance settings are planned for a later pass.
      </p>

      <AlertDialog open={resetWarningOpen} onOpenChange={setResetWarningOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset all data?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes every customer, finance account,
              payment, receipt, reminder, and setting in this database —
              there is no way to undo this. If you haven't backed up
              recently, cancel and use "Backup now" above first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleResetContinue}>
              Continue
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={resetConfirmOpen}
        onOpenChange={(open) => {
          setResetConfirmOpen(open)
          if (!open) setResetConfirmText("")
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Are you absolutely sure?</AlertDialogTitle>
            <AlertDialogDescription>
              Last chance — type RESET below to permanently erase all data.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            autoFocus
            placeholder="Type RESET to confirm"
            value={resetConfirmText}
            onChange={(e) => setResetConfirmText(e.target.value)}
          />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={resetConfirmText !== "RESET" || resetting}
              onClick={(e) => {
                e.preventDefault()
                handleResetConfirm()
              }}
            >
              Reset everything
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
