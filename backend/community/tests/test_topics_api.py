"""Topics and replies: reading, writing, editing, deleting, list and search."""
from __future__ import annotations

from datetime import timedelta

from django.utils import timezone

from community.models import CommunityReply, CommunityTopic
from community.tests.base import API, CommunityTestCase


class TopicTests(CommunityTestCase):
    def test_a_bug_report_is_public_at_once_with_the_status_reported(self) -> None:
        created = self.author_client.post(f'{API}/topics/', {
            'title': '  Calendar \n crashes ', 'body': 'Steps', 'category': 'bug',
            'status': 'fixed', 'github_issue_number': 5, 'is_locked': True,
        }, format='json')

        self.assertEqual(created.status_code, 201, created.data)
        listed = self.anonymous_client.get(f'{API}/topics/').data['results']
        self.assertEqual([row['id'] for row in listed], [created.data['id']])
        detail = self.anonymous_client.get(f"{API}/topics/{created.data['id']}/").data
        self.assertEqual(
            (detail['title'], detail['body'], detail['status']),
            ('Calendar crashes', 'Steps', 'reported'),
        )
        # Moderator fields in the body of an ordinary author have no effect.
        self.assertIsNone(detail['github_issue_url'])
        self.assertFalse(detail['is_locked'])

    def test_initial_status_of_the_other_categories(self) -> None:
        for category in ('idea', 'question'):
            with self.subTest(category=category):
                created = self.author_client.post(
                    f'{API}/topics/', {'title': 'T', 'body': 'B', 'category': category},
                )
                self.assertEqual(created.data['status'], 'open')

    def test_invalid_topics_are_refused(self) -> None:
        valid = {'title': 'T', 'body': 'B', 'category': 'bug'}
        for field, value in (
            ('title', ' '), ('title', 'x' * 241), ('body', ''), ('body', 'x' * 10_001),
            ('category', 'other'), ('title', 'a\x00b'),
        ):
            with self.subTest(field=field, value=value[:5]):
                response = self.author_client.post(
                    f'{API}/topics/', {**valid, field: value}, format='json',
                )
                self.assertEqual(response.status_code, 400)
                self.assertIn(field, response.data)
        self.assertFalse(CommunityTopic.objects.exists())

    def test_only_the_author_edits_and_the_search_follows(self) -> None:
        topic = self.make_topic()
        url = f'{API}/topics/{topic.pk}/'
        for client in (self.other_client, self.moderator_client):
            self.assert_error(
                client.patch(url, {'title': 'Hijacked'}), 403, 'post_owner_required',
            )

        unchanged = self.author_client.patch(url, {'title': topic.title})
        self.assertFalse(unchanged.data['is_edited'])
        edited = self.author_client.patch(url, {'title': 'Größe', 'category': 'idea'})

        self.assertEqual(edited.status_code, 200, edited.data)
        self.assertEqual(
            (edited.data['title'], edited.data['body'], edited.data['category']),
            ('Größe', topic.body, 'bug'),
        )
        self.assertTrue(edited.data['is_edited'])
        found = self.anonymous_client.get(f'{API}/topics/', {'q': 'grosse'}).data
        self.assertEqual(found['count'], 1)

    def test_search_and_similar_topics_find_umlauts_spelled_out(self) -> None:
        topic = self.make_topic('Möhren säen', body='Die Rüben fehlen.')
        self.make_topic('Neu: cour', body='Nothing else.')

        def found(url: str, **params: str) -> list[int]:
            response = self.anonymous_client.get(f'{API}/topics/{url}', params)
            self.assertEqual(response.status_code, 200, response.data)
            return [row['id'] for row in response.data['results']]

        for query in ('moehren', 'Möhren', 'mohren', 'rueben saeen'):
            with self.subTest(query=query):
                self.assertEqual(found('', q=query), [topic.pk])
        for query in ('coeur', 'neue', 'moehrte'):
            with self.subTest(query=query):
                self.assertEqual(found('', q=query), [])
        self.assertEqual(found('similar/', title='Moehren saeen'), [topic.pk])
        self.assertEqual(found('similar/', title='neue coeur'), [])

    def test_author_deletes_only_without_visible_replies(self) -> None:
        topic = self.make_topic()
        reply = self.make_reply(topic)
        url = f'{API}/topics/{topic.pk}/'
        flags = self.detail(topic, self.author_client)
        self.assertEqual(
            (flags['can_delete'], flags['delete_blocked_reason']), (False, 'visible_replies'),
        )
        self.assert_error(self.author_client.delete(url), 409, 'visible_replies_exist')
        self.assert_error(self.other_client.delete(url), 403, 'post_owner_required')

        self.other_client.put(f'{url}vote/')
        self.other_client.delete(f'{API}/replies/{reply.pk}/')
        self.assertTrue(self.detail(topic, self.author_client)['can_delete'])
        self.assertEqual(self.author_client.delete(url).status_code, 204)

        topic.refresh_from_db()
        self.assertEqual((topic.title, topic.body), ('', ''))
        self.assertEqual((topic.search_title, topic.search_body), ('', ''))
        self.assertFalse(topic.votes.exists())
        self.assertEqual(self.anonymous_client.get(url).status_code, 404)
        self.assertEqual(self.anonymous_client.get(f'{url}replies/').status_code, 404)

    def test_a_removed_topic_is_gone_for_every_endpoint(self) -> None:
        topic = self.make_topic()
        reply = self.make_reply(topic)
        url = f'{API}/topics/{topic.pk}/'
        self.assertEqual(self.moderator_client.delete(url).status_code, 204)

        topic.refresh_from_db()
        self.assertEqual(topic.title, 'Calendar crashes')
        for method, path, data in (
            ('get', url, None), ('patch', url, {'title': 'x'}), ('delete', url, None),
            ('put', f'{url}vote/', None), ('delete', f'{url}vote/', None),
            ('get', f'{url}replies/', None), ('post', f'{url}replies/', {'body': 'x'}),
            ('patch', f'{url}moderation/', {'is_locked': True}),
            ('patch', f'{API}/replies/{reply.pk}/', {'body': 'x'}),
            ('delete', f'{API}/replies/{reply.pk}/', None),
        ):
            for client in (self.author_client, self.other_client, self.moderator_client):
                with self.subTest(method=method, path=path):
                    response = getattr(client, method)(path, data, format='json')
                    expected = 403 if (
                        path.endswith('moderation/') and client is not self.moderator_client
                    ) else 404
                    self.assertEqual(response.status_code, expected)
        listed = self.moderator_client.get(f'{API}/topics/').data
        self.assertEqual(listed['count'], 0)
        similar = self.moderator_client.get(f'{API}/topics/similar/', {'title': 'Calendar'})
        self.assertEqual(similar.data['results'], [])


