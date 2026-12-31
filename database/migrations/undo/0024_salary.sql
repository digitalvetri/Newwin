-- Undo of 0024. Salaries, advances and pay slips are lost. The Salary expenses that were made stay, as expenses are never deleted.
DROP TABLE salary_lines, salary_months, salary_changes, salary_advances, salary_rates;
