"""Aggregated, privacy-minimal project engagement metrics for the admin.

Every value here is derived from existing timestamps, human-attributed revision
history, and existing relations on farm data. The dashboard never reads or
stores per-user behavioral data (clicks, views, sessions, navigation); adding
such tracking needs a separate privacy review first, see the README section
"Aggregated Usage Insight and Privacy".
"""

import statistics
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any

from allauth.socialaccount.models import SocialAccount
from django.contrib.auth import get_user_model
from django.db.models import Count, Exists, F, Max, Min, Model, OuterRef, Q, QuerySet, Sum
from django.utils import timezone
from django.utils.translation import gettext as _

from accounts.models import GuestDemoSession, GuestDemoUsageDay
from accounts.social_linking import PROVIDER_NAMES
from farm.history.project_restore import CHECKPOINT_KEY
from farm.models import (
    Bed,
    BedLayout,
    Crop,
    CropSupplierData,
    EntityRevision,
    Feedback,
    Field,
    FieldLayout,
    Location,
    NoteAttachment,
    PlantingPlan,
    Project,
    ProjectMembership,
    PublicCrop,
    PublicCropDiscussionComment,
    PublicCropRevision,
    Season,
    SeasonPattern,
    SeedPackage,
    Supplier,
    Task,
)
from farm.services.demo_project import DEMO_PROJECT_DESCRIPTIONS, demo_project_used_filter

ENGAGEMENT_MODELS = (
    Supplier,
    Crop,
    CropSupplierData,
    SeedPackage,
    Location,
    Field,
    Bed,
    BedLayout,
    FieldLayout,
    PlantingPlan,
    Task,
    NoteAttachment,
)

INTERNAL_VERSION_KEY = '_project_version_internal'

STATUS_ACTIVE = 'Aktiv'
STATUS_QUIET = 'Ruhig'
STATUS_INACTIVE = 'Inaktiv'
STATUS_CREATED_ONLY = 'Nur angelegt'

STATUS_ACTIVE_KEY = 'active'
STATUS_QUIET_KEY = 'quiet'
STATUS_INACTIVE_KEY = 'inactive'
STATUS_CREATED_ONLY_KEY = 'created_only'

STATUS_LABELS: dict[str, str] = {
    STATUS_ACTIVE_KEY: STATUS_ACTIVE,
    STATUS_QUIET_KEY: STATUS_QUIET,
    STATUS_INACTIVE_KEY: STATUS_INACTIVE,
    STATUS_CREATED_ONLY_KEY: STATUS_CREATED_ONLY,
}
STATUS_SORT_RANK: dict[str, int] = {
    STATUS_ACTIVE: 0,
    STATUS_QUIET: 1,
    STATUS_INACTIVE: 2,
    STATUS_CREATED_ONLY: 3,
}

# A project counts as activated once it owns its first planting plan;
# the default location created alongside a new project does not count.
ACTIVATION_MODELS = (PlantingPlan,)


def human_entity_revision_filter() -> Q:
    """Return the `EntityRevision` filter matching reliable human changes.

    Accepts either an actor account or a legacy non-empty `user_name`, excludes
    restore checkpoints and internal bookkeeping snapshots, and ignores
    revisions written while seeding a demo project.
    """
    return (
        (Q(actor_account__isnull=False) | ~Q(user_name=''))
        & ~Q(snapshot__has_key=CHECKPOINT_KEY)
        & ~Q(snapshot__has_key=INTERNAL_VERSION_KEY)
        & (Q(project__demo_seeded_at__isnull=True) | Q(created_at__gt=F('project__demo_seeded_at')))
    )


def _model_key(model: type[Model]) -> str:
    """Return the stable lowercase key a model's aggregates are stored under."""
    return model._meta.model_name or model.__name__.lower()


@dataclass(frozen=True)
class Share:
    """A count together with the population it is a share of."""

    count: int
    total: int

    @property
    def percent(self) -> float:
        """Return the share in percent, rounded to one decimal."""
        if self.total == 0:
            return 0.0
        return round(100 * self.count / self.total, 1)


@dataclass(frozen=True)
class SsoProviderCount:
    """Number of distinct users with an identity of one provider linked."""

    label: str
    users: int


@dataclass(frozen=True)
class SsoAdoption:
    """Linked external login identities among registered users.

    These are linked sign-in methods, not sign-in events. A user can appear
    under several providers, so provider counts may add up to more than
    `linked.count`.
    """

    linked: Share
    providers: tuple[SsoProviderCount, ...]

    @property
    def unlinked(self) -> int:
        """Return the number of users without any linked identity."""
        return self.linked.total - self.linked.count


