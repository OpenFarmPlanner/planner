"""Risk-based routing of crop-library contributions into live and reviewed parts (#2419).

A contribution from a project crop (publish, push part of a sync, push while
linking) is judged per coherent field group, against the entry's actual
effective value and provenance. Each group either goes live or into one
consolidated change proposal; the decision depends on who contributes
(:class:`ContributionPolicy`) and on what the group changes.

Quality of a value and trust in a contributor are separate: a trusted
contributor may change unprotected values, but protected values, removals,
identity changes and every other high-risk change are still reviewed for
everyone without moderator rights. Nothing here promotes an account; the
contributor tier only ever follows a moderator's explicit decision. See
docs/account-trust-levels.md#risk-based-contributions.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from django.db.models import Q

from accounts.models import AccountTrustProfile
from accounts.trust import (
    contributor_trust_enabled,
    is_direct_publication_enabled,
    resolve_trust_level,
)
from crops.permissions import is_public_library_moderator
from farm.growth_durations import GROWTH_DURATION_FIELDS
from farm.services.crop_inheritance import is_unset_crop_value
from farm.services.public_crop_values import same_snapshot_value

if TYPE_CHECKING:
    from rest_framework.request import Request

    from farm.models import PublicCrop

TIER_MODERATOR = 'moderator'
TIER_DIRECT_TOKEN = 'direct_token'
TIER_TRUSTED = 'trusted'
TIER_ORDINARY = 'ordinary'
TIER_REVIEW_REQUIRED = 'review_required'
TIER_CONTRIBUTIONS_DISABLED = 'contributions_disabled'
TIER_API_TOKEN = 'api_token'
TIER_DECLARED_AGENT = 'declared_agent'
# Service callers that only state "moderated or not" (tests, internal callers).
TIER_LEGACY_LIVE = 'legacy_live'
TIER_LEGACY_REVIEWED = 'legacy_reviewed'

ROUTE_LIVE = 'live'
ROUTE_REVIEW = 'review'

REASON_MISSING_VALUE = 'missing_value'
REASON_SAME_AS_INHERITED = 'same_as_inherited'
REASON_TRUSTED_CONTRIBUTOR = 'trusted_contributor'
REASON_LIBRARY_EDITOR = 'library_editor'
REASON_NEW_IDENTITY = 'new_identity'
REASON_OWN_UNUSED_ENTRY = 'own_unused_entry'
REASON_PROTECTED = 'protected'
REASON_CHANGES_EXISTING_VALUE = 'changes_existing_value'
REASON_OVERRIDES_INHERITED = 'overrides_inherited'
REASON_REMOVES_VALUE = 'removes_value'
REASON_CULTIVATION_METHODS = 'cultivation_methods'
REASON_RISKY_GROUP = 'risky_group'
REASON_SOURCES_NEED_REVIEW = 'sources_need_review'
REASON_IDENTITY = 'identity'
REASON_ACCOUNT_REVIEW_REQUIRED = 'account_review_required'
REASON_API_TOKEN = 'api_token'
REASON_DECLARED_AGENT = 'declared_agent'
REASON_DIRECT_PUBLICATION_PAUSED = 'direct_publication_paused'
REASON_NEW_GENERAL_ENTRY = 'new_general_entry'
REASON_SPECIES_PENDING = 'species_pending'
REASON_POSSIBLE_DUPLICATE = 'possible_duplicate'
REASON_IDENTITY_AMBIGUOUS = 'identity_ambiguous'
REASON_ENTRY_NOT_PUBLISHED = 'entry_not_published'
REASON_LEGACY_REVIEWED = 'moderated'

# Groups an ordinary contributor may fill in live when the entry shows no
# value for any of their fields. Everything else (free text, sources, plant
# health, neighbours, quantities such as yield and seed rate, the life
# cycle, cultivation methods and the botanical identity) is reviewed: those
# are where wrong values did the most damage, or where a value can carry spam.
ORDINARY_LOW_RISK_GROUPS = frozenset({
    'seed_type',
    'nutrient_demand',
    *GROWTH_DURATION_FIELDS.values(),
    'harvest_duration_days',
    'germination_temperature_optimal',
    'germination_temperature_min_c',
    'germination_days',
    'germination_requirements',
    'stratification_days',
    'stratification_temperature',
    'light_requirement',
    'water_requirement',
    'winter_hardiness',
    'average_harvest_piece_weight_g',
    'average_harvest_bunch_weight_g',
    'distance_within_row_m',
    'row_spacing_m',
    'sowing_depth',
    'thousand_kernel_weight_g',
})

_IDENTITY_GROUPS = frozenset({'variety', 'name'})
_CULTIVATION_GROUP = 'cultivation'


@dataclass(frozen=True)
class ContributionPolicy:
    """Who contributes, as far as routing is concerned; resolved once per request."""

    tier: str
    direct_publication_enabled: bool = True
    user: Any = None

    @classmethod
    def legacy(cls, *, require_moderation: bool, user: Any = None) -> ContributionPolicy:
        """The policy of a caller that only states whether the write is moderated."""
        return cls(tier=TIER_LEGACY_REVIEWED if require_moderation else TIER_LEGACY_LIVE, user=user)

    @property
    def contributions_disabled(self) -> bool:
        return self.tier == TIER_CONTRIBUTIONS_DISABLED

    @property
    def review_reason(self) -> str | None:
        """Why every group of this caller is reviewed, or ``None`` when groups are judged."""
        if self.tier == TIER_REVIEW_REQUIRED:
            return REASON_ACCOUNT_REVIEW_REQUIRED
        if self.tier == TIER_API_TOKEN:
            return REASON_API_TOKEN
        if self.tier == TIER_DECLARED_AGENT:
            return REASON_DECLARED_AGENT
        if self.tier == TIER_LEGACY_REVIEWED:
            return REASON_LEGACY_REVIEWED
        if self.tier == TIER_ORDINARY and not self.direct_publication_enabled:
            return REASON_DIRECT_PUBLICATION_PAUSED
        return None

    @property
    def reviews_everything(self) -> bool:
        return self.review_reason is not None or self.contributions_disabled

    @property
    def publishes_everything(self) -> bool:
        """Library editors: every group goes live, protected ones only with moderator rights."""
        return self.tier in (TIER_MODERATOR, TIER_DIRECT_TOKEN, TIER_LEGACY_LIVE)

    @property
    def records_live_contributions(self) -> bool:
        """Whether a live write is recorded as a contribution for the moderators' feed."""
        return self.tier in (TIER_ORDINARY, TIER_TRUSTED)

    @property
    def may_publish_new_identity(self) -> bool:
        """Whether a new, unambiguous variety may be published live by this caller."""
        return not self.reviews_everything

    def as_payload(self) -> dict[str, Any]:
        return {
            'tier': self.tier,
            'direct_publication_enabled': self.direct_publication_enabled,
            'reviews_everything': self.reviews_everything,
        }


