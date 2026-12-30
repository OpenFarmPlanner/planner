"""Moderation: the board's own permission, statuses, reasons, links and locks."""
from __future__ import annotations

from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction

from community.models import CommunityTopic
from community.permissions import community_moderators, is_community_moderator
from community.tests.base import API, CommunityTestCase, client_for, make_user
from crops.permissions import grant_public_library_moderator_access

User = get_user_model()


class ModeratorPermissionTests(CommunityTestCase):
    def test_a_crop_library_moderator_has_no_rights_on_the_board(self) -> None:
        topic = self.make_topic()
        reply = self.make_reply(topic)
        library_moderator = make_user('library')
        grant_public_library_moderator_access(library_moderator)
        staff = make_user('staff')
        User.objects.filter(pk=staff.pk).update(is_staff=True)

        for user in (library_moderator, staff):
            user = User.objects.get(pk=user.pk)
            client = client_for(user)
            with self.subTest(user=user.username):
                self.assertFalse(self.detail(topic, client)['can_moderate'])
                self.assert_error(
                    client.patch(
                        f'{API}/topics/{topic.pk}/moderation/', {'status': 'confirmed'},
                    ),
                    403, 'community_moderator_required',
                )
                for url in (f'{API}/topics/{topic.pk}/', f'{API}/replies/{reply.pk}/'):
                    self.assert_error(client.delete(url), 403, 'post_owner_required')
                self.assertNotIn(user, community_moderators())
        topic.refresh_from_db()
        self.assertEqual((topic.status, topic.deleted_at), ('reported', None))

    def test_the_permission_and_superusers_moderate(self) -> None:
        superuser = User.objects.create_superuser(username='root', email='r@x.example')
        inactive = User.objects.create_superuser(username='gone', is_active=False)
        self.assertEqual(set(community_moderators()), {self.moderator, superuser})
        self.assertTrue(is_community_moderator(superuser))
        self.assertFalse(is_community_moderator(inactive))

    def test_the_board_permission_gives_no_crop_library_rights(self) -> None:
        from crops.permissions import is_public_library_moderator

        self.assertFalse(is_public_library_moderator(self.moderator))


