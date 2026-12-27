"""Accounts admin module."""

from allauth.account.models import EmailAddress
from django.contrib import admin
from django.contrib.admin.sites import NotRegistered
from django.contrib.auth import get_user_model
from django.contrib.auth.admin import UserAdmin as DjangoUserAdmin
from django.db.models import Exists, F, OuterRef, QuerySet
from django.http import HttpRequest
from django.utils.translation import gettext_lazy as _

from .models import (
    ReleaseNoteEntry,
    ReleaseNotePublication,
    ReleaseNoteSummary,
    UserProjectSettings,
)

User = get_user_model()

try:
    admin.site.unregister(User)
except NotRegistered:
    pass


class OpenFarmPlannerUserAdmin(DjangoUserAdmin):
    """Custom admin interface configuration for the built-in Django user model."""

    list_display = [
        *DjangoUserAdmin.list_display,
        'primary_email_verified',
        'date_joined',
        'last_login',
    ]
    readonly_fields = [
        *DjangoUserAdmin.readonly_fields,
        'primary_email_verified',
        'date_joined',
        'last_login',
    ]
    ordering = [F('last_login').desc(nulls_last=True)]
    fieldsets = tuple(
        (
            name,
            {
                **options,
                'fields': (*options['fields'], 'primary_email_verified'),
            },
        )
        if 'email' in options['fields']
        else (name, options)
        for name, options in DjangoUserAdmin.fieldsets
    )

    def get_queryset(self, request: HttpRequest) -> QuerySet:
        """Annotate users with their allauth primary-email verification state."""
        queryset = super().get_queryset(request)
        verified_primary_email = EmailAddress.objects.filter(
            user_id=OuterRef('pk'),
            email__iexact=OuterRef('email'),
            primary=True,
            verified=True,
        )
        return queryset.annotate(_primary_email_verified=Exists(verified_primary_email))

    @admin.display(boolean=True, description=_('Primary email verified'))
    def primary_email_verified(self, obj: User) -> bool:
        """Return whether allauth marks the user's current primary email as verified."""
        return bool(obj._primary_email_verified)


admin.site.register(User, OpenFarmPlannerUserAdmin)


@admin.register(UserProjectSettings)
class UserProjectSettingsAdmin(admin.ModelAdmin):
    """Admin interface configuration for the UserProjectSettings model."""

    list_display = ['user', 'default_project', 'last_project', 'updated_at']
    search_fields = ['user__email', 'user__username', 'default_project__name', 'last_project__name']


class ReadOnlyReleaseNoteAdmin(admin.ModelAdmin):
    """Activations change only through ``manage.py activate_release_notes``."""

    def has_add_permission(self, request: HttpRequest, obj: object = None) -> bool:
        return False

    def has_change_permission(self, request: HttpRequest, obj: object = None) -> bool:
        return False

    def has_delete_permission(self, request: HttpRequest, obj: object = None) -> bool:
        return False


@admin.register(ReleaseNotePublication)
class ReleaseNotePublicationAdmin(ReadOnlyReleaseNoteAdmin):
    list_display = [
        'environment', 'deployment_id', 'source_commit', 'app_version', 'historical',
        'activated_at',
    ]
    list_filter = ['environment', 'historical']


@admin.register(ReleaseNoteEntry)
class ReleaseNoteEntryAdmin(ReadOnlyReleaseNoteAdmin):
    list_display = [
        'environment', 'entry_id', 'category', 'highlight', 'audience', 'languages',
        'legal_document', 'consent_version', 'available', 'superseded_by',
    ]
    list_filter = ['environment', 'category', 'highlight', 'audience', 'available']
    search_fields = ['entry_id']


@admin.register(ReleaseNoteSummary)
class ReleaseNoteSummaryAdmin(ReadOnlyReleaseNoteAdmin):
    list_display = ['environment', 'summary_id', 'introduced_by', 'available', 'superseded_by']
    list_filter = ['environment', 'available']
    search_fields = ['summary_id']