def resolve_contribution_policy(request: Request) -> ContributionPolicy:
    """The contribution policy of the request's caller.

    Read on every request, so a moderator's trust decision and the emergency
    switch take effect immediately. An ordinary project API token is always
    reviewed; only a superuser's opted-in direct-edit token (#1650) writes
    live, and that never follows from trust. ``X-Client-Declared-Type: agent``
    only ever makes routing stricter.
    """
    from farm.agent_api.permissions import client_declared_as_agent, get_request_api_token

    user = getattr(request, 'user', None)
    if not contributor_trust_enabled():
        # Inactive (#2419 activation): queued or live exactly as before.
        from farm.crops.moderation import requires_moderation_queue

        return ContributionPolicy.legacy(
            require_moderation=requires_moderation_queue(request), user=user,
        )
    token = get_request_api_token(request)
    if (
        token is not None
        and user is not None
        and user.is_authenticated
        and resolve_trust_level(user) == AccountTrustProfile.TRUST_CONTRIBUTIONS_DISABLED
    ):
        # A moderator's decision holds for the account's tokens as well.
        return ContributionPolicy(tier=TIER_CONTRIBUTIONS_DISABLED, user=user)
    if token is not None:
        tier = TIER_DIRECT_TOKEN if token.edits_library_directly() else TIER_API_TOKEN
        return ContributionPolicy(tier=tier, user=user)
    if user is None or not user.is_authenticated:
        return ContributionPolicy(tier=TIER_REVIEW_REQUIRED, user=user)
    level = resolve_trust_level(user)
    if level == AccountTrustProfile.TRUST_CONTRIBUTIONS_DISABLED:
        return ContributionPolicy(tier=TIER_CONTRIBUTIONS_DISABLED, user=user)
    if level == AccountTrustProfile.TRUST_REVIEW_REQUIRED:
        return ContributionPolicy(tier=TIER_REVIEW_REQUIRED, user=user)
    is_editor = level == AccountTrustProfile.TRUST_ESTABLISHED and is_public_library_moderator(user)
    if is_editor:
        return ContributionPolicy(tier=TIER_MODERATOR, user=user)
    if client_declared_as_agent(request):
        return ContributionPolicy(tier=TIER_DECLARED_AGENT, user=user)
    if level == AccountTrustProfile.TRUST_ESTABLISHED:
        return ContributionPolicy(tier=TIER_TRUSTED, user=user)
    return ContributionPolicy(
        tier=TIER_ORDINARY, direct_publication_enabled=is_direct_publication_enabled(), user=user,
    )


