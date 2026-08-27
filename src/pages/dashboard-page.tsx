import { useEffect, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import {
  Users,
  Landmark,
  Wallet,
  PiggyBank,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  TrendingUp,
  Percent,
} from "lucide-react"
import { toast } from "sonner"

import type { DashboardSummary } from "@/lib/types"
import { todayIso } from "@/lib/date"
import { formatPaise } from "@/lib/currency"
import { VALUE_TONE_CLASS, toneForSignedAmount } from "@/lib/value-tone"
import { StatCard } from "@/components/stat-card"
import { PagePlaceholder } from "@/components/page-placeholder"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

function ChartTooltip({
  active,
  payload,
}: {
  active?: boolean
  payload?: { payload: { date: string; amount: number } }[]
}) {
  if (!active || !payload?.length) return null
  const point = payload[0].payload
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="text-muted-foreground">{point.date}</p>
      <p className="font-medium text-popover-foreground">
        {formatPaise(point.amount)}
      </p>
    </div>
  )
}

export function DashboardPage() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null)

  useEffect(() => {
    invoke<DashboardSummary>("get_dashboard_summary", { date: todayIso() })
      .then(setSummary)
      .catch((err) => toast.error(`Could not load dashboard: ${err}`))
  }, [])

  if (!summary) {
    return <p className="text-sm text-muted-foreground">Loading dashboard...</p>
  }

  const chartData = summary.daily_collection_trend.map((point) => ({
    ...point,
    label: point.date.slice(5).replace("-", "/"),
  }))

  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total Customers"
          value={String(summary.total_customers)}
          icon={Users}
        />
        <StatCard
          label="Active Finance Accounts"
          value={String(summary.active_finance_accounts)}
          icon={Landmark}
        />
        <StatCard
          label="Total Amount Financed"
          value={formatPaise(summary.total_amount_financed)}
          icon={Wallet}
          tone="info"
        />
        <StatCard
          label="Total Amount Collected"
          value={formatPaise(summary.total_amount_collected)}
          icon={PiggyBank}
          tone="good"
        />
        <StatCard
          label="Total Outstanding"
          value={formatPaise(summary.total_outstanding)}
          icon={AlertTriangle}
          tone="critical"
        />
        <StatCard
          label="Today's Expected Collection"
          value={formatPaise(summary.todays_expected_collection)}
          icon={CalendarClock}
          tone="info"
        />
        <StatCard
          label="Today's Collection"
          value={formatPaise(summary.todays_collection)}
          icon={CheckCircle2}
          tone="good"
        />
        <StatCard
          label="Today's Pending"
          value={formatPaise(summary.todays_pending)}
          icon={Clock}
          tone="warning"
        />
        <StatCard
          label="Overdue Amount"
          value={formatPaise(summary.overdue_amount)}
          icon={AlertTriangle}
          tone="critical"
        />
        <StatCard
          label="Interest / Profit"
          value={formatPaise(summary.interest_profit)}
          icon={Percent}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <TrendingUp className="size-4" />
              Collection trend — last 14 days
            </CardTitle>
          </CardHeader>
          <CardContent className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid
                  vertical={false}
                  stroke="var(--border)"
                  strokeDasharray="0"
                />
                <XAxis
                  dataKey="label"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                />
                <YAxis
                  tickLine={false}
                  axisLine={false}
                  width={48}
                  tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                  tickFormatter={(v: number) => formatPaise(v).replace("₹", "")}
                />
                <Tooltip content={<ChartTooltip />} cursor={{ fill: "var(--muted)" }} />
                <Bar
                  dataKey="amount"
                  fill="var(--chart-series-1)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={24}
                />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {summary.overdue_customers.length === 0 ? (
          <PagePlaceholder
            icon={AlertTriangle}
            title="No overdue customers"
            description="Every scheduled installment before today has been collected."
          />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium">
                Overdue customers
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {summary.overdue_customers.map((account) => (
                <div
                  key={account.finance_account_id}
                  className="flex items-center justify-between text-sm"
                >
                  <div>
                    <p className="font-medium">{account.customer_name}</p>
                    <p className="text-xs text-muted-foreground">
                      {account.days_overdue} day
                      {account.days_overdue > 1 ? "s" : ""} overdue
                    </p>
                  </div>
                  <p className={`font-medium ${VALUE_TONE_CLASS.critical}`}>
                    {formatPaise(account.missed_amount)}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {summary.recent_payments.length === 0 ? (
          <PagePlaceholder
            icon={Wallet}
            title="No payments yet"
            description="The latest collected payments will show up here as a live feed."
          />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium">
                Recent payments
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {summary.recent_payments.map((payment) => (
                <div
                  key={payment.id}
                  className="flex items-center justify-between text-sm"
                >
                  <div>
                    <p className="font-medium">{payment.customer_name}</p>
                    <p className="text-xs text-muted-foreground">
                      {payment.payment_code} · {payment.finance_code}
                    </p>
                  </div>
                  <p
                    className={`font-medium ${VALUE_TONE_CLASS[toneForSignedAmount(payment.amount)]}`}
                  >
                    {formatPaise(payment.amount)}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {summary.nearing_completion.length === 0 ? (
          <PagePlaceholder
            icon={CheckCircle2}
            title="Finance accounts nearing completion"
            description="Accounts close to being fully paid off will be highlighted here."
          />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium">
                Nearing completion
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {summary.nearing_completion.map((account) => (
                <div
                  key={account.finance_account_id}
                  className="flex items-center justify-between text-sm"
                >
                  <div>
                    <p className="font-medium">{account.customer_name}</p>
                    <p className="text-xs text-muted-foreground">
                      {account.finance_code}
                    </p>
                  </div>
                  <p className={`font-medium ${VALUE_TONE_CLASS.critical}`}>
                    {formatPaise(account.outstanding_balance)} left
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  )
}
