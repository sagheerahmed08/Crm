export type Customer = {
  id: number
  customer_code: string
  name: string
  phone: string | null
  whatsapp_phone: string | null
  alternate_phone: string | null
  address: string | null
  occupation: string | null
  photo_path: string | null
  notes: string | null
  is_active: boolean
  created_at: string
  updated_at: string
}

export type CustomerReference = {
  id: number
  customer_id: number
  name: string
  relation: string | null
  phone: string | null
  address: string | null
  created_at: string
}

export type CustomerReferenceInput = {
  customer_id: number
  name: string
  relation: string | null
  phone: string | null
  address: string | null
}

export type CustomerDocument = {
  id: number
  customer_id: number
  doc_type: string
  file_path: string
  notes: string | null
  created_at: string
}

export type CustomerListItem = {
  id: number
  customer_code: string
  name: string
  phone: string | null
  whatsapp_phone: string | null
  alternate_phone: string | null
  address: string | null
  occupation: string | null
  notes: string | null
  is_active: boolean
  active_finance_count: number
  total_outstanding: number
}

export type CustomerInput = {
  name: string
  phone: string | null
  whatsapp_phone: string | null
  alternate_phone: string | null
  address: string | null
  occupation: string | null
  notes: string | null
}

export type CollectionFrequency = "daily" | "weekly" | "monthly"

export type FinanceStatus = "active" | "completed" | "overdue" | "closed"

export type FinanceAccount = {
  id: number
  finance_code: string
  customer_id: number
  principal_amount: number
  interest_amount: number
  collection_frequency: CollectionFrequency
  collection_day: number | null
  installment_amount: number
  start_date: string
  expected_completion_date: string | null
  status: FinanceStatus
  notes: string | null
  created_at: string
  updated_at: string
}

export type FinanceAccountListItem = {
  id: number
  finance_code: string
  customer_id: number
  customer_name: string
  customer_code: string
  collection_frequency: CollectionFrequency
  collection_day: number | null
  installment_amount: number
  payment_count: number
  start_date: string
  expected_completion_date: string | null
  notes: string | null
  status: FinanceStatus
  principal_amount: number
  total_payable: number
  interest_amount: number
  amount_collected: number
  outstanding_balance: number
}

export type FinancePeriod = "day" | "week" | "month"

export type FinancePeriodRow = {
  finance_account_id: number
  finance_code: string
  customer_name: string
  collection_frequency: CollectionFrequency
  installment_amount: number
  payment_count: number
  status: FinanceStatus
  total_payable: number
  interest_amount: number
  outstanding_balance: number
  period_collected: number
}

// expected_completion_date drives the payment count (days/weeks/months
// between start and completion), so it's required, not optional. collection_day
// is the chosen weekday (0=Monday..6=Sunday) for weekly accounts or
// day-of-month (1-31) for monthly accounts — unused (null) for daily.
export type FinanceAccountInput = {
  customer_id: number
  principal_amount: number
  interest_amount: number
  collection_frequency: CollectionFrequency
  collection_day: number | null
  collection_amount: number | null
  start_date: string
  expected_completion_date: string
  notes: string | null
}

export type PaymentType = "full" | "partial" | "extra" | "advance" | "reversal"

export type PaymentMode = "cash" | "upi" | "bank_transfer"

export type Payment = {
  id: number
  payment_code: string
  finance_account_id: number
  payment_schedule_id: number | null
  amount: number
  payment_type: PaymentType
  payment_mode: PaymentMode
  reverses_payment_id: number | null
  payment_date: string
  collected_at: string
  notes: string | null
  created_at: string
}

export type LedgerEntry = {
  id: number
  payment_code: string
  finance_account_id: number
  finance_code: string
  customer_id: number
  customer_name: string
  amount: number
  payment_type: PaymentType
  payment_mode: PaymentMode
  reverses_payment_id: number | null
  payment_date: string
  collected_at: string
  notes: string | null
  previous_balance: number
  new_balance: number
}

export type PaymentInput = {
  finance_account_id: number
  payment_schedule_id: number | null
  amount: number
  payment_type: PaymentType
  payment_mode: PaymentMode
  payment_date: string
  notes: string | null
}

