"""Creates the Superset objects for the demo, once per fresh volume and again after changes:
the SQLite connection, the `requests` dataset, three charts and the "Incident Lens" dashboard.

Run inside the Superset container: python /app/incident-lens/provision.py
Objects are found by name and updated, so running it twice changes nothing.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import loader  # noqa: E402  (creates the table, so the dataset can read its columns)

DATABASE_NAME = "Tasks API requests"
DASHBOARD_SLUG = "incident-lens"
DASHBOARD_TITLE = "Incident Lens · Tasks API"
TIME_RANGE = 'DATEADD(DATETIME("now"), -30, minute) : now'
ADMIN = os.environ.get("ADMIN_USERNAME", "admin")


def time_filter():
    return {
        "clause": "WHERE",
        "subject": "ts",
        "operator": "TEMPORAL_RANGE",
        "comparator": TIME_RANGE,
        "expressionType": "SIMPLE",
    }


def chart_specs(table_id: int) -> list[dict]:
    ds = f"{table_id}__table"
    return [
        {
            "name": "Incident Lens · error ratio incidents",
            "viz_type": "incident_lens",
            "params": {
                "datasource": ds,
                "viz_type": "incident_lens",
                "x_axis": "ts",
                "time_grain_sqla": "PT30S",
                "groupby": ["endpoint"],
                "requests_metric": "requests",
                "errors_metric": "errors",
                "adhoc_filters": [time_filter()],
                "row_limit": 10000,
                "error_threshold": "0.05",
                "min_requests": "5",
            },
        },
        {
            "name": "Failed requests per 30 s by endpoint",
            "viz_type": "echarts_timeseries_bar",
            "params": {
                "datasource": ds,
                "viz_type": "echarts_timeseries_bar",
                "x_axis": "ts",
                "time_grain_sqla": "PT30S",
                "metrics": ["errors"],
                "groupby": ["endpoint"],
                "adhoc_filters": [time_filter()],
                "row_limit": 10000,
                "stack": "Stack",
                "show_legend": True,
                "rich_tooltip": True,
                "y_axis_title": "failed requests",
                "x_axis_time_format": "%H:%M",
                "tooltipTimeFormat": "%H:%M:%S",
            },
        },
        {
            "name": "Latest failed requests",
            "viz_type": "table",
            "params": {
                "datasource": ds,
                "viz_type": "table",
                "query_mode": "raw",
                "all_columns": ["ts", "endpoint", "status", "duration_ms", "injected"],
                "order_by_cols": ['["ts", false]'],
                "adhoc_filters": [
                    time_filter(),
                    {
                        "clause": "WHERE",
                        "subject": "is_error",
                        "operator": "==",
                        "comparator": 1,
                        "expressionType": "SIMPLE",
                    },
                ],
                "row_limit": 50,
                "server_pagination": False,
            },
        },
    ]


def position(charts: list) -> dict:
    """Incident Lens across the top, the bar chart and the table below it."""
    pos = {
        "DASHBOARD_VERSION_KEY": "v2",
        "ROOT_ID": {"type": "ROOT", "id": "ROOT_ID", "children": ["GRID_ID"]},
        "GRID_ID": {"type": "GRID", "id": "GRID_ID", "children": ["ROW-1", "ROW-2"], "parents": ["ROOT_ID"]},
        "HEADER_ID": {"id": "HEADER_ID", "type": "HEADER", "meta": {"text": DASHBOARD_TITLE}},
    }
    rows = {"ROW-1": [(charts[0], 12, 80)], "ROW-2": [(charts[1], 7, 50), (charts[2], 5, 50)]}
    for row_id, items in rows.items():
        pos[row_id] = {
            "type": "ROW",
            "id": row_id,
            "children": [],
            "parents": ["ROOT_ID", "GRID_ID"],
            "meta": {"background": "BACKGROUND_TRANSPARENT"},
        }
        for slc, width, height in items:
            cid = f"CHART-{slc.id}"
            pos[row_id]["children"].append(cid)
            pos[cid] = {
                "type": "CHART",
                "id": cid,
                "children": [],
                "parents": ["ROOT_ID", "GRID_ID", row_id],
                "meta": {
                    "width": width,
                    "height": height,
                    "chartId": slc.id,
                    "uuid": str(slc.uuid),
                    "sliceName": slc.slice_name,
                },
            }
    return pos


def main() -> None:
    loader.connect().close()

    from superset.app import create_app

    app = create_app()
    with app.app_context():
        from superset import db, security_manager
        from superset.connectors.sqla.models import SqlaTable, SqlMetric
        from superset.models.core import Database
        from superset.models.dashboard import Dashboard
        from superset.models.slice import Slice

        owner = security_manager.find_user(username=ADMIN)

        database = db.session.query(Database).filter_by(database_name=DATABASE_NAME).first()
        if not database:
            database = Database(database_name=DATABASE_NAME)
            db.session.add(database)
        database.set_sqlalchemy_uri(f"sqlite:///{loader.DB_PATH}")
        database.expose_in_sqllab = True
        db.session.flush()

        table = db.session.query(SqlaTable).filter_by(table_name="requests", database_id=database.id).first()
        if not table:
            table = SqlaTable(table_name="requests", database=database)
            db.session.add(table)
        table.database = database
        table.main_dttm_col = "ts"
        table.description = "One row per Tasks API request, copied from the proxy's request history by loader.py."
        table.fetch_metadata()
        for col in table.columns:
            col.is_dttm = col.column_name == "ts"
            # Explore offers only groupby columns for the X-axis, so the time column must be one.
            col.groupby = col.column_name not in ("time_ms", "seq", "duration_ms")
            col.filterable = True
        wanted = {
            "requests": ("COUNT(*)", "Requests"),
            "errors": ("SUM(is_error)", "Failed requests (HTTP 5xx)"),
            "error_ratio": ("1.0 * SUM(is_error) / COUNT(*)", "Error ratio"),
            "avg_duration_ms": ("AVG(duration_ms)", "Average duration (ms)"),
        }
        have = {m.metric_name: m for m in table.metrics}
        for name, (expr, label) in wanted.items():
            m = have.get(name) or SqlMetric(metric_name=name)
            m.expression, m.verbose_name = expr, label
            if name not in have:
                table.metrics.append(m)
        if owner and owner not in table.owners:
            table.owners.append(owner)
        db.session.flush()

        slices = []
        for spec in chart_specs(table.id):
            slc = db.session.query(Slice).filter_by(slice_name=spec["name"]).first() or Slice(slice_name=spec["name"])
            slc.viz_type = spec["viz_type"]
            slc.datasource_type = "table"
            slc.datasource_id = table.id
            slc.params = json.dumps(spec["params"])
            if owner and owner not in slc.owners:
                slc.owners.append(owner)
            db.session.add(slc)
            slices.append(slc)
        db.session.flush()

        dash = db.session.query(Dashboard).filter_by(slug=DASHBOARD_SLUG).first() or Dashboard(slug=DASHBOARD_SLUG)
        dash.dashboard_title = DASHBOARD_TITLE
        dash.published = True
        dash.slices = slices
        dash.position_json = json.dumps(position(slices))
        dash.json_metadata = json.dumps(
            {
                "refresh_frequency": 10,
                "cross_filters_enabled": True,
                "color_scheme": "supersetColors",
                "native_filter_configuration": [],
                "timed_refresh_immune_slices": [],
                "expanded_slices": {},
                "default_filters": "{}",
            }
        )
        if owner and owner not in dash.owners:
            dash.owners.append(owner)
        db.session.add(dash)
        db.session.commit()
        print(
            f"provision: database {database.id}, dataset {table.id} with {len(table.columns)} columns, "
            f"charts {[s.id for s in slices]}, dashboard /superset/dashboard/{DASHBOARD_SLUG}/",
            flush=True,
        )


if __name__ == "__main__":
    main()
