# Tasks API Events

Every request that reaches the Tasks API passes a proxy, which keeps a history in memory. This data source reads it.

| Query type    | Transport | Returns                                                          |
| ------------- | --------- | ---------------------------------------------------------------- |
| Time series   | REST      | One number per time step, for example requests/s or p95 duration |
| Request table | REST      | One row per request                                              |
| Live stream   | WebSocket | Recent requests, then new ones as they happen                    |

- **Filters** combine. Methods and routes accept several values and dashboard variables such as `$route`.
- **Status** accepts a class (`5xx`) or a code (`404`).
- **Error ratio** needs every status, so it cannot be combined with a status filter or grouping.
- A step without requests is 0 for counts, and empty for ratios and durations.
- The history starts when the proxy starts. If the time range begins earlier, the panel shows a notice.
