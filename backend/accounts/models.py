from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models
from django.db.models.functions import Lower

from config.languages import UI_LANGUAGE_AUTO, UI_LANGUAGE_CHOICES


class PendingActivation(models.Model):
    """Stores activation expiry metadata for users that are not active yet."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='pending_activation',
    )
    activation_expires_at = models.DateTimeField(db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self) -> str:
        """
        Return a readable representation for admin/debug output.

        :return: String containing email/username and expiry timestamp.
        """
        identifier = getattr(self.user, 'email', '') or getattr(self.user, 'username', '')
        return f'{identifier} (expires: {self.activation_expires_at.isoformat()})'


class UserProjectSettings(models.Model):
    """Per-user preferences: default/last active project and the UI language.

    The UI language lives on the *user*, never on a project, so two members of
    the same project can use it in different languages at the same time.
    """

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='project_settings',
    )
    ui_language = models.CharField(
        max_length=10,
        choices=UI_LANGUAGE_CHOICES,
        default=UI_LANGUAGE_AUTO,
        help_text="Preferred interface language; 'auto' follows the browser language.",
    )
    default_project = models.ForeignKey(
        'farm.Project',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='default_for_users',
    )
    last_project = models.ForeignKey(
        'farm.Project',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='last_for_users',
    )
    task_drag_hint_done = models.BooleanField(default=False)
    table_edit_hint_done = models.BooleanField(
        default=False,
        help_text=(
            'True once the user edited a table cell by double click, Enter, F2 or typing, '
            'or dismissed the table edit hint; the hint is then never shown again.'
        ),
    )
    table_edit_hint_shown_count = models.PositiveSmallIntegerField(
        default=0,
        help_text='How often the table edit hint was shown, across all tables and devices.',
    )
    retired_hints = models.JSONField(default=list, blank=True)
    hint_generation = models.PositiveIntegerField(default=0)
    table_edit_hint_display_ids = models.JSONField(default=list, blank=True)
    whats_new_auto_show = models.BooleanField(
        default=True,
        help_text='Show the What\'s New overview automatically after significant updates.',
    )
    whats_new_seen = models.JSONField(
        default=list,
        blank=True,
        help_text='Release-note entry IDs acknowledged in the full What\'s New history.',
    )
    whats_new_summarized = models.JSONField(
        default=list,
        blank=True,
        help_text='Release-note entry IDs already presented in an automatic overview.',
    )
    whats_new_summary_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text='Last automatic What\'s New overview.',
    )
    whats_new_summaries_shown = models.JSONField(
        default=list,
        blank=True,
        help_text='Release-summary IDs already presented in an automatic overview.',
    )
    whats_new_legal_shown = models.JSONField(
        default=list,
        blank=True,
        help_text=(
            'Legal-notice entry IDs (privacy policy, terms) already presented in an automatic '
            'overview; independent of whats_new_seen, so opening the history does not remove '
            'a notice from the overview.'
        ),
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self) -> str:
        """Return a human-readable identifier."""
        identifier = getattr(self.user, 'email', '') or getattr(self.user, 'username', '')
        return f'Project settings for {identifier}'


class AccountDeletionRequest(models.Model):
    """Stores deferred account deletion scheduling state for a user."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='account_deletion_request',
    )
    deletion_requested_at = models.DateTimeField(null=True, blank=True)
    scheduled_deletion_at = models.DateTimeField(null=True, blank=True, db_index=True)
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    @property
    def is_pending(self) -> bool:
        """Return whether the account is currently scheduled for deletion."""
        return self.deletion_requested_at is not None and self.deleted_at is None

    def clear_schedule(self) -> None:
        """Clear pending deletion schedule fields.

        :return: None.
        """
        self.deletion_requested_at = None
        self.scheduled_deletion_at = None
        self.save(update_fields=['deletion_requested_at', 'scheduled_deletion_at', 'updated_at'])

    def __str__(self) -> str:
        """Return human-readable account deletion state text.

        :return: String with account identifier and schedule.
        """
        identifier = getattr(self.user, 'email', '') or getattr(self.user, 'username', '')
        return f'Account deletion state for {identifier}'