export type PaymentUpdateInput = {
  id: number
  amount: number
  payment_type: PaymentType
  payment_mode: PaymentMode
  payment_date: string
  notes: string | null
}

export type TodaysCollectionItem = {
  schedule_id: number
  finance_account_id: number
  finance_code: string
  customer_id: number
  customer_name: string
  customer_phone: string | null
  collection_frequency: CollectionFrequency
  total_payable: number
  expected_amount: number
  collected_amount: number
  outstanding_balance: number
  installment_amount: number
}

export type TodaysCollectionSummary = {
  date: string
  expected: number
  collected: number
  pending: number
  pending_count: number
  progress_percent: number
  items: TodaysCollectionItem[]
}

export type MissedAccount = {
  finance_account_id: number
  finance_code: string
  customer_id: number
  customer_name: string
  customer_phone: string | null
  oldest_due_date: string
  missed_amount: number
  missed_count: number
  days_overdue: number
  oldest_schedule_id: number
  oldest_row_outstanding: number
  outstanding_balance: number
  installment_amount: number
}

export type DueOverdueSummary = {
  date: string
  due_today_count: number
  pending_today_count: number
  overdue_1_3_count: number
  overdue_4_7_count: number
  overdue_8_plus_count: number
  total_overdue_count: number
  accounts: MissedAccount[]
}

export type RecentPayment = {
  id: number
  payment_code: string
  customer_name: string
  finance_code: string
  amount: number
  payment_mode: PaymentMode
  payment_date: string
  collected_at: string
}

export type NearingCompletionAccount = {
  finance_account_id: number
  finance_code: string
  customer_name: string
  customer_phone: string | null
  outstanding_balance: number
  installment_amount: number
}

export type DailyCollectionPoint = {
  date: string
  amount: number
}

export type DashboardSummary = {
  total_customers: number
  active_finance_accounts: number
  total_amount_financed: number
  total_amount_collected: number
  total_outstanding: number
  todays_expected_collection: number
  todays_collection: number
  todays_pending: number
  overdue_amount: number
  interest_profit: number
  recent_payments: RecentPayment[]
  overdue_customers: MissedAccount[]
  nearing_completion: NearingCompletionAccount[]
  daily_collection_trend: DailyCollectionPoint[]
}

export type CompanySettings = {
  company_name: string | null
  company_address: string | null
  company_phone: string | null
  company_logo_path: string | null
}

export type BackupSettings = {
  backup_folder: string | null
  auto_backup_enabled: boolean
  auto_backup_interval_days: number
  last_backup_at: string | null
}

export type BackupSettingsInput = {
  backup_folder: string | null
  auto_backup_enabled: boolean
  auto_backup_interval_days: number
}

export type ReceiptDetail = {
  id: number
  receipt_code: string
  payment_id: number
  payment_code: string
  customer_id: number
  customer_name: string
  customer_phone: string | null
  finance_account_id: number
  finance_code: string
  previous_balance: number
  amount_received: number
  remaining_balance: number
  payment_mode: PaymentMode
  payment_date: string
  collected_at: string
  printed_at: string | null
  created_at: string
}

export type CompletedAccount = {
  finance_account_id: number
  finance_code: string
  customer_name: string
  customer_phone: string | null
  total_payable: number
  completed_at: string
}

export type ReminderStatus = "pending" | "sent" | "dismissed"

export type ManualReminder = {
  id: number
  customer_id: number
  customer_name: string
  customer_phone: string | null
  finance_account_id: number | null
  message: string
  status: ReminderStatus
  scheduled_for: string | null
  sent_at: string | null
  created_at: string
}

export type ManualReminderInput = {
  customer_id: number
  finance_account_id: number | null
  message: string
  scheduled_for: string | null
}

export type RemindersFeed = {
  today_unpaid: TodaysCollectionItem[]
  missed_3_plus: MissedAccount[]
  missed_7_plus: MissedAccount[]
  nearing_completion: NearingCompletionAccount[]
  recently_completed: CompletedAccount[]
  manual_reminders: ManualReminder[]
}

export type ProfileEntry = {
  id: string
  name: string
}

export type ProfilesInfo = {
  active_id: string
  profiles: ProfileEntry[]
}