class StatusTests(CommunityTestCase):
    def test_each_category_accepts_exactly_its_statuses(self) -> None:
        every_status = {value for value, _label in CommunityTopic.STATUS_CHOICES}
        expected = {
            'bug': {'reported', 'confirmed', 'fixed', 'closed'},
            'idea': {'open', 'planned', 'implemented', 'not_planned'},
            'question': {'open', 'answered'},
        }
        for category, allowed in expected.items():
            topic = self.make_topic(category=category)
            for status in sorted(every_status):
                with self.subTest(category=category, status=status):
                    needs_reason = status in {'closed', 'not_planned'}
                    response = self.moderate(
                        topic, status=status,
                        **({'status_reason': 'Because'} if needs_reason else {}),
                    )
                    if status in allowed:
                        self.assertEqual(response.data['status'], status)
                    else:
                        self.assert_error(response, 400, 'status_not_in_category')

    def test_the_database_refuses_a_status_of_another_category(self) -> None:
        topic = self.make_topic()
        with self.assertRaises(IntegrityError), transaction.atomic():
            CommunityTopic.objects.filter(pk=topic.pk).update(status='answered')

    def test_a_new_category_starts_at_its_initial_status(self) -> None:
        topic = self.make_topic()
        moved = self.moderate(topic, category='idea')
        self.assertEqual((moved.data['category'], moved.data['status']), ('idea', 'open'))
        moved = self.moderate(topic, category='question', status='answered')
        self.assertEqual((moved.data['category'], moved.data['status']), ('question', 'answered'))

    def test_closing_needs_a_public_reason_that_disappears_again(self) -> None:
        topic, original = self.make_topic(), self.make_topic('Original')
        for reason in ({}, {'status_reason': ''}, {'status_reason': '   '}):
            self.assert_error(
                self.moderate(topic, status='closed', **reason), 400, 'status_reason_required',
            )
        closed = self.moderate(
            topic, status='closed', status_reason='Duplicate: see the original.',
            status_related_topic=original.pk,
        )
        self.assertEqual(closed.status_code, 200, closed.data)
        public = self.detail(topic)
        self.assertEqual(public['status_reason'], 'Duplicate: see the original.')
        self.assertEqual(
            public['status_related_topic'], {'id': original.pk, 'title': 'Original'},
        )
        # An unrelated change keeps the reason.
        self.assertTrue(self.moderate(topic, is_locked=True).data['status_reason'])

        reopened = self.moderate(topic, status='confirmed')
        self.assertEqual(
            (reopened.data['status_reason'], reopened.data['status_related_topic']), ('', None),
        )
        self.assert_error(
            self.moderate(topic, status='fixed', status_reason='Done'),
            400, 'status_reason_not_applicable',
        )

    def test_a_reason_carries_no_link_of_its_own(self) -> None:
        topic = self.make_topic()
        for text in (
            'See https://evil.example', 'see HTTP://evil.example', 'www.evil.example',
            '[here](javascript:alert(1))', 'javascript:alert(1)', 'data:text/html,x',
            '//evil.example', '[x] (evil)', 'mailto:a@b.example', 'ftp://x',
        ):
            with self.subTest(text=text):
                response = self.moderate(topic, status='closed', status_reason=text)
                self.assertEqual(response.status_code, 400, response.data)
                self.assertEqual(response.data['status_reason'][0].code, 'links_not_allowed')
        for text in ('Missing data: please add steps.', 'Works as designed (see manual).'):
            self.assertEqual(
                self.moderate(topic, status='closed', status_reason=text).status_code, 200,
            )

    def test_a_linked_topic_must_be_another_visible_one(self) -> None:
        topic, removed = self.make_topic(), self.make_topic('Removed')
        self.moderator_client.delete(f'{API}/topics/{removed.pk}/')
        for related in (topic.pk, removed.pk, 999_999):
            self.assert_error(
                self.moderate(
                    topic, status='closed', status_reason='x', status_related_topic=related,
                ),
                400, 'related_topic_not_found',
            )

    def test_the_title_of_a_linked_topic_disappears_with_it(self) -> None:
        topic, original = self.make_topic(), self.make_topic('Removed later')
        self.moderate(
            topic, status='closed', status_reason='Duplicate', status_related_topic=original.pk,
        )
        self.moderator_client.delete(f'{API}/topics/{original.pk}/')
        self.assertIsNone(self.detail(topic)['status_related_topic'])

    def test_github_link_is_built_from_a_number(self) -> None:
        topic = self.make_topic()
        linked = self.moderate(topic, github_issue_number=2930)
        self.assertEqual(
            linked.data['github_issue_url'],
            'https://github.com/OpenFarmPlanner/planner/issues/2930',
        )
        for value in ('https://evil.example', 0, 2**40):
            self.assertEqual(self.moderate(topic, github_issue_number=value).status_code, 400)
        self.assertIsNone(self.moderate(topic, github_issue_number=None).data['github_issue_url'])


class LockTests(CommunityTestCase):
    def test_a_locked_topic_takes_no_new_replies(self) -> None:
        topic = self.make_topic()
        reply = self.make_reply(topic)
        self.assertTrue(self.moderate(topic, is_locked=True).data['is_locked'])
        url = f'{API}/topics/{topic.pk}/replies/'
        for client in (self.author_client, self.other_client, self.moderator_client):
            self.assert_error(client.post(url, {'body': 'x'}), 409, 'topic_locked')
        self.assertFalse(self.detail(topic, self.other_client)['can_reply'])
        # Own posts stay editable and votes possible.
        edited = self.other_client.patch(f'{API}/replies/{reply.pk}/', {'body': 'y'})
        self.assertEqual(edited.status_code, 200)
        self.assertEqual(self.other_client.put(f'{API}/topics/{topic.pk}/vote/').status_code, 200)

        # A form-encoded request that omits the flag must not unlock the topic.
        self.moderator_client.patch(
            f'{API}/topics/{topic.pk}/moderation/', {'status': 'confirmed'}, format='multipart',
        )
        self.assertTrue(self.detail(topic)['is_locked'])
        self.moderate(topic, is_locked=False)
        self.assertEqual(self.other_client.post(url, {'body': 'x'}).status_code, 201)