@dataclass(frozen=True)
class GroupRoute:
    group: str
    fields: tuple[str, ...]
    route: str
    reason: str

    def as_dict(self) -> dict[str, Any]:
        return {
            'group': self.group, 'fields': list(self.fields),
            'route': self.route, 'reason': self.reason,
        }


@dataclass(frozen=True)
class ContributionRouting:
    """The route of every field group of one contribution."""

    routes: tuple[GroupRoute, ...] = ()
    # Set when the contribution as a whole (not a group) needs review.
    whole_review_reason: str | None = None
    # Set when a whole new entry goes live (a trusted contributor's new,
    # unambiguous entry, which has no inherited or protected value yet).
    whole_live_reason: str | None = None
    _field_routes: dict[str, str] = field(default_factory=dict, compare=False, repr=False)

    @classmethod
    def build(
        cls,
        routes: Iterable[GroupRoute],
        *,
        whole_review_reason: str | None = None,
        whole_live_reason: str | None = None,
    ) -> ContributionRouting:
        routes = tuple(routes)
        field_routes = {name: route.route for route in routes for name in route.fields}
        return cls(
            routes=routes,
            whole_review_reason=whole_review_reason,
            whole_live_reason=whole_live_reason,
            _field_routes=field_routes,
        )

    def route_of(self, field_name: str) -> str | None:
        return self._field_routes.get(field_name)

    @property
    def live_groups(self) -> list[str]:
        return [route.group for route in self.routes if route.route == ROUTE_LIVE]

    @property
    def review_groups(self) -> list[str]:
        return [route.group for route in self.routes if route.route == ROUTE_REVIEW]

    def split(self, data: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        """``data`` divided into its live and its reviewed fields; unrouted fields are dropped."""
        live = {key: value for key, value in data.items() if self.route_of(key) == ROUTE_LIVE}
        review = {key: value for key, value in data.items() if self.route_of(key) == ROUTE_REVIEW}
        return live, review

    def as_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            'whole_review_reason': self.whole_review_reason,
            'groups': [route.as_dict() for route in self.routes],
        }
        if self.whole_live_reason is not None:
            payload['whole_live_reason'] = self.whole_live_reason
        return payload


def _review(group: str, fields: tuple[str, ...], reason: str) -> GroupRoute:
    return GroupRoute(group=group, fields=fields, route=ROUTE_REVIEW, reason=reason)


def _live(group: str, fields: tuple[str, ...], reason: str) -> GroupRoute:
    return GroupRoute(group=group, fields=fields, route=ROUTE_LIVE, reason=reason)


