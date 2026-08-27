import {
  LayoutDashboard,
  Users,
  Landmark,
  CalendarCheck,
  Receipt,
  AlertTriangle,
  FileText,
  BarChart3,
  Bell,
  Settings,
  type LucideIcon,
} from "lucide-react"

export type NavItem = {
  title: string
  url: string
  icon: LucideIcon
}

export const navItems: NavItem[] = [
  { title: "Dashboard", url: "/", icon: LayoutDashboard },
  { title: "Customers", url: "/customers", icon: Users },
  { title: "Finance", url: "/finance", icon: Landmark },
  { title: "Today's Collection", url: "/today", icon: CalendarCheck },
  { title: "Payments", url: "/payments", icon: Receipt },
  { title: "Due / Overdue", url: "/due", icon: AlertTriangle },
  { title: "Receipts", url: "/receipts", icon: FileText },
  { title: "Reports", url: "/reports", icon: BarChart3 },
  { title: "Reminders", url: "/reminders", icon: Bell },
  { title: "Settings", url: "/settings", icon: Settings },
]
