from __future__ import annotations

from typing import Any

from django.conf import settings
from django.contrib.auth import get_user_model

from .models import DocumentConsent, ReleaseNoteEntry

User = get_user_model()

# Single, central place to bump a document's version. Bumping a version here
# means every user (new or existing) will be asked to re-accept that
# document, if it is in REQUIRED_DOCUMENTS; for the privacy policy it only
# changes the stamp.
# Keep in sync with the corresponding "Stand"/version string shown
# on the document's page (e.g. frontend/src/i18n/locales/de/home.json,
# legal.terms.version for DOCUMENT_TERMS).
# For a required document a new stamp and a new version always come together,
# with the same date, plus a release note with `consent_version` (CI checks all
# three). A minor clarification keeps both.
#
# Terms '2026-07-15' is only the label of the text published on 17 July 2026,
# whose German stamp has named 17 July from the start (the English page showed
# 15 July and the older text on publishing crop data until 28 July). Do not
# align it: every existing user would be asked to accept again for a label. The
# difference disappears with the next terms version.
#
# The next terms version must also name, in its release note, two changes made
# since without renewed consent (remove this paragraph then):
# - 30 July 2026 (63236b3e, #417): removed that contributors keep any rights of
#   their own in their contribution (open license for published crop data).
# - 17 September 2026 (2dd05f7e, #684): between contradicting language versions
#   the English one now prevails, no longer the German one.
# Accounts that accepted on the English page between 17 and 28 July 2026 saw the
# older text on publishing crop data (publishing consent is recorded separately).
CURRENT_VERSIONS: dict[str, str] = {
    DocumentConsent.DOCUMENT_TERMS: '2026-07-15',
    DocumentConsent.DOCUMENT_PRIVACY: '2026-12-22',
    DocumentConsent.DOCUMENT_PUBLIC_LIBRARY: '2026-07-15',
}

# Documents a user currently must have accepted the current version of to
# use the application. Add a document here once its consent flow (version
# entry above, UI copy, etc.) is actually implemented.
# Privacy policy consent is intentionally supported but not currently required.
# The July 2026 public-library update changes the contractual publication
# model and is therefore handled through the Terms consent plus the explicit
# public-library contribution consent at publish time. Add
# DocumentConsent.DOCUMENT_PRIVACY here when a future privacy-policy change
# genuinely requires active consent.
REQUIRED_DOCUMENTS: list[str] = [
    DocumentConsent.DOCUMENT_TERMS,
]


def get_current_version(document: str) -> str:
    """Return the current required version string for a document."""
    return CURRENT_VERSIONS[document]


def get_accepted_version(user: User, document: str) -> str | None:
    """Return the version of `document` the user most recently accepted, if any."""
    record = DocumentConsent.objects.filter(user=user, document=document).order_by('-accepted_at').first()
    return record.version if record else None


def has_accepted_current(user: User, document: str) -> bool:
    """Return whether the user has accepted the current version of `document`."""
    return get_accepted_version(user, document) == get_current_version(document)


def get_pending_consent_documents(user: User) -> list[str]:
    """Return the required documents whose current version the user has not yet accepted."""
    if not user.is_authenticated:
        return []
    return [document for document in REQUIRED_DOCUMENTS if not has_accepted_current(user, document)]


def record_acceptance(user: User, document: str) -> DocumentConsent:
    """Record that the user accepted the current version of `document`."""
    return DocumentConsent.objects.create(user=user, document=document, version=get_current_version(document))


def is_consent_notice(legal_document: str, consent_version: str) -> bool:
    """Whether a legal release note belongs to a change the consent page asks to accept.

    Such a note is explained on the consent page and is never announced by the
    What's New overview. A note for a document that is not required stays announced,
    because no consent page would ever show it.
    """
    return bool(consent_version) and legal_document in REQUIRED_DOCUMENTS


def get_pending_consent_changes(user: User, language: str) -> dict[str, list[dict[str, Any]]]:
    """Per pending document, what changed since the version the user accepted, newest first.

    The texts come from the activated release notes. A document without any
    (for example before activation) is left out.
    """
    changes: dict[str, list[dict[str, Any]]] = {}
    for document in REQUIRED_DOCUMENTS:
        accepted = get_accepted_version(user, document) or ''
        current = get_current_version(document)
        if accepted == current:
            continue
        notices = ReleaseNoteEntry.objects.filter(
            environment=settings.DEPLOYMENT_ENVIRONMENT,
            available=True,
            legal_document=document,
            consent_version__gt=accepted,
            consent_version__lte=current,
        ).order_by('-consent_version', 'entry_id')
        items = [
            {
                'id': notice.entry_id,
                'version': notice.consent_version,
                'title': notice.text[language].get('title'),
                'summary': notice.text[language]['summary'],
                'details': notice.text[language].get('details'),
            }
            for notice in notices
        ]
        if items:
            changes[document] = items
    return changes