class ReplyTests(CommunityTestCase):
    def test_replies_nest_within_one_topic_only(self) -> None:
        topic, foreign = self.make_topic(), self.make_topic('Another')
        url = f'{API}/topics/{topic.pk}/replies/'
        first = self.other_client.post(url, {'body': 'First'}, format='json')
        nested = self.author_client.post(
            url, {'body': 'Second', 'parent': first.data['id']}, format='json',
        )
        self.assertEqual((first.status_code, nested.status_code), (201, 201))
        self.assertEqual(nested.data['parent'], first.data['id'])

        in_foreign = self.make_reply(foreign)
        answers = [
            self.author_client.post(url, {'body': 'x', 'parent': parent}, format='json')
            for parent in (in_foreign.pk, 999_999)
        ]
        self.assert_error(answers[0], 400, 'parent_reply_not_found')
        self.assertEqual(answers[0].data, answers[1].data)

        listed = self.anonymous_client.get(url).data
        self.assertEqual([row['body'] for row in listed['results']], ['First', 'Second'])
        self.assertEqual(self.detail(topic)['reply_count'], 2)

    def test_edit_and_delete_follow_the_crop_library_rules(self) -> None:
        topic = self.make_topic()
        reply = self.make_reply(topic)
        answer = self.author_client.post(
            f'{API}/topics/{topic.pk}/replies/', {'body': 'Thanks', 'parent': reply.pk},
        )
        url = f'{API}/replies/{reply.pk}/'
        for client in (self.author_client, self.moderator_client):
            self.assert_error(client.patch(url, {'body': 'x'}), 403, 'post_owner_required')
        self.assert_error(self.author_client.delete(url), 403, 'post_owner_required')

        edited = self.other_client.patch(url, {'body': 'Better', 'parent': answer.data['id']})
        self.assertEqual(
            (edited.data['body'], edited.data['is_edited'], edited.data['parent']),
            ('Better', True, None),
        )
        self.assertEqual(self.other_client.delete(url).status_code, 204)

        self.assert_error(
            self.other_client.patch(url, {'body': 'x'}), 409, 'deleted_post_not_editable',
        )
        rows = self.anonymous_client.get(f'{API}/topics/{topic.pk}/replies/').data['results']
        self.assertEqual((rows[0]['body'], rows[0]['deletion_kind']), ('', 'author'))
        self.assertEqual(rows[1]['id'], answer.data['id'])
        self.assertEqual(rows[1]['parent'], reply.pk)
        self.assertEqual(CommunityReply.objects.get(pk=reply.pk).body, '')

    def test_moderation_removal_hides_the_text_but_keeps_it_stored(self) -> None:
        topic = self.make_topic()
        reply = self.make_reply(topic, body='Insult')
        removed = self.moderator_client.delete(f'{API}/replies/{reply.pk}/')
        self.assertEqual(removed.status_code, 204)

        reply.refresh_from_db()
        self.assertEqual(reply.body, 'Insult')
        for client in (self.anonymous_client, self.other_client, self.moderator_client):
            row = client.get(f'{API}/topics/{topic.pk}/replies/').data['results'][0]
            self.assertEqual((row['body'], row['deletion_kind']), ('', 'moderator'))
        self.assertEqual(self.detail(topic)['reply_count'], 0)