def _removes_cultivation_method(
    states: Mapping[str, Mapping[str, Any]], values: Mapping[str, Any],
) -> bool:
    if 'cultivation_types' not in values:
        return False
    current = states.get('cultivation_types', {}).get('effective') or []
    proposed = values.get('cultivation_types') or []
    return any(method not in proposed for method in current)


def _group_has_effective_value(
    group_fields: Iterable[str], states: Mapping[str, Mapping[str, Any]],
) -> bool:
    return any(
        not is_unset_crop_value(states.get(name, {}).get('effective')) for name in group_fields
    )


def _group_has_inherited_value(
    group_fields: Iterable[str], states: Mapping[str, Mapping[str, Any]],
) -> bool:
    return any(
        states.get(name, {}).get('inherited_from') is not None
        and not is_unset_crop_value(states.get(name, {}).get('effective'))
        for name in group_fields
    )


def _has_reviewed_or_curated_provenance(public_crop: PublicCrop) -> bool:
    from farm.services.public_crop_provenance import PROVENANCE_REVIEWED_STATUSES

    provenance = public_crop.field_provenance
    if not isinstance(provenance, Mapping):
        return False
    return any(
        isinstance(meta, Mapping) and meta.get('status') in PROVENANCE_REVIEWED_STATUSES
        for meta in provenance.values()
    )


def is_own_unused_entry(public_crop: PublicCrop, user: Any) -> bool:
    """Whether ``public_crop`` is ``user``'s own published entry nobody else relies on (#2578).

    Evaluated on every request without a time window. All four conditions must
    hold:
    - no active crop in a project ``user`` is not a member of links to it;
    - no other account (or erased author) has a revision or an approved /
      partially-approved proposal on the entry;
    - no field group of the entry has ``reviewed`` or ``curated`` provenance;
    - for a general entry: no published variety from another account (or
      erased author) inherits from it.
    """
    from farm.models import (
        Crop,
        ProjectMembership,
        PublicCropChangeProposal,
        PublicCropRevision,
    )
    from farm.models import PublicCrop as PublicCropModel

    user_id = getattr(user, 'pk', None)
    if (
        user_id is None
        or public_crop.status != PublicCropModel.STATUS_PUBLISHED
        or public_crop.created_by_id != user_id
        or _has_reviewed_or_curated_provenance(public_crop)
    ):
        return False
    other_actor = Q(created_by_id__isnull=True) | ~Q(created_by_id=user_id)
    if PublicCropRevision.objects.filter(
        public_crop_id=public_crop.pk,
    ).filter(other_actor).exists():
        return False
    other_proposer = Q(proposed_by_id__isnull=True) | ~Q(proposed_by_id=user_id)
    if PublicCropChangeProposal.objects.filter(
        public_crop_id=public_crop.pk,
        status__in=(
            PublicCropChangeProposal.STATUS_APPROVED,
            PublicCropChangeProposal.STATUS_PARTIALLY_APPROVED,
        ),
    ).filter(other_proposer).exists():
        return False
    member_projects = ProjectMembership.objects.filter(user_id=user_id).values('project_id')
    if Crop.objects.filter(
        source_public_crop_id=public_crop.pk,
    ).exclude(project_id__in=member_projects).exists():
        return False
    is_general = not (public_crop.variety_normalized or (public_crop.variety or '').strip())
    if is_general and public_crop.crop_species_id is not None:
        return not (
            PublicCropModel.objects.filter(
                crop_species_id=public_crop.crop_species_id,
                status=PublicCropModel.STATUS_PUBLISHED,
            )
            .exclude(variety_normalized='')
            .filter(other_actor)
            .exists()
        )
    return True


def _changes_of(
    proposed_fields: tuple[str, ...],
    values: Mapping[str, Any],
    states: Mapping[str, Mapping[str, Any]],
    fallbacks: Mapping[str, Any],
) -> set[str]:
    from farm.services.public_crop_proposals import _field_change

    return {
        _field_change(name, states[name], values[name], fallbacks.get(name))
        for name in proposed_fields
    }


