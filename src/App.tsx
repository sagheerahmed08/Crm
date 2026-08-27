import { HashRouter, Routes, Route } from "react-router-dom"

import { AppLayout } from "@/components/layout/app-layout"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DashboardPage } from "@/pages/dashboard-page"
import { CustomersPage } from "@/pages/customers-page"
import { CustomerDetailPage } from "@/pages/customer-detail-page"
import { DeletedCustomersPage } from "@/pages/deleted-customers-page"
import { FinancePage } from "@/pages/finance-page"
import { FinanceAccountDetailPage } from "@/pages/finance-account-detail-page"
import { TodaysCollectionPage } from "@/pages/todays-collection-page"
import { PaymentsPage } from "@/pages/payments-page"
import { DueOverduePage } from "@/pages/due-overdue-page"
import { ReceiptsPage } from "@/pages/receipts-page"
import { ReportsPage } from "@/pages/reports-page"
import { RemindersPage } from "@/pages/reminders-page"
import { SettingsPage } from "@/pages/settings-page"

function App() {
  return (
    <TooltipProvider>
      <HashRouter>
        <Routes>
          <Route element={<AppLayout />}>
            <Route index element={<DashboardPage />} />
            <Route path="customers" element={<CustomersPage />} />
            <Route path="customers/deleted" element={<DeletedCustomersPage />} />
            <Route path="customers/:id" element={<CustomerDetailPage />} />
            <Route path="finance" element={<FinancePage />} />
            <Route path="finance/:id" element={<FinanceAccountDetailPage />} />
            <Route path="today" element={<TodaysCollectionPage />} />
            <Route path="payments" element={<PaymentsPage />} />
            <Route path="due" element={<DueOverduePage />} />
            <Route path="receipts" element={<ReceiptsPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route path="reminders" element={<RemindersPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
        </Routes>
        <Toaster />
      </HashRouter>
    </TooltipProvider>
  )
}

export default App