@dataclass(frozen=True)
class DemoUsagePeriod:
    """Demo usage and conversion to real usage in one time window.

    `guest_*` counts the public, anonymous guest demo; `created`, `used`, and
    `converted_to_own_project` count demo projects loaded into a regular
    account (onboarding or the project switcher).
    """

    guest_started: int
    guest_used: int
    created: int
    used: int
    converted_to_own_project: Share


@dataclass(frozen=True)
class DemoUsageSummary:
    """Demo-usage metrics broken down into the three windows the admin shows."""

    last_7_days: DemoUsagePeriod
    last_30_days: DemoUsagePeriod
    all_time: DemoUsagePeriod


@dataclass
class ProjectEngagement:
    """Aggregated engagement values for one project."""

    project: Project
    as_of: datetime = field(default_factory=timezone.now)
    parcel_area: Decimal | None = None
    parcels_with_area: int = 0
    last_active: datetime | None = None
    last_active_unknown: bool = False
    created_last_7_days: int = 0
    created_last_30_days: int = 0
    active_users_last_30_days: int = 0
    member_count: int = 0
    feedback_count: int = 0
    season_count: int = 0
    object_counts: dict[str, int] = field(default_factory=dict)
    first_created: dict[str, datetime] = field(default_factory=dict)
    latest_created: dict[str, datetime] = field(default_factory=dict)

    def count_of(self, model: type[Model]) -> int:
        """Return how many rows of `model` this project owns."""
        return self.object_counts.get(_model_key(model), 0)

    @property
    def location_count(self) -> int:
        return self.count_of(Location)

    @property
    def field_count(self) -> int:
        return self.count_of(Field)

    @property
    def bed_count(self) -> int:
        return self.count_of(Bed)

    @property
    def crop_count(self) -> int:
        return self.count_of(Crop)

    @property
    def planting_plan_count(self) -> int:
        return self.count_of(PlantingPlan)

    @property
    def image_count(self) -> int:
        return self.count_of(NoteAttachment)

    @property
    def parcel_area_is_partial(self) -> bool:
        return 0 < self.parcels_with_area < self.field_count

    @property
    def parcel_area_display(self) -> Decimal | None:
        if self.parcel_area is not None and self.parcel_area >= 10_000:
            return self.parcel_area / 10_000
        return self.parcel_area

    @property
    def parcel_area_unit(self) -> str:
        return 'ha' if self.parcel_area is not None and self.parcel_area >= 10_000 else 'm²'

    @property
    def activated_at(self) -> datetime | None:
        """Return when this project created its first planting plan."""
        timestamps = [
            self.first_created[_model_key(model)]
            for model in ACTIVATION_MODELS
            if _model_key(model) in self.first_created
        ]
        return min(timestamps) if timestamps else None

    @property
    def days_to_activation(self) -> int | None:
        """Return the days between project creation and its first planting plan."""
        activated_at = self.activated_at
        if activated_at is None:
            return None
        return max((activated_at - self.project.created_at).days, 0)

    @property
    def status_key(self) -> str:
        """Return the stable URL filter key matching `self.status`."""
        if self.last_active is None:
            return STATUS_INACTIVE_KEY if self.last_active_unknown else STATUS_CREATED_ONLY_KEY
        if self.last_active >= self.as_of - timedelta(days=7):
            return STATUS_ACTIVE_KEY
        if self.last_active >= self.as_of - timedelta(days=30):
            return STATUS_QUIET_KEY
        return STATUS_INACTIVE_KEY

    @property
    def status(self) -> str:
        """Return the German activity label for this project."""
        return STATUS_LABELS[self.status_key]

    @property
    def last_active_relative(self) -> str | None:
        """Return a short relative German label for `last_active`, or `None` when absent."""
        if self.last_active is None:
            return None
        today = timezone.localtime(self.as_of).date()
        active_day = timezone.localtime(self.last_active).date()
        delta_days = (today - active_day).days
        if delta_days <= 0:
            return _('heute')
        if delta_days == 1:
            return _('gestern')
        return _('vor %(days)s Tagen') % {'days': delta_days}


