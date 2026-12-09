"""Guard rails on how much data one project or account can create (#2379).

The ceilings sit far above any real use. They bound abuse and storage growth;
they are not plan limits. Values come from settings, so operators can raise
them without a deploy. Details:
docs/account-trust-levels.md#data-growth-guard-rails.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from django.conf import settings
from rest_framework.exceptions import APIException

if TYPE_CHECKING:
    from django.contrib.auth.models import AbstractBaseUser

CROP_LIMIT_CODE = 'project_crop_limit_reached'
PROJECT_LIMIT_CODE = 'user_project_limit_reached'


class DataCeilingReached(APIException):
    """A write would take a project or account past its ceiling.

    The request is refused as a whole: DRF rolls back the request transaction,
    so an import that crosses the ceiling leaves no rows behind.
    """

    status_code = 409

    def __init__(self, *, code: str, detail: str, limit: int) -> None:
        super().__init__({'code': code, 'detail': detail})
        self.limit = limit


def crop_limit() -> int:
    return settings.MAX_CROPS_PER_PROJECT


def project_limit() -> int:
    return settings.MAX_PROJECTS_PER_USER


def project_crop_count(project_id: int) -> int:
    from farm.models import Crop

    return Crop.objects.filter(project_id=project_id).count()


def crop_capacity(project_id: int) -> dict[str, int]:
    """The project's crop ceiling and how many crops it can still take."""
    limit = crop_limit()
    return {'limit': limit, 'available': max(0, limit - project_crop_count(project_id))}


def ensure_crop_capacity(project_id: int, adding: int = 1) -> None:
    """Refuse `adding` new crops when they would exceed the project's ceiling."""
    if adding <= 0:
        return
    limit = crop_limit()
    if project_crop_count(project_id) + adding > limit:
        raise DataCeilingReached(
            code=CROP_LIMIT_CODE,
            detail=f'This project has reached its limit of {limit} crops.',
            limit=limit,
        )


def administered_project_count(user: AbstractBaseUser) -> int:
    """Active projects the account administers, which includes every project it created."""
    from farm.models import ProjectMembership

    return ProjectMembership.objects.filter(
        user=user,
        role=ProjectMembership.ROLE_ADMIN,
        project__deleted_at__isnull=True,
    ).count()


def ensure_project_capacity(user: AbstractBaseUser) -> None:
    """Refuse a new project when the account already administers its ceiling of projects."""
    limit = project_limit()
    if administered_project_count(user) >= limit:
        raise DataCeilingReached(
            code=PROJECT_LIMIT_CODE,
            detail=f'This account has reached its limit of {limit} projects.',
            limit=limit,
        )