class DocumentConsent(models.Model):
    """Records that a user accepted a specific version of a consent-requiring document.

    One row per acceptance event (not per user), so a user can have several
    rows for the same document across versions over time — this is the audit
    trail of who accepted which version, when. The current status for a user
    is derived by looking at their most recent row per document; see
    `accounts.consent` for the helpers that do this and the central version
    registry. Kept separate from the (Django built-in) user model, and keyed
    by a generic `document` field rather than one field per document, so
    additional consent-requiring documents (privacy policy, cookie policy,
    ...) can be added later without a schema change.
    """

    DOCUMENT_TERMS = 'terms'
    DOCUMENT_PRIVACY = 'privacy'
    DOCUMENT_PUBLIC_LIBRARY = 'public_library_terms'
    DOCUMENT_CHOICES = [
        (DOCUMENT_TERMS, 'Terms of Service'),
        (DOCUMENT_PRIVACY, 'Privacy Policy'),
        (DOCUMENT_PUBLIC_LIBRARY, 'Public Library Contribution Terms'),
    ]

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='document_consents',
    )
    document = models.CharField(max_length=32, choices=DOCUMENT_CHOICES, default=DOCUMENT_TERMS)
    version = models.CharField(max_length=32)
    accepted_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-accepted_at']
        indexes = [models.Index(fields=['user', 'document', '-accepted_at'])]

    def __str__(self) -> str:
        identifier = getattr(self.user, 'email', '') or getattr(self.user, 'username', '')
        return f'{self.get_document_display()} consent for {identifier} (v{self.version}, {self.accepted_at.isoformat()})'


class PublicProfile(models.Model):
    """Stores the opt-in public display name used to attribute public content.

    Distinct from ``User.first_name`` (the private, project-scoped
    registration name — see ``AccountProfileSerializer``): this name is
    shown to *all* users, including anonymous visitors, as the author of
    published public content (e.g. the public crop library). It is
    never set from the username or the private display name — it must be
    entered explicitly. Publications by a user without a public display
    name are attributed anonymously (see ``PublicCrop.created_by_label``).
    """

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='public_profile',
    )
    public_display_name = models.CharField(max_length=255, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                Lower('public_display_name'),
                name='unique_public_display_name_ci',
                condition=~models.Q(public_display_name=''),
            ),
        ]

    def __str__(self) -> str:
        identifier = getattr(self.user, 'email', '') or getattr(self.user, 'username', '')
        return f'Public profile for {identifier}'


class AccountTrustProfile(models.Model):
    """Tracks the anti-abuse trust level of an account.

    Every account starts at ``TRUST_NEW`` (ordinary contributor): genuinely
    missing, low-risk values publish directly, everything else is reviewed
    (``farm.services.public_crop_contribution_policy``). Only a moderator's
    explicit decision (``accounts.trust.set_contributor_trust``) sets another
    level; age and project activity never do (#2413, #2419). Write rates do
    not depend on the level: every account has the same per-user write
    budget (#2376). See docs/account-trust-levels.md.
    """

    # The stored values stay `new`/`established` (persisted enum); the roles
    # they stand for are the ordinary and the trusted contributor (#2419).
    TRUST_NEW = 'new'
    TRUST_ESTABLISHED = 'established'
    # Restricted contributors (#2419): every contribution is reviewed, or
    # library contributions are disabled. Private project work is unaffected.
    TRUST_REVIEW_REQUIRED = 'review_required'
    TRUST_CONTRIBUTIONS_DISABLED = 'contributions_disabled'
    TRUST_LEVEL_CHOICES = [
        (TRUST_NEW, 'Ordinary contributor'),
        (TRUST_ESTABLISHED, 'Trusted contributor'),
        (TRUST_REVIEW_REQUIRED, 'Restricted: review required'),
        (TRUST_CONTRIBUTIONS_DISABLED, 'Restricted: library contributions disabled'),
    ]

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='trust_profile',
    )
    trust_level = models.CharField(max_length=30, choices=TRUST_LEVEL_CHOICES, default=TRUST_NEW)
    established_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text='When the account became established; kept while it is. After a revoked '
        'automatic promotion, kept until six calendar months after the revocation (#2531).',
    )
    # Historical: the new-account write cap this recorded was replaced by the
    # per-user write budget (#2376). Nothing reads it any more and the trust
    # history cleanup clears it (#2531); the column stays so a code rollback
    # still finds it.
    write_limit_lifted_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text='Unused since #2376 and cleared by the trust history cleanup (#2531). '
        'Never grants crop-library trust.',
    )
    automatic_trust_revoked_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text='When an automatic promotion to established was revoked by migration '
        'accounts 0022 (#2413); cleared six calendar months later (#2531).',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self) -> str:
        identifier = getattr(self.user, 'email', '') or getattr(self.user, 'username', '')
        return f'{identifier} ({self.trust_level})'