# Sort keys the "Projekte" usage table can be ordered by, keyed by the same
# name the admin view accepts in its `?o=` query parameter. Each key returns a
# `(is_missing, value)` tuple so rows without a value (e.g. `last_active` of
# `None`) sort consistently without comparing `None` to a real value.
PROJECT_SORT_FIELDS: dict[str, Callable[['ProjectEngagement'], Any]] = {
    'name': lambda row: (False, row.project.name.casefold()),
    'created_at': lambda row: (False, row.project.created_at),
    'last_active': lambda row: (row.last_active is None, row.last_active or datetime.min),
    'created_last_7_days': lambda row: (False, row.created_last_7_days),
    'created_last_30_days': lambda row: (False, row.created_last_30_days),
    'parcel_area': lambda row: (row.parcel_area is None, row.parcel_area or Decimal(0)),
    'planting_plan_count': lambda row: (False, row.planting_plan_count),
    'member_count': lambda row: (False, row.member_count),
    'active_users_last_30_days': lambda row: (False, row.active_users_last_30_days),
    'status': lambda row: (False, STATUS_SORT_RANK.get(row.status, len(STATUS_SORT_RANK))),
}


def sort_project_rows(
    rows: list[ProjectEngagement],
    sort_key: str,
    *,
    descending: bool,
) -> list[ProjectEngagement]:
    """Sort project rows by one of `PROJECT_SORT_FIELDS`; unknown keys leave `rows` unchanged."""
    key_func = PROJECT_SORT_FIELDS.get(sort_key)
    if key_func is None:
        return rows
    if sort_key == 'status':
        return sorted(
            rows,
            key=lambda row: (
                -STATUS_SORT_RANK.get(row.status, len(STATUS_SORT_RANK))
                if descending
                else STATUS_SORT_RANK.get(row.status, len(STATUS_SORT_RANK)),
                -row.planting_plan_count,
                row.project.name.casefold(),
            ),
        )
    known = [row for row in rows if not key_func(row)[0]]
    unknown = [row for row in rows if key_func(row)[0]]
    return sorted(known, key=key_func, reverse=descending) + unknown


@dataclass(frozen=True)
class FeatureAdoption:
    """Share of projects that use a given feature at least once."""

    multiple_locations: Share
    planting_plan_photos: Share
    seed_packages: Share
    suppliers: Share
    tasks: Share
    feedback: Share


@dataclass(frozen=True)
class MonthlyGrowth:
    """New projects in one calendar month and how many of them got started."""

    month: date
    new_projects: int
    activated_projects: int
    median_days_to_activation: float | None

    @property
    def activation(self) -> Share:
        """Return the share of that month's projects that reached activation."""
        return Share(count=self.activated_projects, total=self.new_projects)


@dataclass(frozen=True)
class SeasonUsage:
    """How projects use the season feature."""

    average_seasons_per_project: float
    projects_with_pattern: Share


@dataclass(frozen=True)
class LayoutUsage:
    """How projects use the graphical bed and field layouts."""

    projects_with_bed_layout: Share
    projects_with_field_layout: Share
    projects_with_any_layout: Share


@dataclass(frozen=True)
class TaskUsage:
    """Aggregate task counts across all projects."""

    created: int
    completed: int

    @property
    def completion(self) -> Share:
        """Return the completed share of all created tasks."""
        return Share(count=self.completed, total=self.created)


@dataclass(frozen=True)
class PublicCropContribution:
    """Published public-library entries contributed by one project."""

    project_name: str | None
    published_count: int


@dataclass(frozen=True)
class CropLibraryEngagement:
    """Engagement with the shared public crop library."""

    contributions: list[PublicCropContribution]
    published_entries: int
    imported_crops: int
    self_entered_crops: int
    crops_with_pending_update: int
    discussion_comments: int
    revisions: int


@dataclass(frozen=True)
class ActivationFunnelStep:
    """One bar in the activation funnel."""

    key: str
    label: str
    share: Share


@dataclass(frozen=True)
class EngagementDashboard:
    """Complete dashboard result and its overall totals."""

    projects: list[ProjectEngagement]
    excluded_project_ids: set[int]
    total_projects: int
    active_projects_7_days: int
    active_projects_30_days: int
    total_users: int
    sso: SsoAdoption
    users_logged_in_30_days: int
    adoption: FeatureAdoption
    monthly_growth: list[MonthlyGrowth]
    season_usage: SeasonUsage
    layout_usage: LayoutUsage
    average_distinct_crops_per_project: float
    task_usage: TaskUsage
    projects_from_template: Share
    crop_library: CropLibraryEngagement
    hidden_projects_count: int
    show_all: bool
    as_of: datetime = field(default_factory=timezone.now)
    activation_funnel: tuple[ActivationFunnelStep, ...] = ()

    def active_projects_in_days(self, days: int) -> int:
        """Count projects with reliable human activity in the trailing window."""
        cutoff = self.as_of - timedelta(days=days)
        return sum(
            row.last_active is not None and row.last_active >= cutoff
            for row in self.projects
        )