def _removes_value(
    group: str, changes: set[str], states: Mapping[str, Mapping[str, Any]],
    values: Mapping[str, Any],
) -> bool:
    from farm.services.public_crop_proposals import CHANGE_INHERITS, CHANGE_REMOVED

    if changes & {CHANGE_REMOVED, CHANGE_INHERITS}:
        return True
    return group == _CULTIVATION_GROUP and _removes_cultivation_method(states, values)


def _ordinary_group_restriction(group: str, *, sourced: bool = False) -> str | None:
    """Why an ordinary contributor may never publish ``group`` live, or ``None``.

    Citing a source never changes routing or status (#2579): a live group
    carries its contributor source live as unreviewed community provenance,
    while a reviewed group carries it in ``proposal.proposed_provenance``.
    ``sourced`` is kept in the signature only for caller compatibility.
    """
    del sourced
    if group == _CULTIVATION_GROUP:
        return REASON_CULTIVATION_METHODS
    if group not in ORDINARY_LOW_RISK_GROUPS:
        return REASON_RISKY_GROUP
    return None


def _ordinary_addition_reason(
    group: str,
    group_fields: tuple[str, ...],
    changes: set[str],
    states: Mapping[str, Mapping[str, Any]],
    *,
    sourced: bool,
    own_unused: bool = False,
) -> tuple[str, str]:
    """``(route, reason)`` of a group an ordinary contributor adds or changes."""
    from farm.services.public_crop_proposals import (
        CHANGE_CHANGED,
        CHANGE_OVERRIDES_INHERITED,
        CHANGE_SAME_AS_INHERITED,
        CHANGE_UNCHANGED,
    )

    if CHANGE_OVERRIDES_INHERITED in changes:
        return ROUTE_REVIEW, REASON_OVERRIDES_INHERITED
    if changes <= {CHANGE_SAME_AS_INHERITED, CHANGE_UNCHANGED}:
        return ROUTE_LIVE, REASON_SAME_AS_INHERITED
    if own_unused:
        if _group_has_inherited_value(group_fields, states):
            return ROUTE_REVIEW, REASON_OVERRIDES_INHERITED
        restriction = _ordinary_group_restriction(group, sourced=sourced)
        if restriction is not None:
            return ROUTE_REVIEW, restriction
        if _group_has_effective_value(group_fields, states):
            return ROUTE_LIVE, REASON_OWN_UNUSED_ENTRY
        return ROUTE_LIVE, REASON_MISSING_VALUE
    if CHANGE_CHANGED in changes or _group_has_effective_value(group_fields, states):
        return ROUTE_REVIEW, REASON_CHANGES_EXISTING_VALUE
    restriction = _ordinary_group_restriction(group, sourced=sourced)
    if restriction is not None:
        return ROUTE_REVIEW, restriction
    return ROUTE_LIVE, REASON_MISSING_VALUE


def _ordinary_removal_reason(
    group: str,
    group_fields: tuple[str, ...],
    changes: set[str],
    states: Mapping[str, Mapping[str, Any]],
    *,
    sourced: bool,
    own_unused: bool,
) -> tuple[str, str]:
    from farm.services.public_crop_proposals import (
        CHANGE_INHERITS,
        CHANGE_OVERRIDES_INHERITED,
        CHANGE_REMOVED,
        CHANGE_UNCHANGED,
    )

    if not own_unused or _ordinary_group_restriction(group, sourced=sourced) is not None:
        return ROUTE_REVIEW, REASON_REMOVES_VALUE
    pure_removal = changes <= {CHANGE_REMOVED, CHANGE_INHERITS, CHANGE_UNCHANGED}
    if CHANGE_OVERRIDES_INHERITED in changes or (
        _group_has_inherited_value(group_fields, states) and not pure_removal
    ):
        return ROUTE_REVIEW, REASON_OVERRIDES_INHERITED
    return ROUTE_LIVE, REASON_OWN_UNUSED_ENTRY


