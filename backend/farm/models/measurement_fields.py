"""Model field for measurements stored finer than their metric notation."""

from decimal import Decimal
from typing import Any

from django.db import models
from django.db.backends.base.base import BaseDatabaseWrapper

from farm.measurements import trim_measurement


class MeasurementDecimalField(models.DecimalField):
    """A decimal column that reads back in its metric notation (docs/units.md).

    ``decimal_places`` is what the column stores, ``metric_places`` what a loaded
    value shows at least: 12.5 m² reads as ``12.50`` although ten places are
    stored, so API, history and export output do not depend on the column's scale.
    """

    def __init__(self, *args: Any, metric_places: int, **kwargs: Any) -> None:
        self.metric_places = metric_places
        super().__init__(*args, **kwargs)

    def deconstruct(self) -> tuple[str, str, list[Any], dict[str, Any]]:
        name, path, args, kwargs = super().deconstruct()
        return name, path, args, {**kwargs, 'metric_places': self.metric_places}

    def from_db_value(
        self, value: Decimal | None, expression: Any, connection: BaseDatabaseWrapper,
    ) -> Decimal | None:
        return None if value is None else trim_measurement(value, self.metric_places)