def _update_last_active(row: ProjectEngagement, candidate: datetime | None) -> None:
    """Advance `row.last_active` when `candidate` is a newer human timestamp."""
    if candidate is not None and (row.last_active is None or candidate > row.last_active):
        row.last_active = candidate


def _collect_project_rows(
    as_of: datetime,
    cutoff_7_days: datetime,
    cutoff_30_days: datetime,
) -> dict[int, ProjectEngagement]:
    """Aggregate every engagement model into one row per project.

    Timestamps on `ENGAGEMENT_MODELS` never feed `last_active` directly (since
    migrations and background jobs touch `updated_at`); only `NoteAttachment`
    rows attributed via `created_by` contribute here.
    """
    rows = {
        project.pk: ProjectEngagement(project=project, as_of=as_of)
        for project in Project.objects.all()
    }

    for model in ENGAGEMENT_MODELS:
        key = _model_key(model)
        aggregates = model.objects.values('project_id').annotate(
            total=Count('pk'),
            earliest_created=Min('created_at'),
            latest_created=Max('created_at'),
            created_7_days=Count('pk', filter=Q(created_at__gte=cutoff_7_days)),
            created_30_days=Count('pk', filter=Q(created_at__gte=cutoff_30_days)),
        )
        if model is Field:
            aggregates = aggregates.annotate(
                parcel_area=Sum('area_sqm'), parcels_with_area=Count('area_sqm'),
            )
        elif model is NoteAttachment:
            aggregates = aggregates.annotate(
                latest_human=Max('created_at', filter=Q(created_by__isnull=False)),
            )
        for aggregate in aggregates:
            row = rows.get(aggregate['project_id'])
            if row is None:
                continue
            if model is NoteAttachment:
                _update_last_active(row, aggregate['latest_human'])
            if aggregate['earliest_created'] is not None:
                row.first_created[key] = aggregate['earliest_created']
            if aggregate['latest_created'] is not None:
                row.latest_created[key] = aggregate['latest_created']
            row.object_counts[key] = aggregate['total']
            if model is Field:
                row.parcel_area = aggregate['parcel_area']
                row.parcels_with_area = aggregate['parcels_with_area']
            row.created_last_7_days += aggregate['created_7_days']
            row.created_last_30_days += aggregate['created_30_days']

    return rows


def _add_human_activity(rows: dict[int, ProjectEngagement]) -> None:
    """Populate `last_active` from reliable human `EntityRevision` entries."""
    human_revisions = (
        EntityRevision.objects.filter(human_entity_revision_filter())
        .values('project_id')
        .annotate(latest=Max('created_at'))
    )
    for entry in human_revisions:
        row = rows.get(entry['project_id'])
        if row is not None:
            _update_last_active(row, entry['latest'])


def _add_membership_feedback_and_seasons(
    rows: dict[int, ProjectEngagement],
    cutoff_30_days: datetime,
) -> None:
    """Fill in member counts, recently active members, feedback, and seasons."""
    memberships = ProjectMembership.objects.values('project_id').annotate(
        member_count=Count('user_id', distinct=True),
        active_count=Count(
            'user_id',
            distinct=True,
            filter=Q(user__last_login__gte=cutoff_30_days),
        ),
    )
    for membership in memberships:
        row = rows.get(membership['project_id'])
        if row is not None:
            row.member_count = membership['member_count']
            row.active_users_last_30_days = membership['active_count']

    feedback_stats = (
        Feedback.objects.filter(project__isnull=False)
        .values('project_id')
        .annotate(
            total=Count('pk'),
            latest_created=Max('created_at'),
            latest_human=Max('created_at', filter=Q(user__isnull=False)),
        )
    )
    for entry in feedback_stats:
        row = rows.get(entry['project_id'])
        if row is not None:
            row.feedback_count = entry['total']
            if entry['latest_created'] is not None:
                row.latest_created['feedback'] = entry['latest_created']
            _update_last_active(row, entry['latest_human'])

    season_stats = Season.objects.values('project_id').annotate(
        total=Count('pk'),
        latest_created=Max('created_at'),
    )
    for entry in season_stats:
        row = rows.get(entry['project_id'])
        if row is not None:
            row.season_count = entry['total']
            if entry['latest_created'] is not None:
                row.latest_created['season'] = entry['latest_created']


