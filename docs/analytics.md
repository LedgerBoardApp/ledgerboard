# Analytics definitions

Choose **Analytics** on the board. **Overview** always uses all current tickets and shows
completion progress, each configured column, workload by person (including unassigned tickets)
and open P1 tickets. Choose a chart to see its exact tickets with removable filters.

**Reports** has date, search, column, priority, label and person filters. **More** offers
**Download the numbers** and **Show people's names**. The export is local JSON; it contains
filtered, aggregate data and metric definitions, not the board's text.

| Measure | Meaning |
| --- | --- |
| Work in progress | Current tickets outside the configured completion column. |
| Finished work | Recorded arrivals in the configured completion column during the selected period. |
| Throughput | Finished tickets grouped by day, week or month, with the preceding equivalent period for comparison. |
| Net work | Tickets created minus tickets finished in the selected period. |
| Reopened | Tickets moved out of the completion column after finishing. |
| Lead time | Recorded creation to first recorded completion. Baselines are excluded. |
| Cycle time | First recorded move to the active column to first recorded completion. Baselines are excluded. |
| Time in a column | Only intervals with a recorded, non-baseline entry and exit. |
| Age | Time since the latest recorded entry into the current column. A baseline is a lower bound, not a start date. |
| Checks | Aging, unassigned tickets, duplicate-looking titles, missing descriptions, stale activity and inconsistent history. |
| Forecast | A cautious range from observed completion throughput, not a promised date. It needs at least 14 days and five recorded completions. |

Existing boards begin with honest baseline observations. LedgerBoard does not invent old
creation or completion dates. Reports use the board's configured time zone; a new browser board
uses the computer's time zone. Choose **How this is counted** to see the definitions in the app.