class AccountTrustTransition(models.Model):
    """Audit record of one moderator decision on a contributor's trust (#2419).

    The newest decision about an account is its current justification
    (``superseded_at`` empty); a later decision or replaced reason supersedes
    it, and ``accounts.trust_retention`` deletes it at the latest six calendar
    months after that (#2531). Deleting the subject deletes its decisions;
    final account deletion (``accounts.trust.erase_trust_data_of_account``)
    also clears the account as the actor of decisions about others.
    """

    subject = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name='trust_transitions',
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='trust_transitions_decided',
    )
    from_level = models.CharField(max_length=30, choices=AccountTrustProfile.TRUST_LEVEL_CHOICES)
    to_level = models.CharField(max_length=30, choices=AccountTrustProfile.TRUST_LEVEL_CHOICES)
    reason = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    superseded_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text='When a later decision or reason about the same account replaced this one; '
        'empty for the current decision. Starts the retention period (#2531).',
    )

    class Meta:
        ordering = ['-created_at', '-id']
        indexes = [
            models.Index(fields=['subject', '-created_at']),
            models.Index(fields=['superseded_at'], name='trust_transition_superseded'),
        ]

    def __str__(self) -> str:
        return f'{self.subject_id}: {self.from_level} -> {self.to_level}'


class CropLibraryPublicationSwitchEvent(models.Model):
    """One change of the emergency switch for ordinary direct publication (#2419).

    The newest row is the current state; no row means direct publication is
    enabled. A later change supersedes the row (``superseded_at``), and
    ``accounts.trust_retention`` deletes it at the latest six calendar months
    after that (#2531); the current row is never deleted.
    """

    direct_publication_enabled = models.BooleanField()
    reason = models.TextField(blank=True)
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='+',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    superseded_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text='When a later change of the switch replaced this one; empty for the current '
        'state. Starts the retention period (#2531).',
    )

    class Meta:
        ordering = ['-created_at', '-id']
        indexes = [models.Index(fields=['superseded_at'], name='publication_switch_superseded')]

    def __str__(self) -> str:
        state = 'enabled' if self.direct_publication_enabled else 'paused'
        return f'Direct publication {state} at {self.created_at:%Y-%m-%d %H:%M}'


class AccountEmailChangeRequest(models.Model):
    """Stores pending email-change requests that require token confirmation."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='email_change_requests',
    )
    new_email = models.EmailField()
    expires_at = models.DateTimeField(db_index=True)
    confirmed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    @property
    def is_active(self) -> bool:
        return self.confirmed_at is None

    def __str__(self) -> str:
        identifier = getattr(self.user, 'email', '') or getattr(self.user, 'username', '')
        return f'Email change request for {identifier} -> {self.new_email}'


class GuestDemoSession(models.Model):
    """Temporary anonymous workspace created from the reusable demo template."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='guest_demo_session',
    )
    project = models.OneToOneField(
        'farm.Project',
        on_delete=models.CASCADE,
        related_name='guest_demo_session',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField(db_index=True)

    def __str__(self) -> str:
        return f'Guest demo session {self.pk}'


class GuestDemoUsageDay(models.Model):
    """Anonymous daily counters for public guest demos.

    Guest sessions are deleted together with their user and project after the
    retention window, so these counters are the only lasting record that a
    guest demo happened. They hold no reference to a user or project.
    """

    date = models.DateField(unique=True)
    started = models.PositiveIntegerField(
        default=0,
        help_text='Guest demo sessions started on this day.',
    )
    used = models.PositiveIntegerField(
        default=0,
        help_text=(
            'Guest demo sessions started on this day that had at least one user change '
            'when they were deleted.'
        ),
    )

    class Meta:
        ordering = ['-date']

    def __str__(self) -> str:
        return f'Guest demo usage {self.date}'


class ReleaseNotePublication(models.Model):
    """One activated user release-notes manifest of a deployment environment.

    Rows are written only by the operator activation command
    (``accounts.release_note_activation``); see docs/user-release-notes.md.
    """

    environment = models.CharField(max_length=32, help_text='DEPLOYMENT_ENVIRONMENT value.')
    deployment_id = models.CharField(max_length=128, help_text='Operator-supplied deployment ID.')
    deployed_at = models.DateTimeField(
        help_text='Deployment start from the operator; orders activations.',
    )
    source_commit = models.CharField(max_length=40)
    source_tree = models.CharField(max_length=40)
    app_version = models.CharField(max_length=32, help_text='Informative only.')
    content_sha256 = models.CharField(max_length=64)
    historical = models.BooleanField(
        default=False,
        help_text='Baseline: entries it introduces are history, never new.',
    )
    activated_at = models.DateTimeField()

    class Meta:
        ordering = ['-activated_at']
        constraints = [
            models.UniqueConstraint(
                fields=['environment', 'deployment_id'], name='unique_release_note_deployment',
            ),
        ]

    def __str__(self) -> str:
        return f'{self.environment} {self.deployment_id} ({self.source_commit[:12]})'


class ReleaseNoteFeed(models.Model):
    """The active publication of one environment; locked while activating."""

    environment = models.CharField(max_length=32, unique=True)
    active = models.ForeignKey(
        ReleaseNotePublication, on_delete=models.PROTECT, null=True, blank=True, related_name='+',
    )
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self) -> str:
        return f'Release notes feed {self.environment}'