def _has_user_created_data(row: ProjectEngagement) -> bool:
    """Return whether a project holds user data beyond automatic project setup."""
    project = row.project
    if project.demo_seeded_at is not None:
        return any(
            timestamp > project.demo_seeded_at
            for timestamp in row.latest_created.values()
        )
    if project.description in DEMO_PROJECT_DESCRIPTIONS:
        return False
    if any(row.count_of(model) > 0 for model in ENGAGEMENT_MODELS if model is not Location):
        return True
    return row.location_count > 1 or row.feedback_count > 0 or row.season_count > 0


def _mark_unknown_last_active(rows: dict[int, ProjectEngagement]) -> None:
    """Flag projects that have user data but no surviving human activity timestamp."""
    for row in rows.values():
        if row.last_active is None and _has_user_created_data(row):
            row.last_active_unknown = True


def _build_adoption(projects: list[ProjectEngagement]) -> FeatureAdoption:
    """Derive feature adoption shares from the already aggregated counts."""
    total = len(projects)

    def share(predicate) -> Share:
        return Share(count=sum(1 for row in projects if predicate(row)), total=total)

    return FeatureAdoption(
        multiple_locations=share(lambda row: row.location_count > 1),
        planting_plan_photos=share(lambda row: row.image_count > 0),
        seed_packages=share(lambda row: row.count_of(SeedPackage) > 0),
        suppliers=share(lambda row: row.count_of(Supplier) > 0),
        tasks=share(lambda row: row.count_of(Task) > 0),
        feedback=share(lambda row: row.feedback_count > 0),
    )


def _build_activation_funnel(
    projects: list[ProjectEngagement],
    cutoff_30_days: datetime,
) -> tuple[ActivationFunnelStep, ...]:
    """Build the 5-step activation funnel from already-aggregated project rows."""
    total = len(projects)
    with_parcel = sum(1 for row in projects if row.field_count > 0)
    with_crop = sum(1 for row in projects if row.crop_count > 0)
    with_plan = sum(1 for row in projects if row.planting_plan_count > 0)
    plan_active_30d = sum(
        1
        for row in projects
        if row.planting_plan_count > 0
        and row.last_active is not None
        and row.last_active >= cutoff_30_days
    )
    return (
        ActivationFunnelStep('created', _('Projekt angelegt'), Share(total, total)),
        ActivationFunnelStep('parcel', _('Parzelle angelegt'), Share(with_parcel, total)),
        ActivationFunnelStep('crop', _('Kultur hinzugefügt'), Share(with_crop, total)),
        ActivationFunnelStep('planting_plan', _('Erster Anbauplan'), Share(with_plan, total)),
        ActivationFunnelStep(
            'active_30_days',
            _('Davon in den letzten 30 Tagen aktiv'),
            Share(plan_active_30d, total),
        ),
    )


def _build_monthly_growth(projects: list[ProjectEngagement]) -> list[MonthlyGrowth]:
    """Group projects by creation month and measure how many got activated."""
    per_month: dict[date, list[ProjectEngagement]] = defaultdict(list)
    for row in projects:
        created = timezone.localtime(row.project.created_at)
        per_month[date(created.year, created.month, 1)].append(row)

    growth: list[MonthlyGrowth] = []
    for month in sorted(per_month, reverse=True):
        month_rows = per_month[month]
        durations = [
            row.days_to_activation
            for row in month_rows
            if row.days_to_activation is not None
        ]
        growth.append(
            MonthlyGrowth(
                month=month,
                new_projects=len(month_rows),
                activated_projects=len(durations),
                median_days_to_activation=(
                    round(float(statistics.median(durations)), 1) if durations else None
                ),
            ),
        )
    return growth


def _build_layout_usage(projects: list[ProjectEngagement]) -> LayoutUsage:
    """Derive bed/field layout adoption from the already aggregated counts."""
    total = len(projects)
    with_bed = [row for row in projects if row.count_of(BedLayout) > 0]
    with_field = [row for row in projects if row.count_of(FieldLayout) > 0]
    with_any = [
        row
        for row in projects
        if row.count_of(BedLayout) > 0 or row.count_of(FieldLayout) > 0
    ]
    return LayoutUsage(
        projects_with_bed_layout=Share(count=len(with_bed), total=total),
        projects_with_field_layout=Share(count=len(with_field), total=total),
        projects_with_any_layout=Share(count=len(with_any), total=total),
    )


