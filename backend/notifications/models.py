"""In-app notifications addressed to a single user.

Deliberately generic: the app knows nothing about crop species, crops, or
any other domain. Producers hand in a ``notification_type``, a ``context``
payload, and an optional target reference; consumers decide what to render and
where to navigate. Adding a notification kind is a choices entry plus a
frontend translation, never a schema change.

The stored ``message`` is English on purpose (see CLAUDE.md: API responses stay
English) and exists for the admin, logs, and non-UI API consumers. The app UI
never renders it — the frontend builds the localized text from
``notification_type`` + ``context`` through i18n, so the same row reads German
for a German user and English for an English one.
"""
from __future__ import annotations

from django.conf import settings
from django.db import models


class Notification(models.Model):
    TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED = 'crop_species_proposal_accepted'
    TYPE_CROP_SPECIES_PROPOSAL_REJECTED = 'crop_species_proposal_rejected'
    TYPE_CROP_SPECIES_PROPOSAL_SUBMITTED = 'crop_species_proposal_submitted'
    TYPE_MODERATOR_REQUEST_SUBMITTED = 'moderator_request_submitted'
    # The public crop-library moderator role (#2923).
    TYPE_MODERATOR_REQUEST_APPROVED = 'moderator_request_approved'
    TYPE_MODERATOR_REQUEST_REJECTED = 'moderator_request_rejected'
    TYPE_MODERATOR_INVITATION = 'moderator_invitation'
    TYPE_MODERATOR_INVITATION_ACCEPTED = 'moderator_invitation_accepted'
    TYPE_MODERATOR_INVITATION_DECLINED = 'moderator_invitation_declined'
    TYPE_MODERATOR_ROLE_REMOVED = 'moderator_role_removed'
    TYPE_PUBLIC_CROP_REMOVED = 'public_crop_removed'
    TYPE_PUBLIC_CROP_SPECIES_RELINK_CANCELLED = 'public_crop_species_relink_cancelled'
    TYPE_CROP_SPECIES_REASSIGNED = 'crop_species_reassigned'
    TYPE_CROP_LIBRARY_SPECIES_CHANGED = 'crop_library_species_changed'
    TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED = 'public_crop_change_proposal_submitted'
    TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED = 'public_crop_change_proposal_reviewed'
    TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_CLOSED = 'public_crop_change_proposal_closed'
    TYPE_PUBLIC_CROP_TRADE_NAME_REPORTED = 'public_crop_trade_name_reported'
    # One updated row per moderator instead of one per contribution (#2419).
    TYPE_CROP_LIBRARY_MODERATION_SUMMARY = 'crop_library_moderation_summary'
    # Private messages on one crop-library contribution (#2753): a moderator's
    # question before the decision, a moderator's message after it, and the
    # contributor's reply to the moderators.
    TYPE_CONTRIBUTION_QUESTION = 'public_crop_contribution_question'
    TYPE_CONTRIBUTION_MESSAGE = 'public_crop_contribution_message'
    TYPE_CONTRIBUTION_REPLY = 'public_crop_contribution_reply'
    # Internal moderator note on a contribution (#3166); never carries note text.
    TYPE_CONTRIBUTION_INTERNAL_NOTE = 'public_crop_contribution_internal_note'
    # One per package of prepared crop-library changes and moderator (#2931).
    TYPE_CROP_LIBRARY_CHANGE_PACKAGE = 'crop_library_change_package'
    # Seven-day expiry reminder for project API tokens (#3161).
    TYPE_API_TOKEN_EXPIRING = 'api_token_expiring'
    # Community board (#2930); the topic title is added when the list is read.
    TYPE_COMMUNITY_TOPIC_CREATED = 'community_topic_created'
    TYPE_COMMUNITY_TOPIC_REPLY = 'community_topic_reply'
    TYPE_COMMUNITY_TOPIC_STATUS = 'community_topic_status'
    TYPE_COMMUNITY_VOTED_TOPIC_STATUS = 'community_voted_topic_status'
    TYPE_CHOICES = [
        (TYPE_CROP_SPECIES_PROPOSAL_ACCEPTED, 'Crop species proposal accepted'),
        (TYPE_CROP_SPECIES_PROPOSAL_REJECTED, 'Crop species proposal rejected'),
        (TYPE_CROP_SPECIES_PROPOSAL_SUBMITTED, 'Crop species proposal submitted'),
        (TYPE_MODERATOR_REQUEST_SUBMITTED, 'Moderator request submitted'),
        (TYPE_MODERATOR_REQUEST_APPROVED, 'Moderator request approved'),
        (TYPE_MODERATOR_REQUEST_REJECTED, 'Moderator request rejected'),
        (TYPE_MODERATOR_INVITATION, 'Invitation to moderate'),
        (TYPE_MODERATOR_INVITATION_ACCEPTED, 'Moderator invitation accepted'),
        (TYPE_MODERATOR_INVITATION_DECLINED, 'Moderator invitation declined'),
        (TYPE_MODERATOR_ROLE_REMOVED, 'Moderator role removed'),
        (TYPE_PUBLIC_CROP_REMOVED, 'Public crop removed'),
        (TYPE_PUBLIC_CROP_SPECIES_RELINK_CANCELLED, 'Public crop species correction cancelled'),
        (TYPE_CROP_SPECIES_REASSIGNED, 'Crop species reassigned'),
        (TYPE_CROP_LIBRARY_SPECIES_CHANGED, 'Crop library species changed'),
        (TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_SUBMITTED, 'Public crop change proposal submitted'),
        (TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_REVIEWED, 'Public crop change proposal reviewed'),
        (TYPE_PUBLIC_CROP_CHANGE_PROPOSAL_CLOSED, 'Public crop change proposal closed'),
        (TYPE_PUBLIC_CROP_TRADE_NAME_REPORTED, 'Public crop trade name reported'),
        (TYPE_CROP_LIBRARY_MODERATION_SUMMARY, 'Crop library moderation summary'),
        (TYPE_CONTRIBUTION_QUESTION, 'Moderator question on a contribution'),
        (TYPE_CONTRIBUTION_MESSAGE, 'Moderator message on a contribution'),
        (TYPE_CONTRIBUTION_REPLY, 'Contributor reply on a contribution'),
        (TYPE_CONTRIBUTION_INTERNAL_NOTE, 'Internal note on a contribution'),
        (TYPE_CROP_LIBRARY_CHANGE_PACKAGE, 'Crop library changes prepared for confirmation'),
        (TYPE_API_TOKEN_EXPIRING, 'API token expiring soon'),
        (TYPE_COMMUNITY_TOPIC_CREATED, 'New community topic'),
        (TYPE_COMMUNITY_TOPIC_REPLY, 'Reply to an own community topic'),
        (TYPE_COMMUNITY_TOPIC_STATUS, 'Status change of an own community topic'),
        (TYPE_COMMUNITY_VOTED_TOPIC_STATUS, 'Status change of a voted community topic'),
    ]

    TARGET_CROP = 'crop'
    TARGET_PUBLIC_CROP = 'public_crop'
    TARGET_CROP_SPECIES = 'crop_species'
    TARGET_PUBLIC_LIBRARY_MODERATION = 'public_library_moderation'
    # A crop-library contribution (``PublicCropChangeProposal``), #2753.
    TARGET_CONTRIBUTION = 'public_crop_contribution'
    # API tokens section in account settings (#3161).
    TARGET_API_TOKENS = 'api_tokens'
    TARGET_COMMUNITY_TOPIC = 'community_topic'
    TARGET_TYPE_CHOICES = [
        (TARGET_CROP, 'Project crop'),
        (TARGET_PUBLIC_CROP, 'Public crop'),
        (TARGET_CROP_SPECIES, 'Crop species'),
        (TARGET_PUBLIC_LIBRARY_MODERATION, 'Public library moderation queue'),
        (TARGET_CONTRIBUTION, 'Crop library contribution'),
        (TARGET_API_TOKENS, 'API tokens in account settings'),
        (TARGET_COMMUNITY_TOPIC, 'Community topic'),
    ]

    recipient = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='notifications',
    )
    notification_type = models.CharField(max_length=64, choices=TYPE_CHOICES)
    message = models.TextField(
        help_text='English fallback text for admin/API consumers; the app UI localizes '
                  'notification_type + context instead.',
    )
    context = models.JSONField(
        default=dict,
        blank=True,
        help_text='Placeholder values for the localized message, e.g. {"name": "Pumpkin"}.',
    )
    target_type = models.CharField(max_length=32, choices=TARGET_TYPE_CHOICES, blank=True)
    target_id = models.IntegerField(null=True, blank=True)
    is_read = models.BooleanField(default=False)
    visible_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text=(
            'Earliest timestamp when this notification becomes visible to the '
            'recipient; null means immediately visible (#2380).'
        ),
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at', '-id']
        indexes = [
            # The bell polls "my unread count" on every app load, so the
            # recipient + is_read pair is the one access path worth indexing.
            models.Index(fields=['recipient', 'is_read']),
        ]

    def __str__(self) -> str:
        return f'{self.notification_type} → {self.recipient_id}'