class ReleaseNoteEntry(models.Model):
    """One user-facing release-note entry as known to an environment.

    The row survives rollbacks (``available`` turns false) so the first
    activation date and every account's acknowledgement stay stable when the
    same entry is deployed again.
    """

    CATEGORY_CHOICES = [('new', 'New'), ('improved', 'Improved'), ('fixed', 'Fixed')]
    AUDIENCE_EVERYONE = ''
    AUDIENCE_MODERATORS = 'moderators'
    AUDIENCE_CHOICES = [
        (AUDIENCE_EVERYONE, 'Everyone'),
        (AUDIENCE_MODERATORS, 'Crop-library moderators'),
    ]
    LEGAL_NONE = ''
    LEGAL_PRIVACY = 'privacy'
    LEGAL_TERMS = 'terms'
    LEGAL_DOCUMENT_CHOICES = [
        (LEGAL_NONE, 'Not a legal notice'),
        (LEGAL_PRIVACY, 'Privacy policy'),
        (LEGAL_TERMS, 'Terms of use'),
    ]

    environment = models.CharField(max_length=32)
    entry_id = models.CharField(max_length=80)
    category = models.CharField(max_length=16, choices=CATEGORY_CHOICES)
    highlight = models.BooleanField(default=False)
    link = models.CharField(max_length=500, blank=True, default='')
    text = models.JSONField(help_text='Plain-text summary and details per UI language.')
    introduced_by = models.ForeignKey(
        ReleaseNotePublication, on_delete=models.PROTECT, related_name='introduced_entries',
    )
    available = models.BooleanField(default=True, help_text='Part of the active publication.')
    superseded_by = models.CharField(max_length=80, blank=True, default='')
    audience = models.CharField(
        max_length=16,
        choices=AUDIENCE_CHOICES,
        blank=True,
        default=AUDIENCE_EVERYONE,
        help_text='Empty for everyone; "moderators": crop-library moderators only.',
    )
    languages = models.JSONField(
        default=list,
        blank=True,
        db_default=[],
        help_text=(
            'Empty for everyone; otherwise base language codes (for example ["sv"]) that '
            'determine which accounts receive the entry in the automatic overview and unread '
            'count. The full history still shows it to everyone.'
        ),
    )
    legal_document = models.CharField(
        max_length=16,
        choices=LEGAL_DOCUMENT_CHOICES,
        blank=True,
        default=LEGAL_NONE,
        help_text=(
            'Empty for an ordinary entry; "privacy" or "terms" marks a legal notice that every '
            'account sees in the automatic overview until it was shown there.'
        ),
    )
    consent_version = models.CharField(
        max_length=10,
        blank=True,
        default='',
        db_default='',
        help_text=(
            'For a legal notice of a change that needs renewed consent: that document version '
            '(YYYY-MM-DD). The consent page explains it and the overview never announces it.'
        ),
    )

    class Meta:
        ordering = ['-introduced_by__activated_at', 'entry_id']
        constraints = [
            models.UniqueConstraint(
                fields=['environment', 'entry_id'], name='unique_release_note_entry',
            ),
        ]

    def __str__(self) -> str:
        return f'{self.environment} {self.entry_id}'


class ReleaseNoteSummary(models.Model):
    """One release summary (areas with a label and one sentence) as known to an environment.

    Like entries, a summary belongs to the publication that first activated it
    and survives rollbacks (``available`` turns false). A summary that replaces
    one already known here takes over that summary's publication, so a
    correction never announces the release a second time.
    """

    environment = models.CharField(max_length=32)
    summary_id = models.CharField(max_length=80)
    covers = models.JSONField(help_text='Entry IDs the summary covers.')
    replaces = models.JSONField(default=list, blank=True, help_text='Summary IDs it supersedes.')
    areas = models.JSONField(help_text='Ordered areas: plain-text label and sentence per language.')
    introduced_by = models.ForeignKey(
        ReleaseNotePublication, on_delete=models.PROTECT, related_name='introduced_summaries',
    )
    available = models.BooleanField(default=True, help_text='Part of the active publication.')
    superseded_by = models.CharField(max_length=80, blank=True, default='')

    class Meta:
        ordering = ['-introduced_by__activated_at', 'summary_id']
        constraints = [
            models.UniqueConstraint(
                fields=['environment', 'summary_id'], name='unique_release_note_summary',
            ),
        ]

    def __str__(self) -> str:
        return f'{self.environment} {self.summary_id}'