def _build_season_usage(projects: list[ProjectEngagement], excluded_ids: set[int]) -> SeasonUsage:
    """Measure how many seasons projects keep and how many define a pattern."""
    total_projects = len(projects)
    season_count = sum(row.season_count for row in projects)
    pattern_count = SeasonPattern.objects.exclude(project_id__in=excluded_ids).count()
    return SeasonUsage(
        average_seasons_per_project=(
            round(season_count / total_projects, 1) if total_projects else 0.0
        ),
        projects_with_pattern=Share(count=pattern_count, total=total_projects),
    )


def _average_distinct_crops(total_projects: int, excluded_ids: set[int]) -> float:
    """Return the mean number of distinct crop names per project."""
    if total_projects == 0:
        return 0.0
    per_project = Crop.objects.exclude(project_id__in=excluded_ids).values(
        'project_id',
    ).annotate(
        distinct_names=Count('name', distinct=True),
    )
    distinct_total = sum(entry['distinct_names'] for entry in per_project)
    return round(distinct_total / total_projects, 1)


def _build_task_usage(excluded_ids: set[int]) -> TaskUsage:
    """Return created and completed task totals across the analysed projects."""
    totals = Task.objects.exclude(project_id__in=excluded_ids).aggregate(
        created=Count('pk'),
        completed=Count('pk', filter=Q(status='completed')),
    )
    return TaskUsage(created=totals['created'], completed=totals['completed'])


def _build_crop_library(
    rows: dict[int, ProjectEngagement],
    excluded_ids: set[int],
) -> CropLibraryEngagement:
    """Measure contribution to and consumption of the public crop library.

    Entries with a known source project use the dashboard population.
    Shared entries without a project source are included.
    """
    published = PublicCrop.objects.filter(
        status=PublicCrop.STATUS_PUBLISHED,
    ).exclude(source_project_id__in=excluded_ids).values('source_project_id').annotate(total=Count('pk')).order_by('-total')
    contributions: list[PublicCropContribution] = []
    for entry in published:
        contributor = rows.get(entry['source_project_id'])
        contributions.append(
            PublicCropContribution(
                project_name=contributor.project.name if contributor else None,
                published_count=entry['total'],
            ),
        )

    project_crops = Crop.objects.exclude(project_id__in=excluded_ids)
    crop_origins = project_crops.aggregate(
        imported=Count('pk', filter=Q(derived_from_public_crop__isnull=False)),
        self_entered=Count('pk', filter=Q(derived_from_public_crop__isnull=True)),
    )
    # Version-level approximation of `has_pending_public_crop_update`: the
    # per-field comparison that helper runs cannot be expressed in SQL, so this
    # can include a bump that changed nothing the copy cares about.
    pending_updates = project_crops.filter(
        source_public_crop__status=PublicCrop.STATUS_PUBLISHED,
    ).filter(
        Q(source_public_version__isnull=True)
        | ~Q(source_public_version=F('source_public_crop__version')),
    ).count()

    return CropLibraryEngagement(
        contributions=contributions,
        published_entries=sum(entry.published_count for entry in contributions),
        imported_crops=crop_origins['imported'],
        self_entered_crops=crop_origins['self_entered'],
        crops_with_pending_update=pending_updates,
        discussion_comments=PublicCropDiscussionComment.objects.filter(
            deleted_at__isnull=True,
        ).exclude(topic__public_crop__source_project_id__in=excluded_ids).count(),
        revisions=PublicCropRevision.objects.exclude(
            public_crop__source_project_id__in=excluded_ids,
        ).count(),
    )


def _projects_where_user_is_sole_member(user_id: int) -> set[int]:
    """Return ids of projects whose only membership row belongs to `user_id`."""
    member_totals = dict(
        ProjectMembership.objects.values('project_id')
        .annotate(total=Count('pk'))
        .values_list('project_id', 'total'),
    )
    sole_member_project_ids = {
        project_id for project_id, total in member_totals.items() if total == 1
    }
    current_user_project_ids = set(
        ProjectMembership.objects.filter(user_id=user_id)
        .values_list('project_id', flat=True),
    )
    return sole_member_project_ids & current_user_project_ids