def _route_group(
    policy: ContributionPolicy,
    *,
    group: str,
    group_fields: tuple[str, ...],
    values: Mapping[str, Any],
    states: Mapping[str, Mapping[str, Any]],
    fallbacks: Mapping[str, Any],
    protected: bool,
    sourced: bool,
    own_unused: bool = False,
) -> GroupRoute:
    from farm.services.public_crop_provenance import can_write_protected_public_crop

    proposed_fields = tuple(name for name in group_fields if name in values)
    if policy.publishes_everything:
        if protected and not can_write_protected_public_crop(policy.user):
            return _review(group, proposed_fields, REASON_PROTECTED)
        return _live(group, proposed_fields, REASON_LIBRARY_EDITOR)
    reason = policy.review_reason
    if reason is None and group in _IDENTITY_GROUPS:
        reason = REASON_IDENTITY
    elif reason is None and protected:
        reason = REASON_PROTECTED
    if reason is not None:
        return _review(group, proposed_fields, reason)
    changes = _changes_of(proposed_fields, values, states, fallbacks)
    removes = _removes_value(group, changes, states, values)
    if policy.tier == TIER_TRUSTED:
        if removes:
            if own_unused:
                return _live(group, proposed_fields, REASON_OWN_UNUSED_ENTRY)
            return _review(group, proposed_fields, REASON_REMOVES_VALUE)
        return _live(group, proposed_fields, REASON_TRUSTED_CONTRIBUTOR)
    if removes:
        route, reason = _ordinary_removal_reason(
            group, group_fields, changes, states, sourced=sourced, own_unused=own_unused,
        )
    else:
        route, reason = _ordinary_addition_reason(
            group, group_fields, changes, states, sourced=sourced, own_unused=own_unused,
        )
    return GroupRoute(group=group, fields=proposed_fields, route=route, reason=reason)


def route_field_groups(
    policy: ContributionPolicy,
    *,
    values: Mapping[str, Any],
    states: Mapping[str, Mapping[str, Any]],
    fallbacks: Mapping[str, Any],
    protected_groups: Collection[str] = (),
    sourced_groups: Collection[str] = (),
    own_unused: bool = False,
) -> ContributionRouting:
    """Route every field group ``values`` touches.

    ``states`` holds, for every field of those groups, the entry's stored and
    effective value (see ``public_crop_proposals._field_states``); ``fallbacks``
    the value a variety would inherit while its own is unset.
    """
    from farm.services.public_crop_proposals import proposal_field_groups

    routes = [
        _route_group(
            policy,
            group=group,
            group_fields=group_fields,
            values=values,
            states=states,
            fallbacks=fallbacks,
            protected=group in protected_groups,
            sourced=group in sourced_groups,
            own_unused=own_unused,
        )
        for group, group_fields in proposal_field_groups(values.keys())
    ]
    return ContributionRouting.build(routes)


def route_entry_edit(
    policy: ContributionPolicy,
    *,
    public_crop: PublicCrop,
    species_entry: PublicCrop | None,
    changes: Mapping[str, Any],
    sourced_groups: Collection[str] = (),
) -> ContributionRouting:
    """Route the changed values ``changes`` of an existing entry."""
    from farm.services.public_crop_proposals import _fallback_value, _field_states, _group_fields
    from farm.services.public_crop_provenance import protected_groups_touched
    from farm.services.public_crops import build_public_crop_snapshot

    if not changes:
        return ContributionRouting.build(())
    snapshot = build_public_crop_snapshot(public_crop)
    species_snapshot = build_public_crop_snapshot(species_entry) if species_entry else {}
    states = _field_states(snapshot, _group_fields(changes.keys()), species_entry, species_snapshot)
    fallbacks = {
        name: _fallback_value(name, species_entry, species_snapshot) for name in states
    }
    protected = protected_groups_touched(public_crop, changes.keys(), species_entry=species_entry)
    own_unused = (
        not policy.publishes_everything
        and policy.review_reason is None
        and is_own_unused_entry(public_crop, policy.user)
    )
    return route_field_groups(
        policy,
        values=changes,
        states=states,
        fallbacks=fallbacks,
        protected_groups=set(protected),
        sourced_groups=sourced_groups,
        own_unused=own_unused,
    )


