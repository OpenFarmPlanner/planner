"""Votes: once per account and topic, withdrawable, never naming a voter."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from django.db import IntegrityError, close_old_connections, connection, transaction
from django.test import override_settings

from community.models import CommunityTopic, CommunityVote
from community.tests.base import API, CommunityTestCase, client_for, make_user


class VoteTests(CommunityTestCase):
    def test_voting_twice_counts_once_and_withdrawing_lowers_the_count(self) -> None:
        topic = self.make_topic()
        url = f'{API}/topics/{topic.pk}/vote/'
        for _attempt in range(2):
            response = self.other_client.put(url)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.data, {'vote_count': 1, 'has_voted': True})
        self.assertEqual(self.author_client.put(url).data, {'vote_count': 2, 'has_voted': True})

        for _attempt in range(2):
            self.assertEqual(
                self.other_client.delete(url).data, {'vote_count': 1, 'has_voted': False},
            )

    def test_the_database_refuses_a_second_vote(self) -> None:
        topic = self.make_topic()
        CommunityVote.objects.create(topic=topic, user=self.other)
        with self.assertRaises(IntegrityError), transaction.atomic():
            CommunityVote.objects.create(topic=topic, user=self.other)

    def test_only_the_count_and_the_own_vote_are_visible(self) -> None:
        topic = self.make_topic()
        self.other_client.put(f'{API}/topics/{topic.pk}/vote/')
        for client, has_voted in (
            (self.anonymous_client, False), (self.author_client, False),
            (self.moderator_client, False), (self.other_client, True),
        ):
            row = client.get(f'{API}/topics/').data['results'][0]
            detail = self.detail(topic, client)
            for data in (row, detail):
                self.assertEqual((data['vote_count'], data['has_voted']), (1, has_voted))
                self.assertFalse([key for key in data if 'voter' in key or key == 'votes'])

    def test_questions_take_no_votes_and_hide_earlier_ones(self) -> None:
        question = self.make_topic('Question', category='question')
        url = f'{API}/topics/{question.pk}/vote/'
        self.assert_error(self.other_client.put(url), 409, 'voting_not_available')

        idea = self.make_topic('Idea', category='idea')
        self.other_client.put(f'{API}/topics/{idea.pk}/vote/')
        self.moderate(idea, category='question')
        self.make_topic('Newest')
        data = self.detail(idea, self.other_client)
        self.assertEqual(
            (data['vote_count'], data['has_voted'], data['can_vote']), (0, False, False),
        )
        rows = self.anonymous_client.get(f'{API}/topics/', {'sort': 'votes'}).data['results']
        self.assertEqual([row['title'] for row in rows], ['Newest', 'Idea', 'Question'])
        # A mistaken category change does not cost anybody their vote.
        self.moderate(idea, category='idea')
        self.assertEqual(self.detail(idea)['vote_count'], 1)


@pytest.mark.postgres
@pytest.mark.django_db(transaction=True)
def test_concurrent_votes_of_one_account_count_once() -> None:
    """SQLite serializes writers, so only PostgreSQL shows a race here."""
    if connection.vendor != 'postgresql':
        pytest.skip('PostgreSQL concurrency regression')
    voters = [make_user('voter-a'), make_user('voter-b')]
    topic = CommunityTopic.objects.create(
        title='T', body='B', category='idea', status='open', created_by=make_user('starter'),
    )
    attempts = [voters[index % 2] for index in range(8)]
    barrier = Barrier(len(attempts))

    def vote(user: object) -> int:
        close_old_connections()
        try:
            client = client_for(user)
            barrier.wait(timeout=10)
            return client.put(f'{API}/topics/{topic.pk}/vote/').status_code
        finally:
            close_old_connections()

    with override_settings(COMMUNITY_BOARD_WRITING_ENABLED=True):
        with ThreadPoolExecutor(max_workers=len(attempts)) as executor:
            statuses = list(executor.map(vote, attempts, timeout=60))

    assert statuses == [200] * len(attempts)
    assert topic.votes.count() == len(voters)