def _demo_projects() -> QuerySet[Project]:
    """Recognize seeded demos after edits and legacy demos by description."""
    return Project.objects.filter(
        Q(description__in=DEMO_PROJECT_DESCRIPTIONS) | Q(demo_seeded_at__isnull=False),
    )


def usage_users(*, include_hidden: bool = False) -> QuerySet:
    """Users eligible for registration/login counts under the population filter."""
    users = get_user_model().objects.filter(guest_demo_session__isnull=True)
    return users if include_hidden else users.filter(is_superuser=False, is_staff=False)


def _build_sso_adoption(users: QuerySet, total_users: int) -> SsoAdoption:
    """Count linked login identities among `users` in two grouped queries.

    Supported providers are always listed, even at zero; any other provider
    found in the records follows them under its stored id.
    """
    identities = SocialAccount.objects.filter(user__in=users)
    linked = identities.aggregate(users=Count('user_id', distinct=True))['users']
    per_provider = dict(
        identities.values('provider')
        .annotate(users=Count('user_id', distinct=True))
        .values_list('provider', 'users'),
    )
    provider_ids = [*PROVIDER_NAMES, *sorted(per_provider.keys() - PROVIDER_NAMES.keys())]
    return SsoAdoption(
        linked=Share(count=linked, total=total_users),
        providers=tuple(
            SsoProviderCount(
                label=PROVIDER_NAMES.get(provider_id, provider_id),
                users=per_provider.get(provider_id, 0),
            )
            for provider_id in provider_ids
        ),
    )


def build_engagement_dashboard(
    now: datetime | None = None,
    *,
    include_hidden: bool = False,
) -> EngagementDashboard:
    """Build the inventory and usage totals over one project population."""
    current_time = now or timezone.now()
    cutoff_7_days = current_time - timedelta(days=7)
    cutoff_30_days = current_time - timedelta(days=30)

    all_rows = _collect_project_rows(current_time, cutoff_7_days, cutoff_30_days)
    _add_human_activity(all_rows)
    _add_membership_feedback_and_seasons(all_rows, cutoff_30_days)
    _mark_unknown_last_active(all_rows)
    demo_ids = set(_demo_projects().values_list('pk', flat=True))
    guests = set(GuestDemoSession.objects.values_list('project_id', flat=True))
    members = ProjectMembership.objects.filter(project_id=OuterRef('pk'))
    scratch_ids = set(
        Project.objects.filter(
            Exists(members.filter(user__is_superuser=True)),
            ~Exists(members.filter(user__is_superuser=False)),
        ).values_list('pk', flat=True),
    )
    excluded = demo_ids | guests | scratch_ids
    applied_exclusions = set() if include_hidden else excluded
    projects = sort_project_rows(
        [row for pk, row in all_rows.items() if pk not in applied_exclusions],
        'last_active',
        descending=True,
    )
    total_projects = len(projects)
    user_qs = usage_users(include_hidden=include_hidden)
    total_users = user_qs.count()

    return EngagementDashboard(
        projects=projects,
        excluded_project_ids=applied_exclusions,
        total_projects=total_projects,
        active_projects_7_days=sum(
            row.last_active is not None and row.last_active >= cutoff_7_days for row in projects
        ),
        active_projects_30_days=sum(
            row.last_active is not None and row.last_active >= cutoff_30_days for row in projects
        ),
        total_users=total_users,
        sso=_build_sso_adoption(user_qs, total_users),
        users_logged_in_30_days=user_qs.filter(last_login__gte=cutoff_30_days).count(),
        adoption=_build_adoption(projects),
        monthly_growth=_build_monthly_growth(projects),
        season_usage=_build_season_usage(projects, applied_exclusions),
        layout_usage=_build_layout_usage(projects),
        average_distinct_crops_per_project=_average_distinct_crops(
            total_projects, applied_exclusions,
        ),
        task_usage=_build_task_usage(applied_exclusions),
        projects_from_template=Share(count=len(demo_ids), total=len(all_rows)),
        crop_library=_build_crop_library(all_rows, applied_exclusions),
        hidden_projects_count=len(excluded),
        show_all=include_hidden,
        as_of=current_time,
        activation_funnel=_build_activation_funnel(projects, cutoff_30_days),
    )


