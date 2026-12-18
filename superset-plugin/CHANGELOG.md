# Changelog

## 1.0.0 (18 December 2026)

First release, for Superset 6.1.0.
- Chart "Incident Lens": incident intervals where an endpoint's error ratio is above a threshold, with request and error counts, peak bucket, endpoint status and a timeline per endpoint.
- Controls: time column and grain, endpoint column(s), request and error metrics, filters, row limit, threshold and minimum requests per bucket. The last two redraw without a new query.
- Clicking an endpoint cross-filters the dashboard; clicking it again clears the filter.
- Compact layout below 560 px of chart width.
- Time grains: fixed lengths (seconds to weeks, also Superset's anchored week grains) and calendar months, quarters and years, whose buckets end on the same day of the next period in UTC.
- Notices for a missing setting (including the time grain), an empty range, a result cut by the row limit, and "Not judged" when no bucket has the minimum number of requests.
- Shows "Developed by Can Arda Yetiş".
