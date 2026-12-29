# Progress

**Working:** sign-in, families, invitations, roles, private personal space, accounts, cards, income, expenses, transfers, reversals, allotments to members, monthly plan, savings pots, EMIs and committees (view, and pay from the monthly plan), import, light and dark modes.

**Not built yet**
- Phase 1: two-step sign-in for admins, biometric unlock, password reset, profile editing, permission editing in the app (the server supports it)
- Phase 2: family money held in a member's own account, money requests and approval limits, sharing personal totals
- Phase 3: budgets by category, salary allocation
- Phase 4: loan interest and principal, card statements, adding EMIs and committees in the app, reminders
- Phase 5: shopping lists, recurring entries, receipt photos
- Phase 6: more charts, filters and reports
- Phase 7: security audit, automatic backups, store builds

`database-design.sql` is the first design, for PostgreSQL. The app now stores its data in MongoDB, and `apps/api/src/schema.ts` holds what is built. The money and privacy rules are the same.