def _guest_demo_usage(cutoff: datetime | None) -> tuple[int, int]:
    """Return (started, used) public guest demos for one window.

    Guest sessions are deleted with their project after the retention window,
    so finished sessions are read from the anonymous daily counters. A live
    session is already counted as started there, but its "used" state is only
    booked on deletion, so it is read from its project's revisions instead.
    """
    counter_days = GuestDemoUsageDay.objects.all()
    live_sessions = GuestDemoSession.objects.all()
    if cutoff is not None:
        counter_days = counter_days.filter(date__gte=timezone.localdate(cutoff))
        live_sessions = live_sessions.filter(created_at__gte=cutoff)
    totals = counter_days.aggregate(started=Sum('started'), used=Sum('used'))
    live_used = live_sessions.filter(demo_project_used_filter('project__')).distinct().count()
    return totals['started'] or 0, (totals['used'] or 0) + live_used


def _demo_usage_period(
    cutoff: datetime | None,
    *,
    current_user_id: int | None,
    excluded_project_ids: set[int],
) -> DemoUsagePeriod:
    """Aggregate guest-demo and account demo-project usage for one window.

    "Used" means the project has at least one `EntityRevision` written after
    seeding finished (`Project.demo_seeded_at`). Seeding itself records a
    "created" revision per crop through `Crop.save()`, so "has a revision"
    alone would mark every demo project as used.

    Guest demo projects are left out of the account demo-project counts: they
    are reported separately, and their temporary users can neither create
    projects nor outlive the session, so they could never convert.
    """
    guest_started, guest_used = _guest_demo_usage(cutoff)
    demo_projects = _demo_projects().filter(guest_demo_session__isnull=True)
    if cutoff is not None:
        demo_projects = demo_projects.filter(created_at__gte=cutoff)
    if excluded_project_ids:
        demo_projects = demo_projects.exclude(pk__in=excluded_project_ids)

    created = demo_projects.count()
    used = demo_projects.filter(demo_project_used_filter()).distinct().count()

    demo_first_seen = dict(
        ProjectMembership.objects.filter(project__in=demo_projects)
        .exclude(user_id=current_user_id)
        .values('user_id')
        .annotate(first_demo_created=Min('project__created_at'))
        .values_list('user_id', 'first_demo_created'),
    )
    converted = 0
    if demo_first_seen:
        earliest_real_project = dict(
            ProjectMembership.objects
            .exclude(project__in=_demo_projects())
            .filter(user_id__in=demo_first_seen, project__guest_demo_session__isnull=True)
            .values('user_id')
            .annotate(earliest_real=Min('created_at'))
            .values_list('user_id', 'earliest_real'),
        )
        converted = sum(
            1
            for user_id, first_demo in demo_first_seen.items()
            if user_id in earliest_real_project and earliest_real_project[user_id] > first_demo
        )

    return DemoUsagePeriod(
        guest_started=guest_started,
        guest_used=guest_used,
        created=created,
        used=used,
        converted_to_own_project=Share(count=converted, total=len(demo_first_seen)),
    )


def build_demo_usage_summary(
    now: datetime | None = None,
    *,
    current_user_id: int | None = None,
    include_hidden: bool = False,
) -> DemoUsageSummary:
    """Measure how often the demo is used and whether it leads to real usage.

    Mirrors the main dashboard's default exclusion: a demo project whose only
    member is `current_user_id` (the logged-in superuser's own test run) is
    left out, and that user is never counted as a demo user. Like the main
    dashboard's `include_hidden`/`?show_all=1`, passing `include_hidden=True`
    lifts that exclusion so the same toggle also reveals the superuser's own
    demo activity here.
    """
    effective_user_id = None if include_hidden else current_user_id
    current_time = now or timezone.now()
    cutoff_7_days = current_time - timedelta(days=7)
    cutoff_30_days = current_time - timedelta(days=30)
    excluded_project_ids = (
        _projects_where_user_is_sole_member(effective_user_id)
        if effective_user_id is not None
        else set()
    )

    return DemoUsageSummary(
        last_7_days=_demo_usage_period(
            cutoff_7_days,
            current_user_id=effective_user_id,
            excluded_project_ids=excluded_project_ids,
        ),
        last_30_days=_demo_usage_period(
            cutoff_30_days,
            current_user_id=effective_user_id,
            excluded_project_ids=excluded_project_ids,
        ),
        all_time=_demo_usage_period(
            None,
            current_user_id=effective_user_id,
            excluded_project_ids=excluded_project_ids,
        ),
    )
