import { useEffect, useMemo, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { openUrl } from "@tauri-apps/plugin-opener"
import { Bell, CalendarClock, Plus } from "lucide-react"
import { toast } from "sonner"

import type {
  CustomerListItem,
  ManualReminderInput,
  RemindersFeed,
} from "@/lib/types"
import { formatDisplayDate, todayIso } from "@/lib/date"
import { formatPaise } from "@/lib/currency"
import { VALUE_TONE_BADGE_VARIANT, VALUE_TONE_CLASS } from "@/lib/value-tone"
import { buildWhatsAppLink } from "@/lib/whatsapp"
import {
  ManualReminderDialog,
  type ManualReminderFormValues,
} from "@/components/manual-reminder-dialog"
import { PagePlaceholder } from "@/components/page-placeholder"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

async function remind(phone: string | null, message: string) {
  if (!phone) {
    toast.error("No phone number on file for this customer")
    return
  }
  try {
    await openUrl(buildWhatsAppLink(phone, message))
  } catch (err) {
    toast.error(`Could not open WhatsApp: ${err}`)
  }
}

function EmptyRow({ text }: { text: string }) {
  return <p className="text-sm text-muted-foreground">{text}</p>
}

export function RemindersPage() {
  const [feed, setFeed] = useState<RemindersFeed | null>(null)
  const [customers, setCustomers] = useState<CustomerListItem[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  async function refresh() {
    try {
      const [feedData, customerRows] = await Promise.all([
        invoke<RemindersFeed>("get_reminders_feed", { date: todayIso() }),
        invoke<CustomerListItem[]>("list_customers"),
      ])
      setFeed(feedData)
      setCustomers(customerRows)
    } catch (err) {
      toast.error(`Could not load reminders: ${err}`)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  async function handleCreateManual(values: ManualReminderFormValues) {
    setSubmitting(true)
    try {
      const input: ManualReminderInput = {
        customer_id: values.customer_id,
        finance_account_id: null,
        message: values.message,
        scheduled_for: values.scheduled_for,
      }
      await invoke("create_manual_reminder", { input })
      toast.success("Reminder added")
      setDialogOpen(false)
      await refresh()
    } catch (err) {
      toast.error(`Could not add reminder: ${err}`)
    } finally {
      setSubmitting(false)
    }
  }

  async function handleSendManual(
    id: number,
    phone: string | null,
    message: string
  ) {
    await remind(phone, message)
    try {
      await invoke("mark_reminder_sent", { id })
      await refresh()
    } catch (err) {
      toast.error(`Could not update reminder status: ${err}`)
    }
  }

  async function handleDismissManual(id: number) {
    try {
      await invoke("dismiss_reminder", { id })
      await refresh()
    } catch (err) {
      toast.error(`Could not dismiss reminder: ${err}`)
    }
  }

  const scheduledReminders = useMemo(() => {
    const today = todayIso()
    return (feed?.manual_reminders ?? []).filter(
      (r) => r.status === "pending" && r.scheduled_for && r.scheduled_for > today
    )
  }, [feed])

  const dueManualReminders = useMemo(() => {
    const today = todayIso()
    return (feed?.manual_reminders ?? []).filter(
      (r) => !(r.status === "pending" && r.scheduled_for && r.scheduled_for > today)
    )
  }, [feed])

  if (!feed) {
    return <p className="text-sm text-muted-foreground">Loading reminders...</p>
  }

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto">
      <Tabs defaultValue="today">
        <TabsList>
          <TabsTrigger value="today">
            Today's unpaid ({feed.today_unpaid.length})
          </TabsTrigger>
          <TabsTrigger value="overdue">
            Overdue ({feed.missed_3_plus.length})
          </TabsTrigger>
          <TabsTrigger value="nearing">
            Nearing completion ({feed.nearing_completion.length})
          </TabsTrigger>
          <TabsTrigger value="completed">
            Completed ({feed.recently_completed.length})
          </TabsTrigger>
          <TabsTrigger value="manual">
            Manual ({dueManualReminders.length})
          </TabsTrigger>
          <TabsTrigger value="scheduled">
            Scheduled ({scheduledReminders.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="today" className="flex flex-col gap-3">
          {feed.today_unpaid.length === 0 ? (
            <EmptyRow text="Everyone due today has already paid." />
          ) : (
            feed.today_unpaid.map((item) => {
              const remaining = item.expected_amount - item.collected_amount
              const message = `Hi ${item.customer_name}, this is a reminder that your payment of ${formatPaise(remaining)} for ${item.finance_code} is due today. Please make the payment at your earliest convenience. - Velan Finance`
              return (
                <Card key={item.schedule_id}>
                  <CardContent className="flex items-center justify-between py-4">
                    <div>
                      <p className="font-medium">{item.customer_name}</p>
                      <p className="text-xs text-muted-foreground">
                        {item.finance_code} ·{" "}
                        <span className={VALUE_TONE_CLASS.warning}>
                          {formatPaise(remaining)}
                        </span>{" "}
                        due
                      </p>
                    </div>
                    <Button
                      size="sm"
                      disabled={!item.customer_phone}
                      title={
                        item.customer_phone
                          ? undefined
                          : "No phone number on file"
                      }
                      onClick={() => remind(item.customer_phone, message)}
                    >
                      <Bell className="size-4" />
                      Remind
                    </Button>
                  </CardContent>
                </Card>
              )
            })
          )}
        </TabsContent>

        <TabsContent value="overdue" className="flex flex-col gap-3">
          {feed.missed_3_plus.length === 0 ? (
            <EmptyRow text="No one is 3+ days overdue." />
          ) : (
            feed.missed_3_plus.map((account) => {
              const message = `Hi ${account.customer_name}, this is a reminder from Velan Finance that ${formatPaise(account.missed_amount)} is overdue on ${account.finance_code} (${account.missed_count} missed payment${account.missed_count > 1 ? "s" : ""}, ${account.days_overdue} days overdue). Please arrange payment at your earliest convenience.`
              return (
                <Card key={account.finance_account_id}>
                  <CardContent className="flex items-center justify-between py-4">
                    <div>
                      <p className="font-medium">{account.customer_name}</p>
                      <p className="text-xs text-muted-foreground">
                        {account.finance_code} ·{" "}
                        <span className={VALUE_TONE_CLASS.critical}>
                          {formatPaise(account.missed_amount)}
                        </span>{" "}
                        missed
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge
                        variant={
                          VALUE_TONE_BADGE_VARIANT[
                            account.days_overdue >= 8 ? "critical" : "serious"
                          ]
                        }
                      >
                        {account.days_overdue} days
                      </Badge>
                      <Button
                        size="sm"
                        disabled={!account.customer_phone}
                        title={
                          account.customer_phone
                            ? undefined
                            : "No phone number on file"
                        }
                        onClick={() => remind(account.customer_phone, message)}
                      >
                        <Bell className="size-4" />
                        Remind
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )
            })
          )}
        </TabsContent>

        <TabsContent value="nearing" className="flex flex-col gap-3">
          {feed.nearing_completion.length === 0 ? (
            <EmptyRow text="No accounts are close to finishing right now." />
          ) : (
            feed.nearing_completion.map((account) => {
              const message = `Hi ${account.customer_name}, your finance account ${account.finance_code} is almost fully paid — only ${formatPaise(account.outstanding_balance)} left! Keep up the great progress. - Velan Finance`
              return (
                <Card key={account.finance_account_id}>
                  <CardContent className="flex items-center justify-between py-4">
                    <div>
                      <p className="font-medium">{account.customer_name}</p>
                      <p className="text-xs text-muted-foreground">
                        {account.finance_code} ·{" "}
                        <span className={VALUE_TONE_CLASS.critical}>
                          {formatPaise(account.outstanding_balance)}
                        </span>{" "}
                        left
                      </p>
                    </div>
                    <Button
                      size="sm"
                      disabled={!account.customer_phone}
                      title={
                        account.customer_phone
                          ? undefined
                          : "No phone number on file"
                      }
                      onClick={() => remind(account.customer_phone, message)}
                    >
                      <Bell className="size-4" />
                      Remind
                    </Button>
                  </CardContent>
                </Card>
              )
            })
          )}
        </TabsContent>

        <TabsContent value="completed" className="flex flex-col gap-3">
          {feed.recently_completed.length === 0 ? (
            <EmptyRow text="No finance accounts have been completed yet." />
          ) : (
            feed.recently_completed.map((account) => {
              const message = `Hi ${account.customer_name}, congratulations! Your finance account ${account.finance_code} has been fully paid off. Thank you for your business with Velan Finance.`
              return (
                <Card key={account.finance_account_id}>
                  <CardContent className="flex items-center justify-between py-4">
                    <div>
                      <p className="font-medium">{account.customer_name}</p>
                      <p className="text-xs text-muted-foreground">
                        {account.finance_code} ·{" "}
                        <span className={VALUE_TONE_CLASS.good}>
                          {formatPaise(account.total_payable)}
                        </span>{" "}
                        paid in full
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!account.customer_phone}
                      title={
                        account.customer_phone
                          ? undefined
                          : "No phone number on file"
                      }
                      onClick={() => remind(account.customer_phone, message)}
                    >
                      <Bell className="size-4" />
                      Notify
                    </Button>
                  </CardContent>
                </Card>
              )
            })
          )}
        </TabsContent>

        <TabsContent value="manual" className="flex flex-col gap-3">
          <div className="flex items-center justify-end">
            <Button size="sm" onClick={() => setDialogOpen(true)}>
              <Plus className="size-4" />
              New reminder
            </Button>
          </div>
          {dueManualReminders.length === 0 ? (
            <PagePlaceholder
              icon={Bell}
              title="No manual reminders yet"
              description="Add a custom reminder for a specific customer."
            />
          ) : (
            dueManualReminders.map((reminder) => (
              <Card key={reminder.id}>
                <CardContent className="flex items-center justify-between py-4">
                  <div>
                    <p className="font-medium">{reminder.customer_name}</p>
                    <p className="text-sm">{reminder.message}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge
                      variant={
                        reminder.status === "pending" ? "default" : "secondary"
                      }
                    >
                      {reminder.status}
                    </Badge>
                    {reminder.status === "pending" && (
                      <>
                        <Button
                          size="sm"
                          disabled={!reminder.customer_phone}
                          title={
                            reminder.customer_phone
                              ? undefined
                              : "No phone number on file"
                          }
                          onClick={() =>
                            handleSendManual(
                              reminder.id,
                              reminder.customer_phone,
                              reminder.message
                            )
                          }
                        >
                          <Bell className="size-4" />
                          Send
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleDismissManual(reminder.id)}
                        >
                          Dismiss
                        </Button>
                      </>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </TabsContent>

        <TabsContent value="scheduled" className="flex flex-col gap-3">
          {scheduledReminders.length === 0 ? (
            <PagePlaceholder
              icon={CalendarClock}
              title="No reminders scheduled"
              description="Reminders created with a future date sit here until that date arrives, then move to the Manual tab."
            />
          ) : (
            scheduledReminders.map((reminder) => (
              <Card key={reminder.id}>
                <CardContent className="flex items-center justify-between py-4">
                  <div>
                    <p className="font-medium">{reminder.customer_name}</p>
                    <p className="text-sm">{reminder.message}</p>
                    <p className="text-xs text-muted-foreground">
                      Scheduled for{" "}
                      {formatDisplayDate(reminder.scheduled_for as string)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      disabled={!reminder.customer_phone}
                      title={
                        reminder.customer_phone
                          ? undefined
                          : "No phone number on file"
                      }
                      onClick={() =>
                        handleSendManual(
                          reminder.id,
                          reminder.customer_phone,
                          reminder.message
                        )
                      }
                    >
                      <Bell className="size-4" />
                      Send now
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleDismissManual(reminder.id)}
                    >
                      Dismiss
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </TabsContent>
      </Tabs>

      <ManualReminderDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        customers={customers}
        onSubmit={handleCreateManual}
        submitting={submitting}
      />
    </div>
  )
}