class ListTests(CommunityTestCase):
    def _titles(self, **params: object) -> list[str]:
        response = self.anonymous_client.get(f'{API}/topics/', params)
        self.assertEqual(response.status_code, 200, response.data)
        return [row['title'] for row in response.data['results']]

    def _age(self, post: CommunityTopic | CommunityReply, days: int) -> None:
        type(post).objects.filter(pk=post.pk).update(
            created_at=timezone.now() - timedelta(days=days),
        )

    def test_sorts_by_activity_and_by_votes(self) -> None:
        old, middle, new = (self.make_topic(title) for title in ('Old', 'Middle', 'New'))
        for topic, days in ((old, 9), (middle, 5), (new, 1)):
            self._age(topic, days)
        self.assertEqual(self._titles(), ['New', 'Middle', 'Old'])

        reply = self.make_reply(old)
        self.assertEqual(self._titles(), ['Old', 'New', 'Middle'])
        self.other_client.delete(f'{API}/replies/{reply.pk}/')
        self.other_client.put(f'{API}/topics/{middle.pk}/vote/')
        # Neither a vote nor a deleted reply is activity.
        self.assertEqual(self._titles(), ['New', 'Middle', 'Old'])
        self.assertEqual(self._titles(sort='votes'), ['Middle', 'New', 'Old'])

    def test_filters_combine_or_within_and_and_between(self) -> None:
        self.make_topic('Bug')
        self.make_topic('Idea', category='idea')
        self.make_topic('Question', category='question')
        self.assertEqual(self._titles(category=['bug', 'idea']), ['Idea', 'Bug'])
        self.assertEqual(self._titles(status='open'), ['Question', 'Idea'])
        self.assertEqual(self._titles(status='open', category='idea'), ['Idea'])
        self.assertEqual(self._titles(status='open', category='bug'), [])
        for params in ({'category': 'x'}, {'status': 'x'}, {'sort': 'author'}, {'q': 'x' * 201}):
            with self.subTest(params=params):
                response = self.anonymous_client.get(f'{API}/topics/', params)
                self.assertEqual(response.status_code, 400)

    def test_search_follows_the_search_rules(self) -> None:
        self.make_topic('Rüben am Straßenrand', body='Cœur de bœuf 100%')
        self.make_topic('Kalender', body='Druck_Ansicht')
        for query, expected in (
            ('rube', ['Rüben am Straßenrand']), ('STRASSEN', ['Rüben am Straßenrand']),
            ('coeur rub', ['Rüben am Straßenrand']), ('rub kalender', []),
            ('100%', ['Rüben am Straßenrand']), ('druck_', ['Kalender']),
            ('%', ['Rüben am Straßenrand']),
            ('_', ['Kalender']), ('  ', ['Kalender', 'Rüben am Straßenrand']),
        ):
            with self.subTest(query=query):
                self.assertEqual(self._titles(q=query), expected)

    def test_search_never_matches_an_author(self) -> None:
        self.make_topic()
        for query in ('author', 'login-author', 'private.example', 'Firstauthor'):
            self.assertEqual(self._titles(q=query), [])

    def test_pages_are_bounded(self) -> None:
        CommunityTopic.objects.bulk_create([
            CommunityTopic(title=f'T{index}', body='b', category='bug', status='reported')
            for index in range(105)
        ])
        first = self.anonymous_client.get(f'{API}/topics/').data
        self.assertEqual((first['count'], len(first['results'])), (105, 20))
        large = self.anonymous_client.get(f'{API}/topics/', {'page_size': 1000}).data
        self.assertEqual(len(large['results']), 100)

    def test_similar_topics_for_a_title_being_typed(self) -> None:
        match = self.make_topic('Kalender druckt leere Seiten')
        self.make_topic('Kalender in Rot', category='idea')
        self.make_topic('Etwas anderes')

        def similar(title: str) -> list[str]:
            response = self.anonymous_client.get(f'{API}/topics/similar/', {'title': title})
            self.assertEqual(response.status_code, 200)
            return [row['title'] for row in response.data['results']]

        self.assertEqual(similar('Leere Seiten im KALENDER')[0], match.title)
        self.assertEqual(similar('Leere Seiten drucken'), [match.title])
        self.assertEqual(similar('ab'), [])
        self.assertEqual(similar(''), [])
        self.assertEqual(
            self.anonymous_client.get(f'{API}/topics/similar/').status_code, 400,
        )
