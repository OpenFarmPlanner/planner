"""Let crop saves skip planting-plan reconciliation while a new project has no plans."""

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar

_plan_free_project_id: ContextVar[int | None] = ContextVar('plan_free_project', default=None)


@contextmanager
def seeding_before_plans(project_id: int) -> Iterator[None]:
    """Declare that ``project_id`` has no planting plan for the duration of the block.

    Only for seeding a project inside the transaction that emptied or created
    it, with no plan created inside the block: crop saves then do not look for
    plans whose dates, recorded bed starts or harvest tasks they would change.
    """
    from farm.models import PlantingPlan

    if PlantingPlan.objects.filter(project_id=project_id).exists():
        raise ValueError('The project already has planting plans.')
    token = _plan_free_project_id.set(project_id)
    try:
        yield
    finally:
        _plan_free_project_id.reset(token)


def is_plan_free(project_id: int | None) -> bool:
    """Whether the current block declared that the project has no planting plans."""
    return project_id is not None and _plan_free_project_id.get() == project_id
