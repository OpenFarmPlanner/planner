"""Read side of the board: visible topics, search and the similar-topic lookup."""
from __future__ import annotations

from functools import reduce
from operator import add, and_, or_
from typing import Any

from django.db.models import (
    Case,
    Count,
    Exists,
    F,
    IntegerField,
    Max,
    OuterRef,
    Q,
    QuerySet,
    Subquery,
    Value,
    When,
)
from django.db.models.functions import Coalesce

from community.models import CommunityReply, CommunityTopic, CommunityVote
from farm.utils import build_search_text, search_query_terms, spelled_out_umlaut_fragments

SORT_ACTIVITY = 'activity'
SORT_VOTES = 'votes'
_SORT_ORDER = {
    SORT_ACTIVITY: ('-last_activity_at', '-pk'),
    SORT_VOTES: ('-vote_count', '-last_activity_at', '-pk'),
}

SIMILAR_LIMIT = 5
SIMILAR_MAX_TERMS = 12
_SIMILAR_MIN_TERM_LENGTH = 3


def visible_topics(user_id: int | None) -> QuerySet[CommunityTopic]:
    """Topics that still exist publicly, with counts and the viewer's own vote.

    A topic moved to a category without voting keeps its votes in the database,
    but neither the count nor the sort order shows them.
    """
    votes = CommunityVote.objects.filter(topic=OuterRef('pk')).order_by()
    replies = (
        CommunityReply.objects.filter(topic=OuterRef('pk'), deleted_at__isnull=True)
        .order_by().values('topic')
    )
    can_be_voted = Q(category__in=CommunityTopic.VOTING_CATEGORIES)
    return (
        CommunityTopic.objects.filter(deleted_at__isnull=True)
        .select_related('created_by__public_profile', 'status_related_topic')
        .annotate(
            vote_count=Case(
                When(can_be_voted, then=Coalesce(
                    Subquery(votes.values('topic').annotate(total=Count('pk')).values('total')), 0,
                )),
                default=Value(0),
                output_field=IntegerField(),
            ),
            has_voted=(
                Exists(votes.filter(user_id=user_id)) & can_be_voted
                if user_id is not None else Value(False)
            ),
            reply_count=Coalesce(
                Subquery(replies.annotate(total=Count('pk')).values('total')), 0,
            ),
            last_activity_at=Coalesce(
                Subquery(replies.annotate(latest=Max('created_at')).values('latest')),
                F('created_at'),
            ),
        )
    )


def _term_matches(
    topics: QuerySet[CommunityTopic], term: str, fields: tuple[str, ...] = ('title', 'body'),
) -> Q:
    """Topics with ``term`` in one of ``fields``, umlauts also spelled out (docs/search.md)."""
    condition = reduce(or_, [Q(**{f'search_{field}__contains': term}) for field in fields])
    fragments = spelled_out_umlaut_fragments(term)
    if not fragments:
        return condition
    candidates = topics.filter(reduce(or_, [
        reduce(and_, [Q(**{f'search_{field}__contains': part}) for part in fragments])
        for field in fields
    ])).values_list('pk', *fields)
    return condition | Q(pk__in=[
        pk for pk, *texts in candidates
        if any(term in build_search_text(text) for text in texts)
    ])


def list_topics(user_id: int | None, filters: dict[str, Any]) -> QuerySet[CommunityTopic]:
    """Values of one filter combine with OR, filters and search with AND (docs/search.md)."""
    topics = visible_topics(user_id)
    if filters['category']:
        topics = topics.filter(category__in=filters['category'])
    if filters['status']:
        topics = topics.filter(status__in=filters['status'])
    matches = [_term_matches(topics, term) for term in search_query_terms(filters['q'])]
    if matches:
        topics = topics.filter(reduce(and_, matches))
    return topics.order_by(*_SORT_ORDER[filters['sort']])


def similar_topics(user_id: int | None, title: str) -> QuerySet[CommunityTopic]:
    """Topics whose title shares at least half of the words of ``title``, best match first."""
    terms = [
        term for term in search_query_terms(title)
        if len(term) >= _SIMILAR_MIN_TERM_LENGTH
    ][:SIMILAR_MAX_TERMS]
    if not terms:
        return CommunityTopic.objects.none()
    topics = visible_topics(user_id)
    hits = reduce(add, [
        Case(
            When(_term_matches(topics, term, ('title',)), then=1),
            default=0, output_field=IntegerField(),
        )
        for term in terms
    ])
    return (
        topics
        .annotate(hits=hits)
        .filter(hits__gte=(len(terms) + 1) // 2)
        .order_by('-hits', '-vote_count', '-pk')[:SIMILAR_LIMIT]
    )
