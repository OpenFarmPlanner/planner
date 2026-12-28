"""Django admin configuration for farm models.

This module configures the Django admin interface for all farm models,
providing customized list displays, filters, and search capabilities.
"""

from datetime import timedelta
from urllib.parse import urlencode

from django.contrib import admin
from django.core.exceptions import PermissionDenied
from django.http import HttpRequest, HttpResponse
from django.template.response import TemplateResponse
from django.urls import URLPattern, URLResolver, path
from django.utils import timezone
from django.utils.translation import gettext as _
from django.utils.translation import gettext_lazy

from .models import (
    Bed,
    BedLayout,
    Crop,
    EntityRevision,
    Feedback,
    Field,
    FieldLayout,
    Location,
    NoteAttachment,
    PlantingPlan,
    Project,
    ProjectInvitation,
    ProjectMembership,
    ProjectRevision,
    SeedPackage,
    Supplier,
    Task,
)
from .services.activity_trends import (
    DEFAULT_PERIOD,
    DEFAULT_SERIES,
    PERIODS,
    SERIES,
    build_activity_trends,
)
from .services.crop_library_usage import build_crop_library_operations
from .services.engagement_dashboard import (
    PROJECT_SORT_FIELDS,
    STATUS_ACTIVE_KEY,
    STATUS_LABELS,
    build_demo_usage_summary,
    build_engagement_dashboard,
    sort_project_rows,
)
from .services.history_storage import build_history_storage
from .services.interface_languages import build_interface_language_usage
from .services.project_data_usage import build_data_usage

ASCENDING_FIRST_SORT_KEYS = frozenset({'name', 'status'})


