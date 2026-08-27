import type { LucideIcon } from "lucide-react"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { VALUE_TONE_CLASS, type ValueTone } from "@/lib/value-tone"
import { cn } from "@/lib/utils"

export function StatCard({
  label,
  value,
  icon: Icon,
  tone = "neutral",
  className,
}: {
  label: string
  value: string
  icon?: LucideIcon
  tone?: ValueTone
  className?: string
}) {
  const toneClass = VALUE_TONE_CLASS[tone]

  return (
    <Card className={cn(className)}>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {label}
        </CardTitle>
        {Icon ? (
          <Icon className={cn("size-4 text-muted-foreground", toneClass)} />
        ) : null}
      </CardHeader>
      <CardContent>
        <div className={cn("text-2xl font-semibold", toneClass)}>{value}</div>
      </CardContent>
    </Card>
  )
}