def route_new_general_entry(
    policy: ContributionPolicy,
    *,
    payload: Mapping[str, Any],
    sourced_groups: Collection[str] = (),
    identity_review_reason: str | None = None,
) -> ContributionRouting:
    """Route a brand-new general (species-level) entry for an official species (#2578).

    Every populated field group is a missing value on an empty entry: the
    caller's tier publishes its live groups with the identity (ordinary:
    ``ORDINARY_LOW_RISK_GROUPS``; trusted: all unprotected groups) and queues
    everything else into one paired pending proposal.
    """
    return route_new_variety(
        policy,
        payload=payload,
        general_entry=None,
        sourced_groups=sourced_groups,
        identity_review_reason=identity_review_reason,
    )


def route_new_variety(
    policy: ContributionPolicy,
    *,
    payload: Mapping[str, Any],
    general_entry: PublicCrop | None,
    sourced_groups: Collection[str] = (),
    identity_review_reason: str | None = None,
) -> ContributionRouting:
    """Route a new entry (variety inheriting from ``general_entry``, or new general entry).

    The entry's identity goes live for a caller who may publish directly once
    no exact identity safeguard or species-status check found a blocker
    (``identity_review_reason``). Each populated value is judged against what
    the entry inherits (empty for a new general entry), so overriding a
    meaningful general value is reviewed while a genuinely missing low-risk
    value goes live with the identity.
    """
    from farm.services.public_crop_proposals import _fallback_value, _field_states, _group_fields
    from farm.services.public_crop_provenance import field_group_key, is_group_protected_on_entry
    from farm.services.public_crops import PUBLIC_CROP_EDITABLE_FIELDS, build_public_crop_snapshot

    if policy.publishes_everything:
        whole_reason = None
    elif policy.review_reason is not None:
        whole_reason = policy.review_reason
    else:
        whole_reason = identity_review_reason
    if whole_reason is not None:
        return ContributionRouting.build((), whole_review_reason=whole_reason)
    values = {
        name: value for name, value in payload.items()
        if name in PUBLIC_CROP_EDITABLE_FIELDS and name not in _IDENTITY_GROUPS
        and not is_unset_crop_value(value)
    }
    general_snapshot = build_public_crop_snapshot(general_entry) if general_entry else {}
    states = _field_states({}, _group_fields(values.keys()), general_entry, general_snapshot)
    fallbacks = {
        name: _fallback_value(name, general_entry, general_snapshot) for name in states
    }
    # Only an override of a protected general value is protected: a value the
    # general entry does not have is not protected by it.
    protected = set()
    for name, value in values.items():
        group = field_group_key(name)
        fallback = fallbacks.get(name)
        if (
            general_entry is not None and is_group_protected_on_entry(general_entry, group)
            and not is_unset_crop_value(fallback)
            and not same_snapshot_value(value, fallback, field=name)
        ):
            protected.add(group)
    routing = route_field_groups(
        policy,
        values=values,
        states=states,
        fallbacks=fallbacks,
        protected_groups=protected,
        sourced_groups=sourced_groups,
    )
    return ContributionRouting.build(routing.routes)


@dataclass
class ContributionOutcome:
    """What one contribution published directly and what it queued for review."""

    routing: ContributionRouting = field(default_factory=ContributionRouting)
    live_contribution: Any = None

    def as_payload(self, proposal: Any = None) -> dict[str, Any]:
        """The client's explanation of a (possibly mixed) result, in field groups."""
        live = [route.as_dict() for route in self.routing.routes if route.route == ROUTE_LIVE]
        pending = (
            [route.as_dict() for route in self.routing.routes if route.route == ROUTE_REVIEW]
            if proposal is not None else []
        )
        return {
            'live_groups': live,
            'pending_groups': pending,
            'whole_review_reason': (
                self.routing.whole_review_reason if proposal is not None else None
            ),
            'whole_live_reason': self.routing.whole_live_reason,
            'live_contribution': (
                self.live_contribution.pk if self.live_contribution is not None else None
            ),
        }