@admin.register(Project)
class ProjectAdmin(admin.ModelAdmin):
    """Admin interface configuration for Project model."""

    list_display = ['name', 'slug', 'is_active', 'created_at']
    list_filter = ['is_active']
    search_fields = ['name', 'slug']
    change_list_template = 'admin/farm/project/change_list.html'

    def get_urls(self) -> list[URLPattern | URLResolver]:
        """Add the superuser-only aggregated engagement dashboard."""
        custom_urls = [
            path(
                'engagement/',
                self.admin_site.admin_view(self.engagement_dashboard_view),
                name='farm_project_engagement',
            ),
        ]
        return custom_urls + super().get_urls()

    def engagement_dashboard_view(self, request: HttpRequest) -> HttpResponse:
        """Show aggregate usage to superusers."""
        if not request.user.is_superuser:
            raise PermissionDenied
        now = timezone.now()
        show_all = request.GET.get('show_all') == '1'
        dashboard = build_engagement_dashboard(now, include_hidden=show_all)
        demo_usage = build_demo_usage_summary(
            now, current_user_id=request.user.pk, include_hidden=show_all,
        )
        search_query = request.GET.get('q', '').strip()
        status = request.GET.get('status', '')
        status = status if status in STATUS_LABELS else ''
        legacy_activity = request.GET.get('activity', '')
        if not status and legacy_activity == '7':
            status = STATUS_ACTIVE_KEY
            legacy_activity = ''
        elif status or legacy_activity != '30':
            legacy_activity = ''
        order = request.GET.get('o', '')
        order = order if order.removeprefix('-') in PROJECT_SORT_FIELDS else ''
        period, series = self._trend_options(request)
        params = {
            'o': order,
            'q': search_query,
            'status': status,
            'activity': legacy_activity,
            'show_all': '1' if show_all else '',
            'period': str(period) if 'period' in request.GET else '',
            'series': series if 'series' in request.GET else '',
        }
        searched_rows = dashboard.projects
        if search_query:
            needle = search_query.casefold()
            searched_rows = [
                row for row in searched_rows if needle in row.project.name.casefold()
            ]
        status_counts = {key: 0 for key in STATUS_LABELS}
        for row in searched_rows:
            status_counts[row.status_key] += 1
        if status:
            rows = [row for row in searched_rows if row.status_key == status]
        elif legacy_activity == '30':
            cutoff = now - timedelta(days=30)
            rows = [row for row in searched_rows if row.last_active and row.last_active >= cutoff]
        else:
            rows = searched_rows
        if order:
            rows = sort_project_rows(
                rows, order.removeprefix('-'), descending=order.startswith('-'),
            )
        status_filter = [
            {
                'key': 'all',
                'label': f"{_('Alle')} ({len(searched_rows)})",
                'url': self._dashboard_url(params, fragment='projects', status='', activity=''),
                'selected': not status and not legacy_activity,
                'control_id': 'status-filter-all',
            },
            *[
                {
                    'key': key,
                    'label': f'{label} ({status_counts[key]})',
                    'url': self._dashboard_url(
                        params, fragment='projects', status=key, activity='',
                    ),
                    'selected': status == key,
                    'control_id': f'status-filter-{key}',
                }
                for key, label in STATUS_LABELS.items()
            ],
        ]
        trends = build_activity_trends(
            now, days=period, series=series, include_hidden=show_all,
            excluded_project_ids=dashboard.excluded_project_ids,
            active_projects_override=dashboard.active_projects_in_days(period),
        )
        key_figures = [
            {
                'key': 'active_projects',
                'label': _('Aktive Projekte'),
                'value': trends.active_projects,
                'previous': trends.previous_active_projects,
            },
            {
                'key': 'active_users',
                'label': _('Aktive Nutzer'),
                'value': trends.active_users,
                'previous': trends.previous_active_users,
            },
            {
                'key': 'user_actions',
                'label': _('Nutzeraktionen'),
                'value': trends.user_actions,
                'previous': trends.previous_user_actions,
            },
            {
                'key': 'registrations',
                'label': _('Neue Registrierungen'),
                'value': trends.registrations,
                'previous': trends.previous_registrations,
            },
            {
                'key': 'new_projects',
                'label': _('Neue Projekte'),
                'value': trends.new_projects,
                'previous': trends.previous_new_projects,
            },
        ]
        context = {
            **self.admin_site.each_context(request),
            'title': _('Nutzungsübersicht'),
            'dashboard': dashboard,
            'project_rows': rows,
            'search_query': search_query,
            'search_clear_url': self._dashboard_url(params, fragment='projects', q=''),
            'search_hidden_params': [
                (key, value) for key, value in params.items() if key != 'q' and value
            ],
            'sort_hidden_params': [
                (key, value) for key, value in params.items() if key != 'o' and value
            ],
            'mobile_sort_value': order or '-last_active',
            'mobile_sort_options': self._mobile_sort_options(),
            'trends': trends,
            'trend_period': period,
            'key_figures': key_figures,
            'trend_series_label': SERIES[series],
            'trend_periods': [
                (days, self._dashboard_url(params, period=str(days)), days == period)
                for days in PERIODS
            ],
            'trend_series': [
                (key, label, self._dashboard_url(params, series=key), key == series)
                for key, label in SERIES.items()
            ],
            'demo_usage': demo_usage,
            'interface_languages': build_interface_language_usage(
                now,
                days=period,
                include_hidden=show_all,
                excluded_project_ids=dashboard.excluded_project_ids,
                coverage_started_at=trends.coverage_started_at,
            ),
            'history_storage': build_history_storage(now),
            'data_usage': build_data_usage(),
            'crop_library_operations': build_crop_library_operations(
                now, excluded_project_ids=dashboard.excluded_project_ids,
            ),
            'project_columns': self._project_column_headers(params),
            'status_filter': status_filter,
            'show_all_toggle_url': self._dashboard_url(params, show_all='' if show_all else '1'),
            'opts': self.model._meta,
        }
        return TemplateResponse(request, 'admin/farm/engagement_dashboard.html', context)

    @staticmethod
    def _trend_options(request: HttpRequest) -> tuple[int, str]:
        raw_period = request.GET.get('period', '')
        period = {str(days): days for days in PERIODS}.get(raw_period, DEFAULT_PERIOD)
        series = request.GET.get('series', '')
        return period, series if series in SERIES else DEFAULT_SERIES

    @staticmethod
    def _dashboard_url(
        params: dict[str, str],
        *,
        fragment: str = '',
        **updates: str,
    ) -> str:
        query = urlencode({key: value for key, value in (params | updates).items() if value})
        url = f'?{query}'
        return f'{url}#{fragment}' if fragment else url

    @classmethod
    def _project_column_headers(cls, params: dict[str, str]) -> list[dict[str, object]]:
        order = params['o']
        columns = (
            ('name', gettext_lazy('Projektname')),
            ('created_at', gettext_lazy('Angelegt')),
            ('parcel_area', gettext_lazy('Parzellenfläche')),
            ('member_count', gettext_lazy('Mitglieder')),
            ('planting_plan_count', gettext_lazy('Anbaupläne')),
            ('last_active', gettext_lazy('Zuletzt aktiv')),
            ('status', gettext_lazy('Status')),
        )
        headers: list[dict[str, object]] = []
        for key, label in columns:
            is_sorted = key == order.removeprefix('-')
            first_order = key if key in ASCENDING_FIRST_SORT_KEYS else f'-{key}'
            toggle_order = f'-{key}' if order == key else key
            primary_order = toggle_order if is_sorted else first_order
            headers.append({
                'key': key,
                'label': label,
                'is_sorted': is_sorted,
                'ascending': key == order,
                'url_primary': cls._dashboard_url(params, fragment='projects', o=primary_order),
                'url_toggle': cls._dashboard_url(params, fragment='projects', o=toggle_order),
                'url_remove': cls._dashboard_url(params, fragment='projects', o=''),
            })
        return headers

    @staticmethod
    def _mobile_sort_options() -> tuple[tuple[str, object], ...]:
        return (
            ('-last_active', gettext_lazy('Zuletzt aktiv (neueste)')),
            ('last_active', gettext_lazy('Zuletzt aktiv (älteste)')),
            ('name', gettext_lazy('Projektname (A–Z)')),
            ('-name', gettext_lazy('Projektname (Z–A)')),
            ('-planting_plan_count', gettext_lazy('Anbaupläne (meiste)')),
            ('planting_plan_count', gettext_lazy('Anbaupläne (wenigste)')),
            ('-parcel_area', gettext_lazy('Parzellenfläche (größte)')),
            ('parcel_area', gettext_lazy('Parzellenfläche (kleinste)')),
            ('-member_count', gettext_lazy('Mitglieder (meiste)')),
            ('member_count', gettext_lazy('Mitglieder (wenigste)')),
            ('-created_at', gettext_lazy('Angelegt (neueste)')),
            ('created_at', gettext_lazy('Angelegt (älteste)')),
            ('status', gettext_lazy('Status (Aktiv zuerst)')),
            ('-status', gettext_lazy('Status (Nur angelegt zuerst)')),
        )


