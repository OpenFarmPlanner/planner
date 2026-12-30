"""No response may identify an author without a public name, or a voter."""
from __future__ import annotations

import json
from typing import Any

from accounts.models import PublicProfile
from community.tests.base import API, CommunityTestCase, client_for, make_user
from farm.models import Project, ProjectMembership

TOPIC_LIST_FIELDS = {
    'id', 'title', 'excerpt', 'category', 'status', 'is_locked', 'created_by_label',
    'created_by_anonymous_number', 'is_own', 'is_edited', 'created_at', 'last_activity_at',
    'reply_count', 'vote_count', 'has_voted', 'can_vote',
}
TOPIC_FIELDS = (TOPIC_LIST_FIELDS - {'excerpt'}) | {
    'body', 'status_reason', 'status_related_topic', 'status_changed_at', 'github_issue_url',
    'can_edit', 'can_delete', 'delete_blocked_reason', 'can_reply', 'can_moderate',
}
REPLY_FIELDS = {
    'id', 'topic', 'parent', 'body', 'created_by_label', 'created_by_anonymous_number', 'is_own',
    'is_topic_starter', 'created_at', 'is_edited', 'deleted_at', 'deletion_kind', 'can_edit',
    'can_delete', 'can_moderate',
}


class PrivacyTests(CommunityTestCase):
    def _replies(self, topic_id: int, client: Any = None) -> list[dict[str, Any]]:
        client = client or self.anonymous_client
        return client.get(f'{API}/topics/{topic_id}/replies/').data['results']

    def test_responses_have_exactly_the_reviewed_fields(self) -> None:
        """A new field must be added here on purpose."""
        topic = self.make_topic()
        self.make_reply(topic)
        for client in (self.anonymous_client, self.author_client, self.moderator_client):
            row = client.get(f'{API}/topics/').data['results'][0]
            self.assertEqual(set(row), TOPIC_LIST_FIELDS)
            self.assertEqual(set(self.detail(topic, client)), TOPIC_FIELDS)
            self.assertEqual(set(self._replies(topic.pk, client)[0]), REPLY_FIELDS)

    def test_anonymous_authors_are_numbered_within_one_topic_only(self) -> None:
        third = make_user('third')
        first, second = self.make_topic('First'), self.make_topic('Second', author=third)
        for author in (self.other, third, self.other):
            self.make_reply(first, author=author)
        self.make_reply(second, author=self.other)

        numbers = [row['created_by_anonymous_number'] for row in self._replies(first.pk)]
        self.assertEqual(numbers, [2, 3, 2])
        self.assertEqual(self.detail(first)['created_by_anonymous_number'], 1)
        # The same people get other numbers elsewhere, by order of appearance.
        self.assertEqual(self.detail(second)['created_by_anonymous_number'], 1)
        self.assertEqual(self._replies(second.pk)[0]['created_by_anonymous_number'], 2)

    def test_numbers_cover_replies_on_other_pages_and_deleted_ones(self) -> None:
        topic = self.make_topic()
        gone = self.make_reply(topic)
        self.make_reply(topic, author=make_user('third'))
        self.other_client.delete(f'{API}/replies/{gone.pk}/')
        page = self.anonymous_client.get(
            f'{API}/topics/{topic.pk}/replies/', {'page_size': 1, 'page': 2},
        ).data['results']
        self.assertEqual(page[0]['created_by_anonymous_number'], 3)

    def test_a_deleted_reply_names_nobody(self) -> None:
        named = make_user('named', public_name='Berta')
        topic = self.make_topic(author=named)
        reply = self.make_reply(topic, author=named)
        self.moderator_client.delete(f'{API}/replies/{reply.pk}/')
        row = self._replies(topic.pk)[0]
        self.assertEqual(
            (row['created_by_label'], row['created_by_anonymous_number'], row['is_topic_starter']),
            ('', None, False),
        )

    def test_the_public_name_is_shown_when_chosen(self) -> None:
        topic = self.make_topic()
        PublicProfile.objects.create(user=self.author, public_display_name='Berta')
        data = self.detail(topic)
        self.assertEqual(
            (data['created_by_label'], data['created_by_anonymous_number']), ('Berta', None),
        )

    def test_no_response_contains_account_or_project_data(self) -> None:
        project = Project.objects.create(name='Secret farm', slug='secret-farm')
        for user in (self.author, self.other, self.moderator):
            ProjectMembership.objects.create(project=project, user=user, role='admin')
        reader = client_for(make_user('reader'))
        topic = self.make_topic()
        base = f'{API}/topics/{topic.pk}/'
        reply = self.other_client.post(
            f'{base}replies/', {'body': 'Reply'}, HTTP_X_PROJECT_ID=str(project.pk),
        )
        responses = [
            reply,
            self.author_client.patch(base, {'title': 'Edited'}),
            self.other_client.patch(f"{API}/replies/{reply.data['id']}/", {'body': 'Edited'}),
            self.other_client.put(f'{base}vote/'),
            self.moderate(topic, status='closed', status_reason='No bug'),
            reader.patch(base, {'title': 'x'}),
            reader.delete(base),
            reader.delete(f"{API}/replies/{reply.data['id']}/"),
            reader.patch(f'{base}moderation/', {'is_locked': True}),
            self.author_client.delete(base),
        ]
        for client in (
            self.anonymous_client, reader, self.author_client, self.other_client,
            self.moderator_client,
        ):
            responses += [client.get(url) for url in (
                f'{API}/topics/', f'{API}/topics/?sort=votes',
                f'{API}/topics/similar/?title=Edited',
                base, f'{base}replies/', '/api/notifications/',
            )]
        for response in responses:
            body = json.dumps(response.json())
            for private in (
                'private.example', 'login-', 'Firstauthor', 'Lastauthor', 'Firstother',
                'Firstmoderator', 'Secret farm', 'secret-farm', 'created_by_id', 'user_id',
                'deleted_by', 'project',
            ):
                self.assertNotIn(private, body, response.request['PATH_INFO'])

    def test_unknown_names_in_the_query_reveal_nothing(self) -> None:
        self.make_topic()
        everything = self.anonymous_client.get(f'{API}/topics/').data['results']
        for params in (
            {'created_by': self.author.pk}, {'ordering': 'created_by'}, {'voter': self.other.pk},
            {'created_by__email': 'x'}, {'has_voted': 'true'},
        ):
            with self.subTest(params=params):
                response = self.anonymous_client.get(f'{API}/topics/', params)
                self.assertEqual(response.data['results'], everything)
