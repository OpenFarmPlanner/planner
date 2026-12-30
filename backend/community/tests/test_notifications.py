"""In-app notifications: who is told what, once, and never about an own action."""
from __future__ import annotations

from typing import Any

from django.db import connection
from django.test.utils import CaptureQueriesContext

from community.tests.base import API, CommunityTestCase, client_for, make_moderator, make_user
from notifications.models import Notification


class NotificationTests(CommunityTestCase):
    def received(self, user: Any) -> list[str]:
        return list(
            Notification.objects.filter(recipient=user).order_by('id')
            .values_list('notification_type', flat=True)
        )

    def clear(self) -> None:
        Notification.objects.all().delete()

    def vote(self, topic: Any, *users: Any) -> None:
        for user in users:
            response = client_for(user).put(f'{API}/topics/{topic.pk}/vote/')
            self.assertEqual(response.status_code, 200)

    def test_moderators_learn_of_a_new_topic_but_not_of_their_own(self) -> None:
        second = make_moderator('second')
        self.make_topic()
        self.assertEqual(self.received(self.moderator), ['community_topic_created'])
        self.assertEqual(self.received(second), ['community_topic_created'])
        self.assertEqual(self.received(self.author), [])
        self.clear()
        self.make_topic(author=self.moderator)
        self.assertEqual(self.received(self.moderator), [])
        self.assertEqual(self.received(second), ['community_topic_created'])

    def test_the_author_has_one_unread_row_for_replies_of_others(self) -> None:
        topic = self.make_topic()
        self.make_reply(topic, author=self.author)
        self.assertEqual(self.received(self.author), [])
        self.make_reply(topic)
        first = Notification.objects.get(recipient=self.author)
        self.make_reply(topic)
        self.assertEqual(self.received(self.author), ['community_topic_reply'])
        self.assertGreater(
            Notification.objects.get(recipient=self.author).created_at, first.created_at,
        )
        Notification.objects.filter(recipient=self.author).update(is_read=True)
        self.make_reply(topic)
        self.assertEqual(self.received(self.author), ['community_topic_reply'] * 2)
        self.assertEqual(self.received(self.other), [])

    def test_fixed_tells_the_author_and_every_voter_once(self) -> None:
        topic = self.make_topic()
        voters = [make_user(f'voter{index}') for index in range(3)]
        self.vote(topic, *voters, self.author, self.moderator)
        bystander = make_user('bystander')
        self.clear()

        for _attempt in range(2):
            self.assertEqual(self.moderate(topic, status='fixed').status_code, 200)

        self.assertEqual(self.received(self.author), ['community_topic_status'])
        for voter in voters:
            self.assertEqual(self.received(voter), ['community_voted_topic_status'])
        self.assertEqual(self.received(self.moderator), [])
        self.assertEqual(self.received(bystander), [])
        self.assertEqual(
            {row.context['status'] for row in Notification.objects.all()}, {'fixed'},
        )

    def test_voters_only_hear_of_final_outcomes(self) -> None:
        expected = {
            ('bug', 'confirmed'): False, ('bug', 'fixed'): True, ('bug', 'closed'): True,
            ('idea', 'planned'): False, ('idea', 'implemented'): True,
            ('idea', 'not_planned'): True,
        }
        for (category, status), voters_are_told in expected.items():
            with self.subTest(status=status):
                topic = self.make_topic(category=category)
                self.vote(topic, self.other)
                self.clear()
                reason = {'status_reason': 'x'} if status in {'closed', 'not_planned'} else {}
                self.moderate(topic, status=status, **reason)
                self.assertEqual(self.received(self.author), ['community_topic_status'])
                self.assertEqual(
                    self.received(self.other),
                    ['community_voted_topic_status'] if voters_are_told else [],
                )

    def test_other_moderation_and_a_changed_reason_notify_nobody(self) -> None:
        topic = self.make_topic()
        self.vote(topic, self.other)
        self.moderate(topic, status='closed', status_reason='x')
        self.clear()
        self.moderate(topic, status='closed', status_reason='Clearer')
        self.moderate(topic, is_locked=True, github_issue_number=1)
        self.assertFalse(Notification.objects.exists())

    def test_a_moderator_is_not_told_about_the_own_topic(self) -> None:
        topic = self.make_topic(author=self.moderator)
        self.clear()
        self.moderate(topic, status='confirmed')
        self.assertFalse(Notification.objects.exists())

    def test_the_title_is_current_and_never_stored(self) -> None:
        topic = self.make_topic('First title')
        self.make_reply(topic)
        row = Notification.objects.get(recipient=self.author)
        self.assertNotIn('First title', f'{row.message}{row.context}')
        self.author_client.patch(f'{API}/topics/{topic.pk}/', {'title': 'Second title'})

        listed = self.author_client.get('/api/notifications/').data['results']
        self.assertEqual(listed[0]['context'], {'title': 'Second title'})
        self.assertEqual(
            (listed[0]['target_type'], listed[0]['target_id']), ('community_topic', topic.pk),
        )

    def test_notifications_disappear_with_their_topic(self) -> None:
        kept = self.make_topic('Kept')
        for remover in (self.moderator_client, self.author_client):
            topic = self.make_topic()
            remover.delete(f'{API}/topics/{topic.pk}/')
        self.assertEqual(
            set(Notification.objects.values_list('target_id', flat=True)), {kept.pk},
        )

    def test_the_list_cost_does_not_grow_with_the_topics(self) -> None:
        self.make_topic()
        # The first request of a client also loads caches the later ones reuse.
        self.moderator_client.get('/api/notifications/')
        with CaptureQueriesContext(connection) as baseline:
            self.moderator_client.get('/api/notifications/')
        for _index in range(3):
            self.make_topic()
        with self.assertNumQueries(len(baseline)):
            self.moderator_client.get('/api/notifications/')