@admin.register(ProjectMembership)
class ProjectMembershipAdmin(admin.ModelAdmin):
    """Admin interface configuration for ProjectMembership model."""

    list_display = ['user', 'project', 'role', 'created_at']
    list_filter = ['role', 'project']
    search_fields = ['user__email', 'user__username', 'project__name', 'project__slug']


@admin.register(ProjectInvitation)
class ProjectInvitationAdmin(admin.ModelAdmin):
    """Admin interface configuration for ProjectInvitation model."""

    list_display = ['email', 'project', 'role', 'status', 'invited_by', 'expires_at', 'created_at']
    list_filter = ['status', 'role', 'project']
    search_fields = ['email', 'email_normalized', 'project__name', 'project__slug']


@admin.register(Supplier)
class SupplierAdmin(admin.ModelAdmin):
    """Admin interface configuration for Supplier model.
    
    Provides a customized admin interface with search and display
    capabilities for seed suppliers.
    
    Attributes:
        list_display: Fields to display in the list view
        search_fields: Fields to include in the search functionality
        readonly_fields: Fields that cannot be edited in the admin
    """
    list_display = ['name', 'project', 'name_normalized', 'created_at']
    list_filter = ['project']
    search_fields = ['name', 'name_normalized', 'project__name', 'project__slug']
    readonly_fields = ['name_normalized']


@admin.register(Location)
class LocationAdmin(admin.ModelAdmin):
    """Admin interface configuration for Location model.
    
    Provides a customized admin interface with search and display
    capabilities for farm locations.
    
    Attributes:
        list_display: Fields to display in the list view
        search_fields: Fields to include in the search functionality
    """
    list_display = ['name', 'project', 'address', 'soil_type', 'exposure', 'created_at']
    list_filter = ['project']
    search_fields = ['name', 'address', 'description', 'project__name', 'project__slug']


@admin.register(Field)
class FieldAdmin(admin.ModelAdmin):
    """Admin interface configuration for Field model.
    
    Provides a customized admin interface with filtering, search,
    and display capabilities for fields.
    
    Attributes:
        list_display: Fields to display in the list view
        list_filter: Fields to use for filtering the list
        search_fields: Fields to include in the search functionality
    """
    list_display = ['name', 'project', 'location', 'area_sqm', 'created_at']
    list_filter = ['project', 'location']
    search_fields = ['name', 'location__name', 'project__name', 'project__slug']


@admin.register(Bed)
class BedAdmin(admin.ModelAdmin):
    """Admin interface configuration for Bed model.
    
    Provides a customized admin interface with hierarchical filtering,
    search, and display capabilities for beds.
    
    Attributes:
        list_display: Fields to display in the list view
        list_filter: Fields to use for filtering the list (includes location hierarchy)
        search_fields: Fields to include in the search functionality
    """
    list_display = ['name', 'project', 'field', 'area_sqm', 'created_at']
    list_filter = ['project', 'field__location', 'field']
    search_fields = ['name', 'field__name', 'project__name', 'project__slug']


@admin.register(BedLayout)
class BedLayoutAdmin(admin.ModelAdmin):
    """Admin interface configuration for BedLayout model."""

    list_display = ['bed', 'location', 'project', 'version', 'created_at']
    list_filter = ['project', 'location']
    search_fields = ['bed__name', 'bed__field__name', 'location__name', 'project__name', 'project__slug']


