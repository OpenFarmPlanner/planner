"""Projects, memberships, invitations, agent login, and media files."""

from typing import Any

from django.conf import settings
from django.db import models
from django.db.models import Q
from django.utils import timezone

from farm.common.offer_pricing import validate_currency_code

from .base import TimestampedModel


class MediaFile(models.Model):
    """Stored media metadata used as file references in domain models."""

    project = models.ForeignKey(
        'Project',
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name='media_files',
    )
    storage_path = models.CharField(max_length=500, unique=True)
    uploaded_at = models.DateTimeField(auto_now_add=True)
    orphaned_at = models.DateTimeField(null=True, blank=True)
    sha256 = models.CharField(max_length=64, blank=True)

    class Meta:
        ordering = ['-uploaded_at']


class RetainedUpload(models.Model):
    """Storage cleanup metadata for files removed by a historical restore."""

    project = models.ForeignKey('Project', null=True, on_delete=models.SET_NULL, related_name='+')
    storage_path = models.CharField(max_length=500, unique=True)
    removed_at = models.DateTimeField(default=timezone.now, db_index=True)


class Project(TimestampedModel):
    """A collaborative workspace that owns farm planning data."""

    REGION_GERMANY = 'germany'
    REGION_AUSTRIA = 'austria'
    REGION_SWITZERLAND = 'switzerland'
    REGION_CHOICES = [
        (REGION_GERMANY, 'Germany'),
        (REGION_AUSTRIA, 'Austria'),
        (REGION_SWITZERLAND, 'Switzerland'),
    ]
    UNIT_SYSTEM_METRIC = 'metric'
    UNIT_SYSTEM_US_CUSTOMARY = 'us_customary'
    UNIT_SYSTEM_CHOICES = [
        (UNIT_SYSTEM_METRIC, 'Metric'),
        (UNIT_SYSTEM_US_CUSTOMARY, 'US customary'),
    ]

    name = models.CharField(max_length=200)
    slug = models.SlugField(max_length=220, unique=True)
    description = models.TextField(blank=True)
    region = models.CharField(max_length=20, choices=REGION_CHOICES, default=REGION_GERMANY)
    default_currency = models.CharField(
        max_length=3, blank=True, default='', validators=[validate_currency_code],
        help_text='Currency to prefill for new supplier offers. Empty uses the regional currency.',
    )
    unit_system = models.CharField(
        max_length=20, choices=UNIT_SYSTEM_CHOICES, default=UNIT_SYSTEM_METRIC,
        help_text=(
            'Units in which measurements are shown and entered; stored values and the API '
            'always use SI units.'
        ),
    )
    default_bed_length_m = models.FloatField(
        null=True, blank=True, help_text='Length in meters to prefill when creating beds.',
    )
    default_bed_width_m = models.FloatField(
        null=True, blank=True, help_text='Width in meters to prefill when creating beds.',
    )
    is_active = models.BooleanField(default=True)
    deleted_at = models.DateTimeField(null=True, blank=True)
    demo_seeded_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            'When the demo template finished filling this project; empty for projects '
            'not created from the demo template. Seeding records revisions of its own, '
            'so only revisions after this point are user changes.'
        ),
    )
    allow_succession_during_harvest = models.BooleanField(
        default=True,
        help_text=(
            'Whether a follow-up crop may take over a bed during the harvest phase of the '
            'previous crop. Off, the whole harvest phase occupies the bed firmly.'
        ),
    )
    succession_min_days_after_harvest_start = models.PositiveIntegerField(
        default=14,
        help_text=(
            'Days after the harvest start of a crop before a follow-up crop may take over '
            'its bed (harvest, clearing and bed preparation); only used while '
            'allow_succession_during_harvest is on.'
        ),
    )

    confirm_crop_library_changes = models.BooleanField(
        default=False,
        help_text=(
            'Whether crop library changes that are otherwise applied to linked crops '
            'automatically (a crop species swap) wait for the project review instead (#2762).'
        ),
    )

    class Meta:
        ordering = ['name']

    def __str__(self) -> str:
        """Return project name for admin and debug output."""
        return self.name


class ProjectMembership(models.Model):
    """Membership relation between a user and a project."""

    ROLE_ADMIN = 'admin'
    ROLE_MEMBER = 'member'
    ROLE_CHOICES = [
        (ROLE_ADMIN, 'Admin'),
        (ROLE_MEMBER, 'Member'),
    ]

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='project_memberships')
    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='memberships')
    role = models.CharField(max_length=20, choices=ROLE_CHOICES, default=ROLE_MEMBER)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['user', 'project'], name='unique_project_membership'),
        ]

    @property
    def is_admin(self) -> bool:
        """Return True if membership role grants admin permissions."""
        return self.role == self.ROLE_ADMIN


class ProjectInvitation(models.Model):
    """An invitation token for adding users to projects."""

    STATUS_PENDING = 'pending'
    STATUS_ACCEPTED = 'accepted'
    STATUS_REVOKED = 'revoked'
    STATUS_CHOICES = [
        (STATUS_PENDING, 'Pending'),
        (STATUS_ACCEPTED, 'Accepted'),
        (STATUS_REVOKED, 'Revoked'),
    ]

    ROLE_ADMIN = ProjectMembership.ROLE_ADMIN
    ROLE_MEMBER = ProjectMembership.ROLE_MEMBER
    ROLE_CHOICES = ProjectMembership.ROLE_CHOICES

    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name='invitations')
    email = models.EmailField()
    email_normalized = models.EmailField(blank=True, default='')
    role = models.CharField(max_length=20, choices=ROLE_CHOICES, default=ROLE_MEMBER)
    token = models.CharField(max_length=128, unique=True, db_index=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_PENDING)
    invited_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='project_invitations_sent',
    )
    accepted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='project_invitations_accepted',
    )
    accepted_at = models.DateTimeField(null=True, blank=True)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='project_invitations_revoked',
    )
    message = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at']
        constraints = [
            models.UniqueConstraint(
                fields=['project', 'email_normalized'],
                condition=Q(status='pending'),
                name='unique_open_project_invitation_per_email',
            ),
        ]

    @staticmethod
    def normalize_email(email: str) -> str:
        """Normalize an invitation email for canonical comparisons.

        :param email: Raw email value from input.
        :return: Lower-cased, trimmed email value.
        """
        return (email or '').strip().lower()

    @property
    def resolved_status(self) -> str:
        """Resolve runtime status including expiry for pending invitations.

        :return: Resolved invitation status.
        """
        if self.status == self.STATUS_PENDING and self.is_expired:
            return 'expired'
        return self.status

    @property
    def is_expired(self) -> bool:
        """Return True if invitation expiry is in the past."""
        return timezone.now() >= self.expires_at

    @property
    def is_open(self) -> bool:
        """Return True if invitation can still be accepted."""
        return self.resolved_status == self.STATUS_PENDING

    def save(self, *args: Any, **kwargs: Any) -> None:
        """Persist normalized email before writing invitation records.

        :param args: Positional arguments for model save.
        :param kwargs: Keyword arguments for model save.
        :return: None.
        """
        self.email_normalized = self.normalize_email(self.email)
        self.email = self.email_normalized
        super().save(*args, **kwargs)
