-- Loan installments deducted on every payslip, like the SSS / Pag-IBIG /
-- PhilHealth contributions: SSS Salary Loan, SSS Calamity Loan, Pag-IBIG
-- Salary Loan, Pag-IBIG Calamity Loan (₱ per pay run, entered per worker in
-- the Payroll sheet or the Employees form). 0 = no loan.

alter table public.employees
  add column if not exists sss_salary_loan      numeric not null default 0,
  add column if not exists sss_calamity_loan    numeric not null default 0,
  add column if not exists pagibig_salary_loan  numeric not null default 0,
  add column if not exists pagibig_calamity_loan numeric not null default 0;