@admin.register(FieldLayout)
class FieldLayoutAdmin(admin.ModelAdmin):
    """Admin interface configuration for FieldLayout model."""

    list_display = ['field', 'location', 'project', 'version', 'created_at']
    list_filter = ['project', 'location']
    search_fields = ['field__name', 'location__name', 'project__name', 'project__slug']


@admin.register(Crop)
class CropAdmin(admin.ModelAdmin):
    """Admin interface configuration for Crop model.
    
    Provides a customized admin interface with search and display
    capabilities for crops.
    
    Attributes:
        list_display: Fields to display in the list view
        search_fields: Fields to include in the search functionality
    """
    list_display = [
        'name', 'variety', 'project',
        'seed_rate_value', 'seed_rate_unit',
        'sowing_calculation_safety_percent',
        'seeding_requirement', 'seeding_requirement_type',
        'created_at'
    ]
    list_filter = ['project']
    search_fields = [
        'name', 'variety',
        'seed_rate_unit', 'seeding_requirement_type',
        'project__name', 'project__slug'
    ]
    # Temporary copy of the pre-plant-family free text (see migration 0112).
    readonly_fields = ['legacy_crop_family']


@admin.register(ProjectRevision)
class ProjectRevisionAdmin(admin.ModelAdmin):
    """Admin interface for the deprecated ProjectRevision model (draining via cleanup_history)."""

    list_display = ['id', 'project', 'summary', 'created_at']
    list_filter = ['project']
    search_fields = ['summary', 'project__name', 'project__slug']


@admin.register(EntityRevision)
class EntityRevisionAdmin(admin.ModelAdmin):
    """Admin interface configuration for EntityRevision model."""

    list_display = ['id', 'project', 'entity_type', 'object_id', 'action', 'display_name', 'created_at']
    list_filter = ['project', 'entity_type', 'action']
    search_fields = ['display_name', 'project__name', 'project__slug']


@admin.register(SeedPackage)
class SeedPackageAdmin(admin.ModelAdmin):
    """Admin interface configuration for SeedPackage model."""

    list_display = ['crop', 'size_value', 'size_unit', 'project', 'updated_at']
    list_filter = ['project', 'size_unit']
    search_fields = ['crop__name', 'crop__variety', 'project__name', 'project__slug']


@admin.register(PlantingPlan)
class PlantingPlanAdmin(admin.ModelAdmin):
    """Admin interface configuration for PlantingPlan model.
    
    Provides a customized admin interface with date hierarchy, filtering,
    search, and display capabilities for planting plans. The harvest_date
    field is read-only as it's auto-calculated.
    
    Attributes:
        list_display: Fields to display in the list view
        list_filter: Fields to use for filtering the list
        search_fields: Fields to include in the search functionality
        date_hierarchy: Field to use for date-based navigation
        readonly_fields: Fields that cannot be edited in the admin
    """
    list_display = ['crop', 'bed', 'project', 'planting_date', 'harvest_date', 'quantity', 'created_at']
    list_filter = ['project', 'crop', 'bed__field__location']
    search_fields = ['crop__name', 'bed__name', 'project__name', 'project__slug']
    date_hierarchy = 'planting_date'
    readonly_fields = ['harvest_date']


@admin.register(Task)
class TaskAdmin(admin.ModelAdmin):
    """Admin interface configuration for Task model.
    
    Provides a customized admin interface with date hierarchy, status filtering,
    search, and display capabilities for farm tasks.
    
    Attributes:
        list_display: Fields to display in the list view
        list_filter: Fields to use for filtering the list
        search_fields: Fields to include in the search functionality
        date_hierarchy: Field to use for date-based navigation
    """
    list_display = ['title', 'project', 'status', 'due_date', 'planting_plan', 'created_at']
    list_filter = ['project', 'status']
    search_fields = ['title', 'description', 'project__name', 'project__slug']
    date_hierarchy = 'due_date'


@admin.register(NoteAttachment)
class NoteAttachmentAdmin(admin.ModelAdmin):
    """Admin interface configuration for NoteAttachment model."""

    list_display = ['id', 'planting_plan', 'project', 'created_at']
    list_filter = ['project']
    search_fields = ['caption', 'planting_plan__crop__name', 'planting_plan__bed__name', 'project__name', 'project__slug']


@admin.register(Feedback)
class FeedbackAdmin(admin.ModelAdmin):
    """Read-oriented admin view over the in-app feedback history."""

    list_display = ['created_at', 'category', 'project_name', 'user', 'contact_consent']
    list_filter = ['category', 'contact_consent']
    search_fields = ['message', 'project_name', 'user__email', 'contact_email']
    readonly_fields = [
        'category',
        'message',
        'user',
        'project',
        'project_name',
        'route',
        'browser_info',
        'contact_consent',
        'contact_email',
        'created_at',
        'updated_at',
    ]
